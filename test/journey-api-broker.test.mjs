// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {brokerApiStep,brokerStep} from '../dist/journey/broker.js';
import {evaluateApiRuntime} from '../dist/journey/api-runtime.js';
import {RuntimeFailure} from '../dist/journey/runtime.js';

const linux={skip:process.platform!=='linux',timeout:5000};
const origin='https://shop.example';
const node={stepId:'mp-api-'+'a'.repeat(64),mode:'assert',path:'steps[1]'};
const grant={id:node.stepId,mode:'assert',op:'assert',refs:[],origins:[origin]};
const hello={schemaVersion:2,runId:'run',runnerId:'worker',node:grant};
const response={status:200,body:'{"password":"hidden-body","state":"available"}',headers:{authorization:'Bearer hidden-header'}};
const assertion=(frame,outcome='pass')=>({decision:{kind:'assertion',outcome,schemaVersion:2,
  observationId:frame.body.observation.observationId}});

async function fixture(t){
  const root=await mkdtemp('.api-broker-');
  const broker={path:join(root,'socket'),handshake:'a'.repeat(64)};
  const frames=[],records=[];
  const state={hello,reply:assertion,ack:{accepted:true}};
  const server=createServer(socket=>{
    socket.on('error',()=>socket.destroy());
    createInterface({input:socket}).on('error',e=>{if(!['ECONNRESET','EPIPE'].includes(e.code))throw e;}).on('line',line=>{
      const frame=JSON.parse(line);
      frames.push(frame);
      const reply=frame.operation==='evaluate'?state.reply(frame):frame.operation==='complete'?state.ack:state.hello;
      if(reply)socket.write(JSON.stringify(reply)+'\n');
    });
  });
  server.listen(broker.path);
  await once(server,'listening');
  t.after(async()=>{server.close();await rm(root,{recursive:true,force:true});});
  const evaluate=(provider,signal=t.signal,source=response)=>evaluateApiRuntime('hidden-instruction',source,
    {signal,provider,budget:{remaining:1},allowRuntime:true});
  const run=(execute=evaluate,signal=t.signal,step=node,site=origin)=>
    brokerApiStep(broker,'run','worker',step,site,signal,r=>records.push(r),execute);
  return {broker,state,frames,records,run,evaluate};
}

test('one API assertion sends only masked evidence and completes its own invocation',linux,async t=>{
  const {frames,records,run}=await fixture(t);
  await run();
  assert.deepEqual(frames.map(f=>f.operation),[undefined,'evaluate','complete']);
  const [start,attempt,complete]=frames;
  assert.equal(start.stepId,node.stepId);
  assert.equal(start.schemaVersion,1);
  assert.equal(attempt.body.decisionIndex,0);
  assert.deepEqual(attempt.body.values,{});
  assert.deepEqual(attempt.body.observation,{schemaVersion:2,mode:'assert',redacted:true,
    observationId:attempt.body.observation.observationId,response:{status:200,body:'{"state":"available"}'}});
  for(const frame of [attempt,complete]){
    assert.equal(frame.origin,origin);
    assert.ok(frame.remainingMs>=1&&frame.remainingMs<=20000);
    assert.equal(frame.body.invocationId,records[0].invocationId);
    assert.equal(frame.body.browserId,start.browserId);
    assert.equal(frame.body.stepId,node.stepId);
    assert.equal(frame.body.runId,'run');
    assert.equal(frame.body.runnerId,'worker');
  }
  assert.deepEqual(records,[{invocationId:complete.body.invocationId,outcome:'passed',reasonCode:'assertion_passed',
    decisions:1,aiMs:complete.body.aiMs,actionMs:0}]);
  assert.equal(complete.body.reasonCode,'assertion_passed');
  assert.equal(complete.body.outcome,'passed');
  assert.doesNotMatch(JSON.stringify([attempt,complete,records]),/hidden-|handshake|password|pngBase64/);
});

test('reject browser identities, malformed origins and mismatched grants before observing the response',linux,async t=>{
  const {broker,frames,state,run}=await fixture(t);
  for(const step of [{...node,mode:'act'},{...node,stepId:'mp-'+'a'.repeat(64)},{...node,stepId:'mp-api-123'}])
    await assert.rejects(run(assert.fail,t.signal,step),/NOT_AUTHORIZED/);
  for(const site of [origin+'/',origin+'/book','https://*.example','*','file:///var/tmp'])
    await assert.rejects(run(assert.fail,t.signal,node,site),/NOT_AUTHORIZED/);
  await assert.rejects(brokerStep(broker,'run','worker',node,{url:()=>origin},t.signal,assert.fail,assert.fail),/NOT_AUTHORIZED/);
  assert.equal(frames.length,0);
  for(const change of [{runnerId:'other'},{runId:'other'},...[
    {mode:'act'},{op:'click'},{id:'other'},{origins:['*',origin]},{origins:['https://other.example']},
    {refs:['other']},{input:'worker'},{variable:'worker'},
  ].map(patch=>({node:{...grant,...patch}}))]){
    state.hello={...hello,...change};
    await assert.rejects(run(assert.fail),/NOT_AUTHORIZED/);
  }
  assert.ok(frames.every(frame=>!frame.operation));
});

// feature: errorCodes/RUNTIME_AI_BUDGET_EXCEEDED
test('false assertions retain their KPI category and broker refusal codes survive provider wrapping',linux,async t=>{
  const {state,frames,run,records}=await fixture(t);
  state.reply=frame=>assertion(frame,'fail');
  await assert.rejects(run(),error=>error instanceof RuntimeFailure&&error.name==='AssertionError'&&error.message==='RUNTIME_AI_ASSERTION_FALSE');
  assert.equal(records[0].outcome,'assertion_failed');
  assert.equal(frames.at(-1).body.reasonCode,'RUNTIME_AI_ASSERTION_FALSE');
  for(const code of ['RUNTIME_AI_BUDGET_EXCEEDED','RUNTIME_AI_NOT_AUTHORIZED','RUNTIME_AI_TIMEOUT','OTHER_PRIVATE']){
    state.reply=()=>({code});
    const reason=code==='OTHER_PRIVATE'?'RUNTIME_AI_PROVIDER_UNAVAILABLE':code;
    await assert.rejects(run(),error=>error instanceof RuntimeFailure&&error.message===reason);
    // No decision was stored, so the receipt to MaxoPerf claims none; the local record keeps the refusal code.
    assert.equal(frames.at(-1).body.reasonCode,'capture_failed');
    assert.equal(records.at(-1).reasonCode,reason);
    assert.equal(records.at(-1).outcome,'operational_failure');
  }
});

test('never retries stale, wrong-kind or duplicate decisions or trusts a mismatched receipt',linux,async t=>{
  const {state,frames,records,run,evaluate}=await fixture(t);
  for(const [reply,reason] of [
    [()=>({decision:{kind:'assertion',outcome:'pass',schemaVersion:2,observationId:'other'}}),'TARGET_CHANGED'],
    [f=>({decision:{kind:'wait',ms:1,schemaVersion:2,observationId:f.body.observation.observationId}}),'PROVIDER_UNAVAILABLE'],
  ]){
    state.reply=reply;
    await assert.rejects(run(),new RegExp(reason));
    assert.equal(records.at(-1).outcome,'operational_failure');
  }
  state.reply=assertion;
  await assert.rejects(run(async provider=>({...await evaluate(provider),observationId:'forged'})),/PROVIDER_UNAVAILABLE/);
  await assert.rejects(run(async provider=>{
    const first=await evaluate(provider);
    await evaluate(provider);
    return first;
  }),/PROVIDER_UNAVAILABLE/);
  assert.equal(frames.filter(f=>f.operation==='evaluate').length,4);
  assert.ok(records.every(row=>row.outcome==='operational_failure'));
});

test('pre-decision errors use the capture receipt and a lost acknowledgment never records a pass',linux,async t=>{
  const {state,frames,records,run,evaluate}=await fixture(t);
  await assert.rejects(run(p=>evaluate(p,t.signal,{status:200,body:'<html>private'})),/EVIDENCE_UNAVAILABLE/);
  assert.deepEqual(frames.map(f=>f.operation),[undefined,'complete']);
  assert.equal(frames.at(-1).body.reasonCode,'capture_failed');
  assert.equal(frames.at(-1).body.aiMs,0);
  assert.equal(records[0].decisions,0);
  state.ack={accepted:false};
  await assert.rejects(run(),/RECEIPT_UNCONFIRMED/);
  assert.equal(records[1].reasonCode,'RUNTIME_AI_RECEIPT_UNCONFIRMED');
  assert.equal(records[1].outcome,'operational_failure');
  assert.equal(frames.filter(f=>f.operation==='evaluate').length,1);
});

test('aborting before admission or during evaluation never publishes a late success',linux,async t=>{
  const {state,frames,records,run,evaluate}=await fixture(t);
  await assert.rejects(run(assert.fail,AbortSignal.abort()),/CANCELLED/);
  assert.equal(frames.length,0);
  const stop=new AbortController();
  state.reply=frame=>{stop.abort();return assertion(frame);};
  await assert.rejects(run(p=>evaluate(p,stop.signal),stop.signal),/CANCELLED/);
  assert.equal(records.length,1);
  assert.equal(records[0].reasonCode,'RUNTIME_AI_CANCELLED');
  assert.equal(frames.filter(f=>f.operation==='evaluate').length,1);
});

test('never forwards browser artifacts, headers or a credential as API evidence',linux,async t=>{
  const {frames,records,run}=await fixture(t);
  const api={schemaVersion:2,observationId:'740fd74a-4b6f-4efb-96ee-aa81ae7a2c90',mode:'assert',redacted:false,
    response:{status:200,body:'available'}};
  for(const patch of [{pngBase64:'private'}, {mode:'act'},
    {response:{...api.response,headers:{cookie:'private'}}},{response:{status:200,body:'Bearer private'}}]){
    await assert.rejects(run(provider=>provider.decideApi('ignored',{...api,...patch},t.signal)),/EVIDENCE_UNAVAILABLE/);
  }
  assert.equal(records.length,4);
  assert.ok(frames.every(frame=>frame.operation!=='evaluate'));
  assert.doesNotMatch(JSON.stringify([frames,records]),/private|ignored/);
});

// feature: errorCodes/RUNTIME_AI_RECEIPT_UNCONFIRMED
test('unexpected decision or receipt fields cannot convert a failure to success',linux,async t=>{
  const {state,run,records,frames}=await fixture(t);
  state.reply=frame=>({...assertion(frame),unexpected:'private'});
  // The worker may have stored the decision, so the receipt is unconfirmed and no capture_failed is sent.
  await assert.rejects(run(),/RECEIPT_UNCONFIRMED/);
  assert.equal(frames.some(f=>f.operation==='complete'),false);
  state.reply=assertion;
  state.ack={accepted:true,code:'RUNTIME_AI_NOT_AUTHORIZED'};
  await assert.rejects(run(),/RECEIPT_UNCONFIRMED/);
  assert.ok(records.every(row=>row.outcome==='operational_failure'));
});

test('a managed API step keeps an uncertain tool outcome, decided or not',linux,async t=>{
  const {records,run,frames}=await fixture(t);
  const lost={outcome:'operational_failure',reasonCode:'RUNTIME_AI_ACTION_UNCERTAIN',decisions:0,aiMs:0};
  await assert.rejects(run(async()=>lost),{message:'RUNTIME_AI_ACTION_UNCERTAIN'});
  assert.equal(records.at(-1).reasonCode,'RUNTIME_AI_ACTION_UNCERTAIN');
  assert.equal(frames.at(-1).operation,'complete');
  const controller=new AbortController();
  await assert.rejects(run(async()=>{controller.abort();return lost;},controller.signal),{message:'RUNTIME_AI_ACTION_UNCERTAIN'});
  assert.equal(records.at(-1).reasonCode,'RUNTIME_AI_ACTION_UNCERTAIN');
});
