// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer as httpServer} from 'node:http';
import {connect} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

async function call(path,payload) {return await new Promise((resolve,reject)=>{let buf='';const s=connect(path);s.on('connect',()=>s.write(JSON.stringify(payload)+'\n'));s.on('data',x=>buf+=x);s.on('end',()=>resolve(JSON.parse(buf)));s.on('error',reject);});}
async function until(fn,timeout=30000) {const end=Date.now()+timeout;while(Date.now()<end){const x=await fn();if(x)return x;await new Promise(r=>setTimeout(r,25));}throw new Error('Timed out waiting for native effect');}

test('generated JMeter finishes retiring iterations and preserves the surviving native thread', {
  timeout:75_000,
  skip:!(process.env.MINIPERF_JMETER_PATH && process.env.MINIPERF_JMETER_PLUGINS && process.env.JAVA_HOME) && 'requires JMeter, plugins and Java',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'jmeter-cli-drain-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const held = new Map(), started = [], finished = [];
  let interrupted = 0, releaseAll = false, nativePid;
  const target = httpServer((req,res) => {
    const id = req.headers['x-worker'];
    nativePid = Number(req.headers['x-native-pid']);
    if (req.url === '/finish') {
      finished.push(id);
      if (finished.length===1) res.statusCode=503;
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({ticket:'ticket-'+id}));
      return;
    }
    started.push({id,ticket:req.headers['x-ticket'],lastOk:req.headers['x-last-ok']});
    const release = () => { held.delete(id); res.end('ok'); };
    res.on('close', () => { if (!res.writableEnded) interrupted++; });
    if (releaseAll) setTimeout(release, 70);
    else held.set(id,release);
  });
  target.listen(0,'127.0.0.1'); await once(target,'listening');
  t.after(()=>{for(const release of held.values()) release(); target.closeAllConnections(); target.close();});
  const base = 'http://127.0.0.1:'+target.address().port;
  const pluginFiles = new Map([
    ['/jmeter-plugins-casutg-3.1.1.jar',await readFile(join(process.env.MINIPERF_JMETER_PLUGINS,'casutg-3.1.1.jar'))],
    ['/jmeter-plugins-cmn-jmeter-0.6.jar',await readFile(join(process.env.MINIPERF_JMETER_PLUGINS,'cmn-0.6.jar'))],
  ]);
  const downloads = [];
  const mirror = httpServer((req,res)=>{
    const bytes=pluginFiles.get(req.url);
    if (!bytes) {res.writeHead(404).end();return;}
    downloads.push(req.url);res.end(bytes);
  });
  mirror.listen(0,'127.0.0.1');await once(mirror,'listening');
  t.after(()=>{mirror.closeAllConnections();mirror.close();});
  const artifacts = join(dir,'artifacts'), file = join(dir,'project.json'), socket = join(dir,'control.sock'), token='local-control-secret-fixture';
  await writeFile(file,JSON.stringify({settings:{'artifacts-dir':artifacts,captureErrorBodies:false},
    modules:{jmeter:{'cache-dir':join(dir,'native cache'),mirror:'http://127.0.0.1:'+mirror.address().port}},
    execution:[{executor:'jmeter',scenario:'checkout',concurrency:2,'hold-for':'24s','live-control':{'max-vus':4}}],
    scenarios:{checkout:{headers:{'X-Worker':'${__threadNum}','X-Native-Pid':'${__groovy(java.lang.ProcessHandle.current().pid())}'},requests:[
      {label:'Gate',url:base+'/gate',headers:{'X-Ticket':'${ticket}','X-Last-Ok':'${JMeterThread.last_sample_ok}'}},
      {label:'Finish',url:base+'/finish','extract-jsonpath':{ticket:'$.ticket'}},
    ]}}}));
  const child=spawn(process.execPath,['dist/cli.js','--no-system-configs','--quiet',file],{env:{...process.env,HOME:dir,
    MINIPERF_CONTROL_SOCKET:socket,MINIPERF_CONTROL_TOKEN:token,MINIPERF_CONTROL_RUN_ID:'run-fixture',MAXOPERF_RUNNER_ID:'fixture-runner'},stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);
  const closed=once(child,'close');
  t.after(async()=>{if(child.exitCode===null && child.signalCode===null){child.kill('SIGINT');await closed;}});
  const actors=async()=>(await call(socket,{id:'targets',token,op:'targets'})).targets;
  const actor=await until(async()=>{
    if(child.exitCode!==null) throw new Error('CLI exited: '+logs.slice(-1000));
    try { return (await actors()).find(x=>x.actorId==='jmeter:1'); } catch { return undefined; }
  });
  const control=async(revision,target,extra={})=>(await call(socket,{id:'scale',token,op:'command',actorId:actor.actorId,command:{
    runId:'run-fixture',sessionId:actor.sessionId,revision,previousRevision:revision-1,correlationId:'scale-'+revision,kind:'concurrency',unit:'virtual-users',target,...extra,
  }})).receipt;
  await until(()=>held.size===2);
  assert.deepEqual(actor.capabilities,[{kind:'concurrency',unit:'virtual-users'}]);
  assert.equal((await control(1,4)).status,'applied');
  await until(()=>held.size===4);
  const workers=[...held.keys()];
  const timeout=await control(2,1,{deadlineMs:350});
  assert.ok(['partial','timeout'].includes(timeout.status),JSON.stringify(timeout));
  assert.equal(held.size,4);
  let acknowledged=false;
  const shrink=control(3,1).then(result=>{acknowledged=true;return result;});
  const observed=await until(async()=>{
    const current=(await actors()).find(x=>x.actorId===actor.actorId)?.observed;
    return current?.revision===3 && current?.draining===3 && current;
  });
  assert.equal(observed.active,4); assert.equal(acknowledged,false);
  const survivor=observed.workerIds.find(id=>!observed.drainingIds.includes(id));
  assert.ok(workers.includes(survivor),JSON.stringify(observed));
  held.get(survivor)();
  await until(()=>held.has(survivor));
  assert.deepEqual(started.at(-1),{id:survivor,ticket:'ticket-'+survivor,lastOk:'false'});
  for (const id of workers.filter(id=>id!==survivor)) held.get(id)();
  const receipt=await shrink;
  assert.equal(receipt.status,'applied',JSON.stringify(receipt)); assert.deepEqual(receipt.observed.workerIds,[survivor]);
  assert.equal(receipt.observed.active,1); assert.equal(receipt.observed.draining,0); assert.equal(receipt.observed.interrupted,0);
  assert.deepEqual(await control(3,1),receipt);
  assert.deepEqual(new Set(finished),new Set(workers)); assert.equal(finished.length,4); assert.equal(started.length,5);
  const force=await control(4,0,{kind:'stop',mode:'force',correlationId:'stop'});
  assert.equal(force.status,'rejected'); assert.equal(held.size,1);
  const idle=control(4,0);
  await until(async()=>(await actors()).find(x=>x.actorId===actor.actorId)?.observed?.draining===1);
  if (process.platform !== 'win32') {
    // Reproduce a delayed JVM heartbeat while one native user still owns its HTTP operation.
    assert.ok(Number.isSafeInteger(nativePid) && nativePid > 1);
    process.kill(nativePid, 'SIGSTOP');
    try {
      await until(async()=> (await actors()).find(x=>x.actorId===actor.actorId)?.observationError === 'JMeter native observation is stale');
      const pending = await Promise.race([idle.then(receipt=>receipt.status),new Promise(resolve=>setTimeout(resolve,250,'pending'))]);
      assert.equal(pending,'pending');
      assert.equal(held.size,1);
    } finally { process.kill(nativePid, 'SIGCONT'); }
  }
  held.get(survivor)();
  const idleReceipt=await idle;
  assert.equal(idleReceipt.status,'applied',JSON.stringify(idleReceipt)); assert.equal(idleReceipt.observed.nativeActive,0);
  assert.deepEqual(idleReceipt.observed.workerIds,[]); assert.equal(held.size,0);
  const grow=await control(5,1);
  assert.equal(grow.status,'applied',JSON.stringify(grow));
  await until(()=>held.size===1);
  const fresh=[...held.keys()][0]; assert.ok(!workers.includes(fresh));
  assert.notEqual(started.at(-1).ticket,'ticket-'+survivor);
  releaseAll=true;held.get(fresh)();
  const [code]=await closed; assert.equal(code,0,logs.slice(-1000)); assert.equal(interrupted,0);
  assert.ok(started.slice(6).every(row=>row.id===fresh && row.ticket==='ticket-'+fresh));
  const fs=await import('node:fs/promises');
  const files=await fs.readdir(artifacts,{recursive:true});
  const raw=await fs.readFile(join(artifacts,files.find(file=>file.endsWith('samples.jtl'))),'utf8');
  assert.equal(raw.trim().split('\n').length-1,started.length+finished.length);
  const kpis=(await fs.readFile(join(artifacts,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  for(const [label,count] of [['Gate',started.length],['Finish',finished.length]]) {
    assert.equal(kpis.filter(row=>row.label===label && row.outcome==='all').reduce((n,row)=>n+row.count,0),count);
    assert.equal(kpis.filter(row=>row.label===label && row.outcome==='passed').reduce((n,row)=>n+row.count,0),count-(label==='Finish' ? 1 : 0));
  }
  assert.deepEqual(downloads,[...pluginFiles.keys()]);
  const {prepareControlPlugins}=await import('../dist/executors/load/jmeter-plugins.js');
  const offlineDir=join(dir,'offline');
  await prepareControlPlugins(offlineDir,undefined,{'cache-dir':join(dir,'native cache'),'downloads-disabled':true},process.env,new AbortController().signal);
  assert.deepEqual(await readFile(join(offlineDir,'casutg-3.1.1.jar')),pluginFiles.values().next().value);
  assert.deepEqual(downloads,[...pluginFiles.keys()]);

});

test('JMeter controlled plan refuses unverified plugin bytes before launching',async t=>{
 const {loadExecutors}=await import('../dist/executors/load.js'); const dir=await mkdtemp(join(tmpdir(),'jmeter-bad-plugin-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await writeFile(join(dir,'casutg-3.1.1.jar'),'modified');await writeFile(join(dir,'cmn-0.6.jar'),'modified');
 const controller=new AbortController();let registered=false;
 const context={signal:controller.signal,emit:async()=>{},reportFailure:()=>{},registerControl:()=>{registered=true;}};
 const instance=await loadExecutors.jmeter.create({scenarioId:'s',scenario:{requests:['http://127.0.0.1:1/']},concurrency:1,'hold-for':'5s','live-control':{'max-vus':2,'plugins-dir':dir},artifactsDir:dir},context);
 await assert.rejects(instance.prepare(context),/unexpected digest/);assert.equal(registered,false);
});
