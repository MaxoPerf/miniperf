// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {mkdtemp,writeFile,readFile,stat,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {stringify} from 'yaml';
import {createPacer,parsePacing} from '../dist/journey/pacing.js';

test('draining interrupts pending ramp slots while a pause respects the duration budget',async()=>{
  const {signal}=new AbortController();
  const ramp=createPacer(parsePacing({'ramp-up':'1h'}),2,signal);
  const started=ramp.admit(1,1);
  assert.equal(ramp.control.apply({kind:'stop'},signal).observed.stopped,true);
  assert.equal(await started,false);
  const finite=createPacer(parsePacing({duration:'50ms'}),1,signal);
  finite.control.apply({kind:'pause'},signal);
  assert.equal(await finite.admit(0,1),false);
  assert.equal(finite.control.snapshot().admitted,0);
});

for(const local of [false,true]) test((local?'local':'managed')+' scenario IPC pauses before next iteration, resumes once and drains an active request', {timeout:30000}, async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.ipc-'));
  const socketPath=join(dir,'control.sock');
  const token='only-used-by-this-fixture';
  const file=join(dir,'project.yaml'), manifest=join(dir,'assignment.json');
  const responses=[];
  const server=createServer((req,res)=>responses.push(res));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const controller=new AbortController();
  t.after(async()=>{
    controller.abort();
    server.closeAllConnections();
    server.close();
    await rm(dir,{recursive:true,force:true});
  });
  const scenarioId='scn-0000000001';
  await writeFile(manifest,JSON.stringify({version:1,scenarios:[{
    scenarioId,scenarioRef:'read',executor:'journey',executionIndex:0,artifactStem:'00-'+scenarioId
  }]}));
  await writeFile(file,stringify({execution:[{scenario:'read',iterations:5}],
    scenarios:{read:{steps:[{request:{url:'http://127.0.0.1:'+server.address().port}}]}}}));
  const run=promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run',file,'--json','--frozen'],{
    signal:controller.signal,timeout:20000,cwd:dir,env:{...process.env,...(local?{MINIPERF_CONTROL_RUN_ID:'run-1'}:{
    MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-1',MAXOPERF_SCENARIO_MANIFEST:manifest}),MINIPERF_CONTROL_TOKEN:token,MINIPERF_CONTROL_SOCKET:socketPath}
  });
  const wait=async n=>Promise.race([run.then(()=>assert.fail('premature exit')), (async()=>{
    for(let i=0;i<800;i++){
      if(responses.length>=n)return;
      if(controller.signal.aborted)return;
      await delay(20);
    }
    assert.fail('missing request '+n);
  })()]);
  const send=message=>new Promise((resolve,reject)=>{
    const socket=connect(socketPath);
    let response='';
    socket.on('connect',()=>socket.write(JSON.stringify({token,id:'check',...message})+'\n'));
    socket.on('error',reject);
    socket.on('data',data=>response+=data);
    socket.on('end',()=>{try{resolve(JSON.parse(response));}catch(e){reject(e);}});
  });
  await wait(1);
  assert.equal((await send({op:'targets',token:'incorrect'})).error,'Unauthorized');
  const [target]=(await send({op:'targets'})).targets;
  assert.equal(target.scenarioId,local?'read':scenarioId);
  assert.equal(target.runnerId,local?'local':'worker-1');
  assert.equal(target.observed.admitted,1);
  const command=(kind,revision,correlationId=kind)=>send({op:'command',actorId:target.actorId,registrationId:target.registrationId,
    command:{kind,revision,previousRevision:revision-1,correlationId,sessionId:target.sessionId,runId:target.runId}});
  const pause=await command('pause',1);
  assert.equal(pause.receipt.status,'applied');
  assert.equal(pause.receipt.observed.paused,true);
  assert.deepEqual(await command('pause',1),pause);
  assert.equal((await command('resume',1,'stale')).receipt.status,'rejected');
  responses[0].end('ok');
  await delay(150);
  assert.equal(responses.length,1);
  assert.equal((await command('resume',2)).receipt.status,'applied');
  await wait(2);
  assert.equal((await command('stop',3)).receipt.observed.stopped,true);
  responses[1].end('ok');
  const {stdout}=await run;
  assert.equal(JSON.parse(stdout).completed,2);
  assert.equal(responses.length,2);
  await assert.rejects(stat(socketPath),{code:'ENOENT'});
});

test('managed SIGINT drains admitted iterations across scenarios and flushes samples', {timeout:30000}, async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.drain-'));
  const server=createServer();
  const controller=new AbortController();
  t.after(async()=>{
    controller.abort();
    server.closeAllConnections();
    server.close();
    await rm(dir,{recursive:true,force:true});
  });
  const held=[],seen=[];
  const started=Promise.withResolvers();
  server.on('request',(req,res)=>{
    seen.push(req.url);
    if(req.url.endsWith('/hold')&&held.length<2){
      held.push(res);
      if(held.length===2)started.resolve();
    }else res.end('ok');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const names=['shop','search'],file=join(dir,'project.yaml'),manifest=join(dir,'assignment.json');
  const base='http://127.0.0.1:'+server.address().port;
  await writeFile(manifest,JSON.stringify({version:1,scenarios:names.map((scenarioRef,executionIndex)=>{
    const scenarioId='scn-000000000'+(executionIndex+1);
    return {scenarioId,scenarioRef,executor:'journey',executionIndex,artifactStem:'0'+executionIndex+'-'+scenarioId};
  })}));
  await writeFile(file,stringify({execution:names.map(scenario=>({scenario,iterations:5})),
    scenarios:Object.fromEntries(names.map(name=>[name,{steps:['hold','finish'].map(step=>({request:{url:base+'/'+name+'/'+step}}))}]))}));
  const run=promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run',file,'--json','--frozen'],{
    signal:controller.signal,timeout:20000,cwd:dir,env:{...process.env,MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-1',MAXOPERF_SCENARIO_MANIFEST:manifest}
  });
  await Promise.race([started.promise,run.then(()=>assert.fail('premature exit'))]);
  assert.ok(run.child.kill('SIGINT'));
  await Promise.race([delay(300),run.then(()=>assert.fail('lost active requests'))]);
  for(const res of held)res.end('ok');
  const report=JSON.parse((await run).stdout);
  assert.equal(report.completed,2);
  assert.equal(report.failed,0);
  assert.equal(report.drained,true);
  const rows=(await readFile(join(report.directory,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  for(const name of names)assert.equal(rows.filter(row=>row.scenario_ref===name&&row.sample_kind==='request'&&row.outcome==='passed'&&row.label===name).reduce((n,r)=>n+r.count,0),2);
  assert.deepEqual(seen.sort(),names.flatMap(name=>['/'+name+'/finish','/'+name+'/hold']).sort());
});

test('a run drain releases paused admissions while cancellation takes priority', async()=>{
  const drain=new AbortController(),cancel=new AbortController();
  const pacer=createPacer(parsePacing({iterations:3}),1,cancel.signal,drain.signal);
  pacer.control.apply({kind:'pause'},cancel.signal);
  const waiting=pacer.admit(0,1);
  drain.abort();
  assert.equal(await waiting,false);
  assert.equal(pacer.control.snapshot().stopped,true);
  assert.equal(await pacer.admit(0,2),false);
  cancel.abort(Error('cancel now'));
  await assert.rejects(pacer.admit(0,3),/cancel now/);
  pacer.dispose();
});

test('SDK isolates repeated local execution rows and preserves the run identity',{timeout:15000},async t=>{
  const {runJourney,ActiveControlRegistry}=await import('@maxoperf/miniperf');
  const root=await mkdtemp(join(process.cwd(),'.local-control-'));
  const pending=[];
  const server=createServer((req,res)=>pending.push({path:req.url,res}));
  const controller=new AbortController();
  t.after(async()=>{
    controller.abort();
    server.closeAllConnections();
    server.close();
    await rm(root,{recursive:true,force:true});
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const file=join(root,'local.yaml');
  const url='http://127.0.0.1:'+server.address().port+'/${run.id}/${user.id}';
  await writeFile(file,stringify({execution:[1,2].map(()=>({scenario:'cart',iterations:2})),
    scenarios:{cart:{steps:[{request:{url}}]}}}));
  const controls=new ActiveControlRegistry({runId:'demo',sessionId:'session'});
  const run=runJourney(file,{controls,directory:join(root,'results'),signal:controller.signal});
  await Promise.race([run.then(()=>assert.fail('premature exit')),(async()=>{
    for(let i=0;i<200&&pending.length<2&&!controller.signal.aborted;i++)await delay(10);
  })()]);
  assert.deepEqual(pending.map(r=>r.path).sort(),['/demo/1','/demo/2']);
  await controls.refreshRevisions();
  const targets=controls.targets();
  assert.deepEqual(targets.map(t=>t.scenarioId),['cart','cart']);
  assert.notEqual(targets[0].actorId,targets[1].actorId);
  const command={kind:'stop',revision:1,previousRevision:0,runId:'demo',sessionId:'session',
    correlationId:'stop-one',selector:{runnerId:'local',scenarioId:'cart'}};
  assert.equal((await controls.command(targets[0].actorId,command)).status,'applied');
  for(const item of pending)item.res.end('ok');
  for(let i=0;i<200&&pending.length<3;i++)await delay(10);
  assert.equal(pending[2]?.path,'/demo/2');
  pending[2].res.end('ok');
  assert.equal((await run).completed,3);
  assert.deepEqual(controls.targets(),[]);
});

test('local control rejects invalid run paths and partial managed identities before listening',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.control-input-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const socket=join(dir,'control.sock');
  const file=join(dir,'demo.yaml');
  await writeFile(file,stringify({scenarios:{demo:{steps:[{request:{url:'http://127.0.0.1:1/'}}]}}}));
  for(const extra of [{MINIPERF_CONTROL_RUN_ID:'x/../../other'},{MAXOPERF_RUNNER_ID:'partial'}]){
    await assert.rejects(promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run',file,'--json'],{
      cwd:dir,timeout:8000,env:{...process.env,MINIPERF_CONTROL_RUN_ID:'test',
        MINIPERF_CONTROL_SOCKET:socket,MINIPERF_CONTROL_TOKEN:'private-test-token',...extra}
    }),error=>/invalid local control run ID|managed.*assignment|managed.*identity/i.test(error.stderr));
    await assert.rejects(stat(socket),{code:'ENOENT'});
  }
});
