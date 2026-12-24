// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import * as internal from '../dist/journey/api-runtime-bridge.js';
import {isSampled,majorityVote,runtimeGate} from '../dist/journey/runtime-sampling.js';
import {budgetCounter} from '../dist/journey/decision-budget.js';

const body='{"order":"accepted"}';
const verdictFor=outcomes=>({observationId})=>({kind:'assertion',schemaVersion:2,observationId,outcome:outcomes.shift()??'pass'});
async function fixture(t,{outcomes=[],users=4,iterations=1,...overrides}={}){
  const calls=[],receipts=[],warnings=[],controller=new AbortController();
  const bridge=await internal.startScopedApiRuntimeBridge({allowRuntime:true,signal:controller.signal,parallelism:8,
    maxCalls:users*iterations,maxCallsPerUser:iterations,
    steps:[{scenario:'default',stepId:'ok',instruction:'Accepted?'}],
    provider:{async decideApi(i,e){calls.push(e);return verdictFor(outcomes)(e);}},
    onReceipt:r=>receipts.push(r),onWarning:m=>warnings.push(m),...overrides});
  t.after(()=>bridge.close());
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
  const send=async(vu,iteration=0,changes={})=>{
    const res=await fetch('http://127.0.0.1:'+port+'/evaluate',{method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json','x-miniperf-skippable':'1'},
      body:JSON.stringify({scenario:'default',stepId:'ok',vu,iteration,status:200,body,...changes})});
    return {status:res.status,json:await res.json().catch(()=>({}))};
  };
  return {calls,receipts,warnings,bridge,send};
}

test('cohort sampling drives the bridge sampled-out gate: only the cohort calls the model',async t=>{
  const {send,calls,receipts}=await fixture(t,{sampling:{strategy:'cohort',users:2}});
  const answers=[];
  for(const vu of [1,2,3,4])answers.push((await send(vu)).json.outcome);
  assert.deepEqual(answers,['pass','pass','skipped','skipped']);
  assert.equal(calls.length,2);
  assert.deepEqual(receipts.filter(r=>r.outcome==='skipped').map(r=>r.reasonCode),Array(2).fill('RUNTIME_AI_SAMPLED_OUT'));
});

test('iterationsEvery samples every Nth iteration',async t=>{
  const {send,calls}=await fixture(t,{users:1,iterations:6,sampling:{strategy:'iterationsEvery',iterationsEvery:3}});
  const answers=[];
  for(let i=0;i<6;i++)answers.push((await send(1,i)).json.outcome);
  assert.deepEqual(answers,['pass','skipped','skipped','pass','skipped','skipped']);
  assert.equal(calls.length,2);
});

test('two agreeing samples promote a verdict a later non-sampled iteration reuses with no call',async t=>{
  const {send,calls,receipts}=await fixture(t,{sampling:{strategy:'cohort',users:2},compileMajority:true,maxCalls:8,maxCallsPerUser:2,users:4});
  // The non-sampled VU blocks until the cohort agrees (Q1).
  const waiting=send(3);
  await send(1);await send(2);
  assert.equal((await waiting).json.outcome,'pass');
  assert.equal((await send(4)).json.outcome,'pass');
  assert.equal(calls.length,2);
  assert.equal(receipts.filter(r=>r.deduplicated).length,2);
});

test('disagreeing samples are reported and promote nothing',async t=>{
  const {send,calls,bridge,warnings}=await fixture(t,{outcomes:['pass','fail'],
    sampling:{strategy:'cohort',users:2},compileMajority:true,timeoutMs:2000});
  await send(1);await send(2);
  assert.equal(bridge.disagreements.length,1);
  assert.equal(warnings.length,1);
  // Not reused: the next iteration is evaluated by the model itself.
  assert.equal((await send(3)).json.outcome,'pass');
  assert.equal(calls.length,3);
});

test('max_decisions is the bridge maxCalls counter and answers 429 then reports exhausted',async t=>{
  const {send,bridge,calls}=await fixture(t,{users:2,iterations:1,maxCalls:2,maxCallsPerUser:1});
  assert.deepEqual(bridge.budget,{exhausted:false});
  await send(1,0,{stepId:'ok'});await send(2);
  assert.deepEqual(bridge.budget,{exhausted:true,reason:'max_decisions'});
  assert.equal((await send(3)).status,429);
  assert.equal(calls.length,2);
});

test('max_cost_usd stops the run independently of the call count',async t=>{
  const {send,bridge,calls}=await fixture(t,{users:4,maxCostUsd:0.15,costOf:()=>0.1});
  await send(1);await send(2);
  assert.deepEqual(bridge.budget,{exhausted:true,reason:'max_cost_usd'});
  assert.equal((await send(3)).status,429);
  assert.equal(calls.length,2);
});

test('max_cost_usd without a reported cost is unset and said once, never zero',async t=>{
  const {send,bridge,warnings}=await fixture(t,{users:4,maxCostUsd:0.01});
  await send(1);await send(2);await send(3);
  assert.equal(warnings.length,1);
  assert.deepEqual(bridge.budget,{exhausted:false});
});

test('unconfigured bridge keeps sampleRate, dedupe and maxCalls behavior',async t=>{
  const {send,calls,receipts}=await fixture(t,{dedupe:true,users:3});
  await send(1);await send(2);
  assert.equal(calls.length,1);
  assert.equal(receipts[1].deduplicated,true);
});

test('vote and counter units',()=>{
  assert.equal(isSampled({strategy:'cohort',users:2},2,5),true);
  assert.equal(isSampled({strategy:'cohort',users:2},3,0),false);
  const pass={outcome:'passed',reasonCode:'x'},fail={outcome:'assertion_failed',reasonCode:'y'};
  const three=majorityVote(3);
  assert.equal(three.record('k',pass).state,'pending');
  assert.equal(three.record('k',fail).state,'pending');
  assert.equal(three.record('k',pass).state,'promoted');
  assert.equal(budgetCounter({remaining:0}).exhausted.reason,'max_decisions');
});

test('browser gate mirrors the bridge: sampled-out, reuse after agreement, same receipt shape',async()=>{
  const gate=runtimeGate({sampling:{strategy:'cohort',users:2},compile_majority:true});
  assert.deepEqual([1,2,3].map(vu=>gate.sampled(vu,0)),[true,true,false]);
  const pass={outcome:'passed',reasonCode:'assertion_passed'};
  gate.settle('e',pass,true);gate.settle('e',pass,true);
  assert.deepEqual(gate.known('e'),pass);
  const {sampledOutReceipt}=await import('../dist/journey/runtime-sampling.js');
  assert.equal(sampledOutReceipt.reasonCode,'RUNTIME_AI_SAMPLED_OUT');
});

// Browser path: needs Chrome (MINIPERF_TEST_CHROME).
const chrome=process.env.MINIPERF_TEST_CHROME;
test('browser runtime gate: cohort calls the model, others are skipped or reuse the agreed verdict',
  {skip:!chrome&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000},async t=>{
  const {chromium}=await import('playwright-core');
  const {evaluateRuntime}=await import('../dist/journey/runtime.js');
  const browser=await chromium.launch({executablePath:chrome});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route('https://shop.example/**',r=>r.fulfill({contentType:'text/html',body:'<p>Order accepted</p>'}));
  await page.goto('https://shop.example/');
  const ai={instruction:'Accepted?',action:'assert'};
  const run=async(gate,vu,iteration,decide,extra={})=>{
    const receipts=[],skipped=[];
    try{await evaluateRuntime(ai,page,decide,new AbortController().signal,
      {sample:{gate,vu,iteration,onSkipped:r=>skipped.push(r)},onReceipt:r=>receipts.push(r),...extra});}
    catch(e){return {error:e,receipts,skipped};}
    return {receipts,skipped};
  };
  let calls=0;
  const pass=async(_,e)=>{calls++;return {kind:'assertion',schemaVersion:2,observationId:e.observationId,outcome:'pass'};};
  // Sampling only: the non-sampled VU is skipped with the bridge's reason code, no model call.
  const plain=runtimeGate({sampling:{strategy:'cohort',users:1}});
  assert.equal((await run(plain,1,0,pass)).receipts[0].decisions,1);
  const out=await run(plain,2,0,pass);
  assert.deepEqual(out.skipped.map(r=>[r.outcome,r.reasonCode]),[['skipped','RUNTIME_AI_SAMPLED_OUT']]);
  assert.equal(out.receipts.length,0);
  assert.equal(calls,1);
  // Majority: two agreeing cohort decisions, then a non-sampled VU reuses with deduplicated receipts.
  const maj=runtimeGate({sampling:{strategy:'cohort',users:2},compile_majority:true});
  await run(maj,1,0,pass);await run(maj,2,0,pass);
  const reused=await run(maj,3,0,async()=>assert.fail('no model call'));
  assert.equal(reused.receipts[0].deduplicated,true);
  assert.equal(reused.receipts[0].outcome,'passed');
  assert.equal(calls,3);
});
