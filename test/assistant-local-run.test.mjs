// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {chmod,mkdtemp,readFile,readdir,readlink,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {LocalRunSessions} from '../dist/assistant/local-run.js';

const input=(url,iterations=2)=>({execution:[{executor:'k6',scenario:'smoke',concurrency:1,iterations,'cohort-control':{'max-vus':2}}],
  scenarios:{smoke:{requests:[url]}}});
async function temp(t) {
  const dir=await mkdtemp(join(tmpdir(),'mp-local-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;
}
async function peer(t,respond) {
  const listener=createServer(respond);listener.listen(0,'127.0.0.1');await once(listener,'listening');
  t.after(()=>{listener.closeAllConnections();return new Promise(ok=>listener.close(ok));});
  return 'http://127.0.0.1:'+listener.address().port;
}
async function until(fn,ms=12000) {
  const end=Date.now()+ms;
  while(Date.now()<end) {const result=await fn();if(result)return result;await delay(20);}
  throw Error('Timed out waiting for local run');
}
// The state flips to exited before the private directory is removed.
const removed=path=>until(()=>stat(path).then(()=>false,err=>err.code==='ENOENT'));
async function targets(handle,token=handle.token) {
  const s=connect(handle.socketPath);s.setTimeout(3000,()=>s.destroy(Error('IPC timeout')));
  try {
    await once(s,'connect');s.write(JSON.stringify({id:'target-list',op:'targets',token})+'\n');
    return JSON.parse((await once(s,'data'))[0]);
  } finally {s.destroy();}
}

test('local plan previews use normal YAML semantics and bind the workspace, exact contents, targets and finite limits',async t=>{
  const dir=await temp(t),other=await temp(t);
  const origin='http://127.0.0.1:19876';
  const sessions=await LocalRunSessions.create(dir,origin),isolated=await LocalRunSessions.create(other,origin);
  t.after(()=>sessions.close());t.after(()=>isolated.close());
  const file=join(dir,'plan.yml');
  const source=`execution:
  - executor: k6
    scenario: smoke
    concurrency: 1
    iterations: 3
    cohortControl: {maxVus: 2}
scenarios:
  smoke:
    requests:
      - ${origin}/one
      - {method: GET, label: read, url: ${origin}/two}
`;
  await writeFile(file,source);await writeFile(join(other,'plan.yml'),source);
  const approved=await sessions.review('plan.yml');
  assert.deepEqual(approved.targets,[origin+'/one',origin+'/two']);
  assert.deepEqual(approved.limits,{initialVus:1,maxVus:2,iterations:3,maxRequests:6,timeoutMs:60000});
  assert.equal(approved.planDigest,(await sessions.review('./plan.yml')).planDigest);
  assert.notEqual(approved.planDigest,(await isolated.review('plan.yml')).planDigest);
  await writeFile(file,source+'\n');await assert.rejects(sessions.start('plan.yml',approved.planDigest),/changed/);
  await symlink(file,join(dir,'link.yml'));
  await assert.rejects(sessions.review('link.yml'),/symlink/);
  await assert.rejects(sessions.review('../outside.yml'),/workspace/);
  await assert.rejects(sessions.review(file),/workspace/);
  await writeFile(file,'#'.repeat(65537));await assert.rejects(sessions.review('plan.yml'),/bounded/);
  assert.throws(()=>isolated.get('unowned'),/Unknown/);
});

test('local compiler rejects external targets, redirect options, hidden configuration and unbounded traffic',async t=>{
  const dir=await temp(t),origin='http://127.0.0.1:19877',url=origin+'/work';
  for(const bad of ['https://127.0.0.1:19877','http://localhost:19877','http://127.1:19877','http://127.0.0.1','http://127.0.0.1:19877/path','http://user@127.0.0.1:19877'])
    await assert.rejects(LocalRunSessions.create(dir,bad),/origin/);
  const sessions=await LocalRunSessions.create(dir,origin);t.after(()=>sessions.close());
  const file=join(dir,'test.json');
  for(const mutate of [
    c=>{c.services=['shellexec'];},c=>{c.settings={plugins:['x']};},c=>{c.modules={k6:{path:'/untrusted'}};},
    c=>{c['included-configs']=['http://127.0.0.1:1/unreachable'];},c=>{c.execution[0].executor='jmeter';},
    c=>{c.scenarios.smoke.script='script.js';},c=>{c.execution[0].iterations=101;},c=>{c.execution[0].concurrency=3;},
    c=>{c.execution[0]['cohort-control']['max-vus']=9;},c=>{c.execution.push(c.execution[0]);},
    c=>{c.execution[0].iterations=51;c.scenarios.smoke.requests.push(url);},
    c=>{c.scenarios.smoke.requests=['http://127.0.0.1:19878/work'];},c=>{c.scenarios.smoke.requests=[origin+'/x${name}'];},
    c=>{c.scenarios.smoke.requests=[url+'?api_key=no'];},c=>{c.scenarios.smoke.requests=[url+'?'];},
    c=>{c.scenarios.smoke.requests=[{url,'follow-redirects':true}];},c=>{c.scenarios.smoke.requests=[{url,method:'POST'}];},
  ]) {
    const cfg=input(url);mutate(cfg);await writeFile(file,JSON.stringify(cfg));await assert.rejects(sessions.review('test.json'));
  }
  assert.deepEqual(await readdir(dir),['test.json']);
});

test('native private CLI constrains traffic, ignores ambient hooks and redirects, and scopes its control socket to the approved run',
  {skip:!process.env.MINIPERF_K6_PATH,timeout:30000},async t=>{
  const dir=await temp(t),other=await temp(t),escaped=[],hits=[];let held,release;
  const trap=await peer(t,(req,res)=>{escaped.push(req.url);res.end('wrong');});
  const ready=new Promise(ok=>{held=ok;});
  const origin=await peer(t,(req,res)=>{
    hits.push(req.url);
    if(req.url==='/redirect')res.writeHead(302,{Location:trap+'/escape'}).end();
    else if(!release){release=()=>res.end('good');held();}
    else res.end('good');
  });
  const sessions=await LocalRunSessions.create(dir,origin),isolated=await LocalRunSessions.create(other,origin);
  t.after(()=>sessions.close());t.after(()=>isolated.close());
  const cfg=input(origin+'/hold');cfg.scenarios.smoke.requests.push(origin+'/redirect');
  await writeFile(join(dir,'run.json'),JSON.stringify(cfg));
  const init=await sessions.review('run.json');
  assert.deepEqual(hits,[]);
  const marker=join(dir,'unexpected');
  const preload=join(dir,'ambient.cjs');await writeFile(preload,`require('node:fs').writeFileSync(${JSON.stringify(marker)},'loaded');`);
  const old=process.env.NODE_OPTIONS;process.env.NODE_OPTIONS='--require='+preload;
  let handle;
  try {handle=await sessions.start('run.json',init.planDigest);} finally {
    if(old===undefined)delete process.env.NODE_OPTIONS;else process.env.NODE_OPTIONS=old;
  }
  assert.throws(()=>isolated.get(handle.runId),/Unknown/);
  await assert.rejects(sessions.start('run.json',init.planDigest),/busy/);
  await Promise.race([ready,until(()=>{if(handle.state==='exited')throw Error('CLI exited '+handle.exitCode);return hits.includes('/hold');})]);
  const path=dirname(handle.socketPath);
  assert.equal((await stat(path)).mode&0o777,0o700);
  assert.equal((await stat(handle.socketPath)).mode&0o777,0o600);
  const active=await targets(handle);
  assert.equal(active.targets.length,1);
  assert.deepEqual([active.targets[0].runId,active.targets[0].sessionId,active.targets[0].runnerId],[handle.runId,handle.sessionId,handle.runnerId]);
  assert.equal((await targets(handle,'wrong')).error,'Unauthorized');
  release();
  await until(()=>handle.state==='exited');
  assert.equal(handle.exitCode,0);assert.deepEqual(hits,['/hold','/redirect','/hold','/redirect']);assert.deepEqual(escaped,[]);
  await removed(path);await assert.rejects(readFile(marker),{code:'ENOENT'});
});

test('session closure aborts a held native exchange, drains descendants and removes private artifacts',
  {skip:!process.env.MINIPERF_K6_PATH,timeout:25000},async t=>{
  const dir=await temp(t);let hits=0,ended=false;
  const origin=await peer(t,(_req,res)=>{hits++;res.once('close',()=>{ended=true;});});
  const sessions=await LocalRunSessions.create(dir,origin);t.after(()=>sessions.close());
  await writeFile(join(dir,'run.json'),JSON.stringify(input(origin+'/held',20)));
  const plan=await sessions.review('run.json'),handle=await sessions.start('run.json',plan.planDigest);
  await until(()=>hits===1);
  await sessions.close();
  assert.equal(handle.state,'exited');await until(()=>ended);assert.equal(hits,1);
  await removed(dirname(handle.socketPath));assert.throws(()=>sessions.get(handle.runId),/Unknown/);
});

test('loss of the owner process closes the held exchange without another admission and cleans the socket directory',
  {skip:!process.env.MINIPERF_K6_PATH || process.platform!=='linux',timeout:20000},async t=>{
  const dir=await temp(t);let hits=0,ended=false;
  const origin=await peer(t,(_req,res)=>{hits++;res.once('close',()=>{ended=true;});});
  await writeFile(join(dir,'run.json'),JSON.stringify(input(origin+'/held',20)));
  const library=new URL('../dist/assistant/local-run.js',import.meta.url).href;
  const launcher=`import {LocalRunSessions} from ${JSON.stringify(library)};
    const service=await LocalRunSessions.create(process.argv[1],process.argv[2]);
    const preview=await service.review('run.json');
    const handle=await service.start('run.json',preview.planDigest);
    process.send({path:handle.socketPath});`;
  const owner=spawn(process.execPath,['--input-type=module','-e',launcher,dir,origin],{stdio:['ignore','ignore','pipe','ipc']});
  t.after(()=>{if(owner.exitCode===null && owner.signalCode===null)owner.kill('SIGKILL');});
  const [message]=await once(owner,'message');
  await until(()=>hits===1);
  const children=async pid=>(await readFile(`/proc/${pid}/task/${pid}/children`,'utf8')).trim().split(/\s+/).filter(Boolean);
  const [cli]=await children(owner.pid),[worker]=await children(cli);
  assert.ok(worker);
  const nativeArgs=(await readFile(`/proc/${worker}/cmdline`,'utf8')).split('\0');
  assert.ok(nativeArgs.includes('--address'));
  assert.equal(nativeArgs[nativeArgs.indexOf('--address')+1],'');
  assert.ok(nativeArgs.includes('--no-usage-report'));
  const files=(await readdir(`/proc/${worker}/fd`)).map(fd=>readlink(`/proc/${worker}/fd/${fd}`).catch(()=>null));
  const links=new Set(await Promise.all(files));
  for (const table of ['tcp','tcp6']) {
    const rows=(await readFile(`/proc/${worker}/net/${table}`,'utf8')).trim().split('\n').slice(1);
    assert.equal(rows.some(line=>{const fields=line.trim().split(/\s+/);return fields[3]==='0A' && links.has('socket:['+fields[9]+']');}),false);
  }
  const dead=once(owner,'exit');owner.kill('SIGKILL');await dead;
  await until(()=>ended);
  await until(async()=>{try {await stat(dirname(message.path));return false;}catch(e){if(e.code==='ENOENT')return true;throw e;}});
  assert.equal(hits,1);
});

test('the run deadline cancels a held native exchange and releases its private directory',
  {skip:!process.env.MINIPERF_K6_PATH,timeout:20000},async t=>{
  const dir=await temp(t);let seen,ended=false;
  const entered=new Promise(ok=>{seen=ok;});
  const origin=await peer(t,(_req,res)=>{res.once('close',()=>{ended=true;});seen();});
  const sessions=await LocalRunSessions.create(dir,origin);t.after(()=>sessions.close());
  await writeFile(join(dir,'run.json'),JSON.stringify(input(origin+'/held',20)));
  const plan=await sessions.review('run.json');
  t.mock.timers.enable({apis:['setTimeout']});
  const handle=await sessions.start('run.json',plan.planDigest);
  await entered;
  t.mock.timers.tick(plan.limits.timeoutMs);
  t.mock.timers.tick(1500);
  t.mock.timers.reset();
  await until(()=>ended && handle.state==='exited');
  await removed(dirname(handle.socketPath));
});

test('a failed cleanup of a finished run is reported to cancel and does not crash the process',
  {skip:!process.env.MINIPERF_K6_PATH,timeout:30000},async t=>{
  const base=await temp(t),dir=await temp(t),previous=process.env.TMPDIR,unhandled=[];
  const record=err=>unhandled.push(err);process.on('unhandledRejection',record);
  t.after(()=>{process.off('unhandledRejection',record);if(previous===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=previous;});
  const origin=await peer(t,(req,res)=>res.end('good'));
  const sessions=await LocalRunSessions.create(dir,origin);t.after(()=>sessions.close().catch(()=>{})) /* the failed cleanup is expected */;
  await writeFile(join(dir,'plan.json'),JSON.stringify(input(origin+'/work',1)));
  const approved=await sessions.review('plan.json');
  process.env.TMPDIR=base;
  const handle=await sessions.start('plan.json',approved.planDigest);
  await chmod(base,0o500); // The run directory can no longer be removed.
  try {
    await until(()=>sessions.get(handle.runId).state==='exited');
    await delay(100);
    assert.deepEqual(unhandled,[]);
    await assert.rejects(sessions.cancel(handle.runId));
  } finally {await chmod(base,0o700);} // Before the earlier-registered cleanup of `base` runs.
});

test('cancel returns a handle that is already exited, even while cleanup is still running',
  {skip:!process.env.MINIPERF_K6_PATH,timeout:20000},async t=>{
  const dir=await temp(t);let seen;
  const entered=new Promise(ok=>{seen=ok;});
  const origin=await peer(t,(_req,res)=>{res.once('close',()=>{});seen();});
  const sessions=await LocalRunSessions.create(dir,origin);t.after(()=>sessions.close());
  await writeFile(join(dir,'run.json'),JSON.stringify(input(origin+'/held',20)));
  const plan=await sessions.review('run.json');
  const handle=await sessions.start('run.json',plan.planDigest);
  await entered;
  const cancelled=await sessions.cancel(handle.runId);
  assert.equal(cancelled.state,'exited');
  assert.equal(sessions.get(handle.runId).state,'exited');
});
