import {libraryRequest} from '../examples/journey/server.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {readFile,mkdtemp,rm,writeFile,unlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createServer as httpServer} from 'node:http';
import {promisify} from 'node:util';
import {execFile,spawnSync} from 'node:child_process';
import {brokerStep,takeBroker} from '../dist/journey/broker.js';

const linux={skip:process.platform!=='linux'};
const node={stepId:'mp-'+'3'.repeat(64),mode:'act',path:'steps[0]'};
const origin='https://shop.example';
const grant={schemaVersion:2,runId:'run',runnerId:'worker',node:{id:node.stepId,mode:'act',op:'click',refs:[],origins:[origin]}};

async function fixture(t){
  const root=await mkdtemp('.broker-');
  const path=join(root,'socket');
  const broker={path,handshake:'a'.repeat(64)};
  const frames=[],records=[];
  const state={hello:grant,ack:{accepted:true}};
  const server=createServer(socket=>{
    socket.on('error',()=>socket.destroy());
    createInterface({input:socket}).on('error',error=>{if(error.code!=='ECONNRESET')throw error}).on('line',line=>{
      const frame=JSON.parse(line);
      frames.push(frame);
      const reply=state.reply?state.reply(frame):frame.operation==='evaluate'?{decision:{kind:'wait',ms:1}}:
        frame.operation==='complete'?state.ack:state.hello;
      if(reply!==undefined)socket.write(JSON.stringify(reply)+'\n');
    });
  });
  server.listen(path);
  await once(server,'listening');
  t.after(async()=>{server.close();await rm(root,{recursive:true,force:true})});
  const page={url:()=>origin+'/private'};
  const run=fn=>brokerStep(broker,'run','worker',node,page,new AbortController().signal,r=>records.push(r),fn);
  return {state,run,frames,records,root,broker,fence:path+'.fence'};
}

test('the handshake is consumed before any browser or user binding sees it',linux,()=>{
  process.env.MAXOPERF_RUNTIME_AI_HANDSHAKE='f'.repeat(64);
  process.env.MAXOPERF_RUNTIME_AI_SOCKET='/work/socket';
  assert.equal(takeBroker().path,'/work/socket');
  assert.equal(takeBroker(),undefined);
  process.env.MAXOPERF_RUNTIME_AI_SOCKET='/work/socket';
  assert.throws(takeBroker,/NOT_AUTHORIZED/);
  assert.equal(takeBroker(),undefined);
});

test('mismatched and oversized grants never receive an observation',linux,async t=>{
  const {state,run,frames}=await fixture(t);
  for(const change of [{runnerId:'other'},{runId:'other'},{schemaVersion:1},...[
    {mode:'type'},{id:'different'},{op:'assert'},{refs:['unexpected']},{origins:['https://other.example']}
  ].map(patch=>({node:{...grant.node,...patch}}))]){
    state.hello={...grant,...change};
    await assert.rejects(run(assert.fail),/NOT_AUTHORIZED/);
  }
  state.hello={...grant,padding:'x'.repeat(300000)};
  await assert.rejects(run(assert.fail),/PROVIDER_UNAVAILABLE/);
  assert.ok(frames.every(f=>f.handshake&&!f.operation));
});

test('missing, cancelled and timed-out handshakes never invoke the managed action',linux,async t=>{
  const {broker,state,frames}=await fixture(t);
  const page={url:()=>origin+'/cart'};
  const start=(signal,path=broker.path)=>brokerStep({...broker,path},'run','worker',node,page,
    signal,assert.fail,assert.fail);
  await assert.rejects(start(new AbortController().signal,broker.path+'.missing'),/RUNTIME_AI_PROVIDER_UNAVAILABLE/);
  const controller=new AbortController();
  state.reply=()=>{controller.abort();};
  await assert.rejects(start(controller.signal),/RUNTIME_AI_CANCELLED/);
  state.reply=()=>undefined;
  await assert.rejects(start(AbortSignal.timeout(1000)),/RUNTIME_AI_TIMEOUT/);
  assert.deepEqual(frames.map(f=>f.stepId),[node.stepId,node.stepId]);
  assert.ok(frames.every(frame=>!frame.operation));
});

test('bounded observations share one invocation and a lost acknowledgment never replays it',linux,async t=>{
  const {state,run,frames,records,fence}=await fixture(t);
  await writeFile(fence,'');
  state.ack={accepted:false};
  await assert.rejects(run(async(provider,options)=>{
    for(let i=0;i<2;i++)await provider.decide('private-prompt',{mode:'act',observationId:'obs-'+i});
    const release=options.acquire();
    const exclusive=()=>spawnSync('/usr/bin/flock',['--exclusive','--nonblock',fence,'true']).status;
    try{assert.equal(exclusive(),1)}finally{release()}
    assert.equal(exclusive(),0);
    await unlink(fence);
    assert.throws(options.acquire,/CANCELLED/);
    options.onReceipt({invocationId:options.invocationId,outcome:'passed',reasonCode:'clicked',decisions:2,aiMs:1,actionMs:1});
  }),/RECEIPT_UNCONFIRMED/);
  assert.equal(records[0].outcome,'operational_failure');
  assert.equal(frames.length,4);
  const [,a,b,end]=frames;
  assert.equal(a.body.invocationId,end.body.invocationId);
  assert.equal(b.body.invocationId,end.body.invocationId);
  assert.notEqual(a.body.attemptId,b.body.attemptId);
  assert.deepEqual([a.body.decisionIndex,b.body.decisionIndex],[0,1]);
  assert.doesNotMatch(JSON.stringify([a,b,end]),/private|handshake/);
});

test('broker checks the resolved origin of a managed public URL before receiving evidence', {
  skip: process.platform !== 'linux' || !process.env.MINIPERF_TEST_CHROME,
  timeout: 105000,
}, async t => {
  const {root,broker,state,frames}=await fixture(t);
  const calls=[];
  const server=httpServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    calls.push([req.url,req.headers['x-reader']]);
    libraryRequest(req,res);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const target='http://127.0.0.1:'+server.address().port;
  const manifest=resolve(root,'manifest.json');
  await writeFile(manifest,JSON.stringify({version:1,scenarios:[{
    executor:'journey',scenarioRef:'reserve',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001',
  }]}));
  // Keep the managed default browser and budget for cold startup
  // before checking both denied and approved evidence delivery.
  const source=await readFile('examples/journey/managed-reservation.yaml','utf8');
  const browser={timeout:'30s'};
  await writeFile(join(root,'shop.yaml'),source+'\nbrowser: '+JSON.stringify(browser)+'\n');
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile','shop.yaml'],{cwd:root});
  let approved=origin;
  state.reply=frame=>{
    if(frame.operation==='evaluate')return {decision:{
      schemaVersion:2,observationId:frame.body.observation.observationId,kind:'assertion',outcome:'pass',
    }};
    if(frame.operation==='complete')return {accepted:true};
    return {...grant,node:{id:frame.stepId,mode:'assert',op:'assert',refs:[],origins:[approved]}};
  };
  const run=out=>promisify(execFile)(process.execPath,[
    resolve('dist/cli.js'),'run','shop.yaml','--frozen','--json','--output',out,
  ],{cwd:root,timeout:45000,signal:t.signal,env:{
    ...process.env, MAXOPERF_RUN_ID:'run', MAXOPERF_RUNNER_ID:'worker', MAXOPERF_SCENARIO_MANIFEST:manifest,
    MAXOPERF_RUNTIME_AI_SOCKET:resolve(broker.path), MAXOPERF_RUNTIME_AI_HANDSHAKE:broker.handshake,
    MAXOPERF_PUBLIC_ENV:JSON.stringify({READER:'private-sentinel',SITE:target}),
  }});
  await assert.rejects(run('denied'),/RUNTIME_AI_NOT_AUTHORIZED/);
  assert.deepEqual(frames.map(f=>f.operation),[undefined]);
  approved=target;
  const {stdout}=await run('approved');
  assert.equal(JSON.parse(stdout).completed,1);
  assert.deepEqual(frames.map(f=>f.operation),[undefined,undefined,'evaluate','complete']);
  const visit=[['/api/books','private-sentinel'],['/record',undefined]];
  assert.deepEqual(calls,[...visit,...visit]);
  assert.equal(frames[2].origin,target);
  assert.deepEqual(frames[2].body.values,{});
  assert.equal(frames[3].body.outcome,'passed');
  assert.doesNotMatch(JSON.stringify(frames)+stdout,/private-sentinel/);
});

test('managed value operations require worker markers and exact approved origins',linux,async t=>{
  const {state,broker,frames}=await fixture(t);
  const page={url:()=>origin+'/checkout'};
  for(const mode of ['type','read']){
    const field=mode==='type'?'input':'variable';
    const allowed={...grant.node,mode,op:mode,[field]:'worker'};
    const run=fn=>brokerStep(broker,'run','worker',{...node,mode},page,t.signal,assert.fail,fn);
    state.hello={...grant,node:allowed};
    assert.equal(await run(async()=>true),true);
    for(const patch of [{[field]:'otherValue'},{[field]:undefined},{origins:['*']},{origins:[origin,'*']},
      {[mode==='type'?'variable':'input']:'worker'}]){
      state.hello={...grant,node:{...allowed,...patch}};
      await assert.rejects(run(assert.fail),/NOT_AUTHORIZED/);
    }
  }
  assert.ok(frames.every(frame=>!frame.operation));
});
