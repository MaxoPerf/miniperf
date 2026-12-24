// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {access,chmod,mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {stringify} from 'yaml';

const cli=resolve('dist/cli.js');
const token='only-used-by-this-fixture';
const {MINIPERF_TEST_CHROME:chrome,MINIPERF_TEST_PYTEST:pytest,MINIPERF_TEST_MOCHA:mocha,MINIPERF_VEGETA_PATH:vegeta}=process.env;

const send=(path,message)=>new Promise((done,reject)=>{
  const socket=connect(path);
  let body='';
  socket.on('connect',()=>socket.write(JSON.stringify({token,id:'check',...message})+'\n'));
  socket.on('error',reject);
  socket.on('data',data=>body+=data);
  socket.on('end',()=>{try{done(JSON.parse(body));}catch(error){reject(error);}});
});
async function until(predicate,label,ms=20000){
  const end=Date.now()+ms;
  for(;;){
    const value=await predicate();
    if(value)return value;
    assert.ok(Date.now()<end,'timed out: '+label);
    await delay(20);
  }
}
/** Live descendants of one process, so cleanup is checked against the run's own children. */
async function descendants(root){
  const parents=new Map();
  for(const name of await readdir('/proc')){
    if(!/^\d+$/.test(name))continue;
    const text=await readFile('/proc/'+name+'/stat','utf8').catch(()=>'');
    const fields=text.slice(text.lastIndexOf(')')+2).split(' ');
    if(text&&fields[0]!=='Z')parents.set(Number(name),Number(fields[1]));
  }
  const found=[root];
  for(let i=0;i<found.length;i++)for(const [pid,parent] of parents)if(parent===found[i])found.push(pid);
  return found.slice(1);
}
const alive=async pid=>{
  const text=await readFile('/proc/'+pid+'/stat','utf8').catch(()=>'');
  return !!text&&text[text.lastIndexOf(')')+2]!=='Z';
};
function launch(t,args,cwd,env){
  const child=spawn(process.execPath,[cli,...args],{cwd,env:{...process.env,...env},stdio:['ignore','pipe','pipe']});
  const run={child,stdout:'',stderr:''};
  child.stdout.on('data',data=>run.stdout+=data);
  child.stderr.on('data',data=>run.stderr+=data);
  run.exit=new Promise(done=>child.on('close',(code,signal)=>done({code,signal})));
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await run.exit;});
  return run;
}

test('two runner processes apply socket revisions to browser and HTTP users with exact shares, cookie, variable and data state, drain and cleanup',
  {skip:(!chrome||process.platform!=='linux')&&'Set MINIPERF_TEST_CHROME on Linux',timeout:90000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'two-'));
  await chmod(root,0o700);
  const hits=[];
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico'){res.writeHead(204).end();return;}
    const [,scenario,id,iteration,token,row]=req.url.split('/');
    res.setHeader('Content-Type','text/html');
    res.setHeader('Set-Cookie','session='+scenario+'-'+id+'; Path=/');
    const hit={scenario,id:Number(id),iteration:Number(iteration),cookie:req.headers.cookie,token,row,res,aborted:false,done:false};
    res.on('close',()=>{if(!res.writableEnded)hit.aborted=true;});
    hits.push(hit);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  const names=['api','web'];
  const url=name=>'http://127.0.0.1:'+server.address().port+'/'+name+'/${user.id}/${iteration.id}';
  const apiUrl=url('api')+'/${token}/${data.readers.name}';
  const file=join(root,'project.yaml'),manifest=join(root,'assignment.json');
  await writeFile(file,stringify({browser:{executablePath:chrome,timeout:'30s'},
    execution:[{scenario:'api',concurrency:4,initialConcurrency:2,duration:'60s'},{scenario:'web',concurrency:2,initialConcurrency:2,duration:'60s'}],
    datasets:{readers:{rows:Array.from({length:32},(_,n)=>({name:'row'+n}))}},
    scenarios:{api:{variablesLifetime:'virtualUser',variables:{token:'none'},steps:[{request:{url:apiUrl,timeout:'30s',extract:{token:'$.token'}}}]},web:{steps:[{go:url('web')}]}}}));
  await writeFile(manifest,JSON.stringify({version:1,scenarios:names.map((scenarioRef,executionIndex)=>({
    scenarioId:'scn-000000000'+(executionIndex+1),scenarioRef,executor:'journey',executionIndex,artifactStem:'0'+executionIndex+'-scn-000000000'+(executionIndex+1)}))}));
  const socket=index=>join(root,'w'+index+'.sock');
  const released=String(Date.now());
  const runs=[0,1].map(index=>launch(t,['run',file,'--json','--frozen','--trust-tools','--worker-partition',index+'/2','--output',join(root,'out'+index)],root,
    {MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-'+index,MAXOPERF_SCENARIO_MANIFEST:manifest,MAXOPERF_RUN_START_RELEASED_AT:released,MINIPERF_CONTROL_SOCKET:socket(index),MINIPERF_CONTROL_TOKEN:token}));
  const failed=()=>runs.map(r=>r.stderr).join('\n').slice(-2000);
  const waitHits=n=>until(()=>{assert.ok(runs.every(r=>r.child.exitCode===null),'early exit '+failed());return hits.length>=n;},'hit '+n+' '+failed()).then(()=>assert.equal(hits.length,n));
  // Each API reply hands its user a token which the next visit must send back.
  const release=(...items)=>items.forEach(hit=>{
    hit.done=true;
    if(hit.scenario==='api')hit.res.setHeader('Content-Type','application/json');
    hit.res.end(hit.scenario==='api'?JSON.stringify({token:'kept-'+hit.id}):'ok');
  });
  await waitHits(4);
  const targets=async index=>Object.fromEntries((await send(socket(index),{op:'targets'})).targets.map(row=>[row.scenarioId,row]));
  const revisions=[0,0];
  const scenarioId='scn-0000000001';
  const observed=async(index,id=scenarioId)=>(await targets(index))[id].observed;
  const message=async(index,value,correlationId,revision,previousRevision,id=scenarioId)=>{
    const row=(await targets(index))[id];
    return {op:'command',actorId:row.actorId,registrationId:row.registrationId,command:{kind:'concurrency',unit:'virtual-users',target:value,revision,previousRevision,
      correlationId,sessionId:row.sessionId,runId:row.runId,selector:{runnerId:'worker-'+index,scenarioId:id}}};
  };
  const resize=async(index,value)=>{
    const previous=revisions[index]++;
    return send(socket(index),await message(index,value,'w'+index+'-'+revisions[index],revisions[index],previous));
  };
  const api=()=>hits.filter(hit=>hit.scenario==='api'),web=()=>hits.filter(hit=>hit.scenario==='web');
  assert.equal(new Set(api().map(h=>h.id)).size,2,'partitions must not repeat a user');

  const rows=new Map(api().map(h=>[h.id,h.row]));
  assert.equal(new Set(rows.values()).size,2,'each user holds its own data row');
  assert.ok(api().every(h=>h.token==='none'));

  // Grow scenario api on both runners. The sibling browser scenario is untouched.
  const grown=await Promise.all([resize(0,2),resize(1,2)]);
  assert.deepEqual(grown.map(r=>[r.receipt.status,r.receipt.observed.active]),[['applied',2],['applied',2]]);
  await waitHits(6);
  assert.equal(new Set(api().map(h=>h.id)).size,4);
  for(const hit of api())rows.set(hit.id,hit.row);
  assert.equal(new Set(rows.values()).size,4,'growth adds rows without taking a held one');
  assert.deepEqual([(await observed(0,'scn-0000000002')).active,(await observed(1,'scn-0000000002')).active],[1,1]);
  // Duplicate delivery returns the same receipt; a stale revision changes nothing.
  const replay=await message(0,2,'w0-1',1,0);
  assert.deepEqual((await send(socket(0),replay)).receipt,grown[0].receipt);
  assert.equal((await send(socket(0),await message(0,0,'stale',1,0))).receipt.status,'rejected');
  assert.equal((await observed(0)).target,2);

  // Held decrease 2+2 -> 1+0: requested is not effective until the held requests finish.
  const shrink=Promise.all([resize(0,1),resize(1,0)]);
  await until(async()=>(await observed(0)).draining===1&&(await observed(1)).draining===2,'draining');
  assert.deepEqual([(await observed(0)).active,(await observed(1)).active],[2,2]);
  release(...api());
  assert.deepEqual((await shrink).map(r=>[r.receipt.status,r.receipt.observed.active]),[['applied',1],['applied',0]]);
  await waitHits(7);
  const survivor=hits[6];
  assert.equal(survivor.scenario,'api');
  assert.equal(survivor.iteration,2);
  assert.equal(survivor.cookie,'session=api-'+survivor.id,'survivor keeps its cookie');
  assert.equal(survivor.token,'kept-'+survivor.id,'survivor keeps its extracted variable');
  assert.equal(survivor.row,rows.get(survivor.id),'survivor keeps its data row');

  // Drain to zero, then restart with a fresh user.
  const zero=resize(0,0);
  await until(async()=>(await observed(0)).draining===1,'draining to zero');
  release(survivor);
  assert.equal((await zero).receipt.observed.active,0);
  await delay(200);
  assert.equal(hits.length,7,'no admissions at zero');
  assert.equal((await resize(1,1)).receipt.status,'applied');
  await waitHits(8);
  assert.equal(hits[7].scenario,'api');
  assert.equal(hits[7].iteration,1);
  assert.equal(hits[7].cookie,undefined,'restarted user has fresh state');
  assert.equal(hits[7].token,'none','restarted user has fresh variables');
  assert.ok(![...rows].some(([id,row])=>id!==hits[7].id&&row===hits[7].row),'restarted user takes no other user\'s data row');

  // The browser users kept their state throughout; finish one iteration of each.
  const first=web();
  release(...first);
  await waitHits(10);
  for(const hit of web().filter(h=>!h.done)){assert.equal(hit.iteration,2);assert.equal(hit.cookie,'session=web-'+hit.id);}

  // Resize the browser scenario on both runners: only the retired Chrome user leaves, and a restart gets fresh state.
  const browserId='scn-0000000002',browserRevisions=[0,0];
  const resizeWeb=async(index,value)=>{
    const previous=browserRevisions[index]++;
    return send(socket(index),await message(index,value,'web'+index+'-'+browserRevisions[index],browserRevisions[index],previous,browserId));
  };
  const held=web().filter(h=>!h.done);
  const retire=Promise.all([resizeWeb(0,1),resizeWeb(1,0)]);
  await until(async()=>(await observed(1,browserId)).draining===1,'browser draining');
  release(...held);
  assert.deepEqual((await retire).map(r=>[r.receipt.status,r.receipt.observed.active]),[['applied',1],['applied',0]]);
  await waitHits(11);
  assert.equal(hits[10].iteration,3);
  assert.equal(hits[10].cookie,'session=web-'+hits[10].id,'surviving browser user keeps its cookie');
  assert.equal((await resizeWeb(1,1)).receipt.status,'applied');
  await waitHits(12);
  assert.equal(hits[11].scenario,'web');
  assert.equal(hits[11].iteration,1);
  assert.equal(hits[11].cookie,undefined,'restarted browser user has fresh state');

  const children=(await Promise.all(runs.map(run=>descendants(run.child.pid)))).flat();
  assert.ok(children.length>=2,'expected Chrome processes');
  // worker-0 drains on SIGINT and completes admitted requests.
  runs[0].child.kill('SIGINT');
  await delay(300);
  assert.equal(runs[0].child.exitCode,null,'drain must wait for the held browser request');
  // worker-1 is cancelled with SIGINT then SIGTERM: its held requests are abandoned.
  runs[1].child.kill('SIGINT');
  await delay(100);
  runs[1].child.kill('SIGTERM');
  const cancelled=await runs[1].exit;
  assert.notEqual(cancelled.code,0,'cancellation is not reported as success');
  const aborted=await until(()=>hits.filter(h=>!h.done&&h.aborted),'aborted requests');
  assert.ok(aborted.length>=1);
  release(...hits.filter(h=>!h.done&&!h.aborted));
  const drained=await runs[0].exit;
  assert.equal(drained.code,0,failed());
  const report=JSON.parse(runs[0].stdout);
  assert.equal(report.drained,true);
  assert.equal(report.failed,0);
  assert.equal(hits.length,12,'no admissions after interrupt');
  assert.equal(new Set(hits.map(h=>h.scenario+'/'+h.id+'/'+h.iteration)).size,hits.length,'every request is unique');
  for(const index of [0,1])await assert.rejects(stat(socket(index)),{code:'ENOENT'});
  await until(async()=>(await Promise.all(children.map(alive))).every(value=>!value),'child process cleanup');
});

const opaque={
  'shared pytest':{need:pytest,executor:'pytest',script:'test_hold.py',env:()=>({}),settings:()=>({pytest:{command:pytest}}),
    source:url=>"import urllib.request\ndef test_one():\n    urllib.request.urlopen('"+url+"', timeout=30).read()\n"},
  'shared Mocha':{need:mocha,executor:'mocha',script:'hold.test.js',env:()=>({}),settings:()=>({mocha:{command:mocha}}),
    source:url=>"it('one', async function () { this.timeout(30000); await (await fetch('"+url+"')).text(); });\n"},
};
for(const [name,spec] of Object.entries(opaque))test(name+' exposes no control target and rejects a command before any change',
  {skip:!spec.need&&'Set the real '+spec.executor+' executable',timeout:60000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'opaque-'));
  await chmod(root,0o700);
  const held=[];
  const server=createServer((req,res)=>held.push(res));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  await writeFile(join(root,spec.script),spec.source('http://127.0.0.1:'+server.address().port+'/'));
  const file=join(root,'project.yaml'),socket=join(root,'c.sock');
  await writeFile(file,stringify({modules:spec.settings(),execution:[{executor:spec.executor,scenario:'s'}],scenarios:{s:{script:spec.script}}}));
  const manifest=join(root,'assignment.json');
  await writeFile(manifest,JSON.stringify({version:1,scenarios:[{scenarioId:'scn-0000000001',scenarioRef:'s',executor:spec.executor,executionIndex:0,artifactStem:'00-s'}]}));
  const run=launch(t,[file],root,
    {MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-0',MAXOPERF_SCENARIO_MANIFEST:manifest,HOME:root,MINIPERF_CONTROL_SOCKET:socket,MINIPERF_CONTROL_TOKEN:token});
  await until(()=>{assert.equal(run.child.exitCode,null,run.stderr+run.stdout);return held.length===1;},'held request');
  await until(()=>access(socket).then(()=>true,()=>false),'control socket');
  assert.deepEqual((await send(socket,{op:'targets'})).targets,[]);
  const reply=await send(socket,{op:'command',actorId:'guess',command:{kind:'concurrency',target:2,revision:1,previousRevision:0,correlationId:'x',runId:'run-1',sessionId:'s'}});
  assert.ok(reply.error&&!reply.receipt,JSON.stringify(reply));
  await delay(300);
  assert.equal(held.length,1,'a rejected command starts no extra work');
  held[0].end('ok');
  assert.equal((await run.exit).code,0,run.stderr+run.stdout);
  assert.equal(held.length,1);
});

test('an opaque Vegeta child exposes no control target and keeps its authored load after a rejected command',
  {skip:!vegeta&&'Set MINIPERF_VEGETA_PATH',timeout:60000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'opaque-'));
  await chmod(root,0o700);
  let hits=0;
  const server=createServer((req,res)=>{hits++;res.end('ok');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  const file=join(root,'project.yaml'),socket=join(root,'c.sock'),manifest=join(root,'assignment.json');
  await writeFile(file,stringify({execution:[{executor:'vegeta',scenario:'s',throughput:2,'hold-for':'3s'}],
    scenarios:{s:{requests:['http://127.0.0.1:'+server.address().port+'/']}}}));
  await writeFile(manifest,JSON.stringify({version:1,scenarios:[{scenarioId:'scn-0000000001',scenarioRef:'s',executor:'vegeta',executionIndex:0,artifactStem:'00-s'}]}));
  const run=launch(t,[file],root,{MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-0',MAXOPERF_SCENARIO_MANIFEST:manifest,HOME:root,MINIPERF_CONTROL_SOCKET:socket,MINIPERF_CONTROL_TOKEN:token});
  await until(()=>{assert.equal(run.child.exitCode,null,run.stderr+run.stdout);return hits>0;},'first request');
  assert.deepEqual((await send(socket,{op:'targets'})).targets,[]);
  const reply=await send(socket,{op:'command',actorId:'guess',command:{kind:'throughput',target:50,unit:'requests-per-second',revision:1,previousRevision:0,correlationId:'x',runId:'run-1',sessionId:'s'}});
  assert.ok(reply.error&&!reply.receipt,JSON.stringify(reply));
  assert.equal((await run.exit).code,0,run.stderr+run.stdout);
  assert.ok(hits>=5&&hits<=7,'authored 2/s for 3s, saw '+hits);
});
