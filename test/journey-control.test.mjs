import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {mkdtemp,writeFile,stat,rm} from 'node:fs/promises';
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

test('scenario IPC pauses before next iteration, resumes once and drains an active request', {timeout:30000}, async t=>{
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
    signal:controller.signal,timeout:20000,cwd:dir,env:{...process.env,MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-1',
    MAXOPERF_SCENARIO_MANIFEST:manifest,MINIPERF_CONTROL_TOKEN:token,MINIPERF_CONTROL_SOCKET:socketPath}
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
  assert.equal(target.scenarioId,scenarioId);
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
