// tier: integration
// TASK-1970 SUBTASK-05 qualification: one run of the whole feature, real Chrome and real HTTP, deterministic stub model.
// MINIPERF_TEST_CHROME=/usr/bin/google-chrome node --test test/mixed-load-qualification.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runJourney} from '@maxoperf/miniperf';
import * as bridgeModule from '../dist/journey/api-runtime-bridge.js';
import {estimateRuntime} from '../dist/journey/decision-budget.js';
import {runtimeGate} from '../dist/journey/runtime-sampling.js';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const native={skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:90000};
const pass=e=>({kind:'assertion',schemaVersion:2,observationId:e.observationId,outcome:'pass'});

async function target(t){
  const seen=[];
  const server=createServer((req,res)=>{
    seen.push([req.headers['x-user'],req.url,req.headers.cookie??'']);
    if(req.url==='/login')return res.writeHead(200,{'set-cookie':'sid=S1; Path=/','content-type':'application/json'}).end('{"token":"T1"}');
    if(req.url==='/page')return res.writeHead(200,{'content-type':'text/html'}).end('<title>Q</title><p>Order accepted</p>');
    if(req.url==='/order')return res.writeHead(200,{'content-type':'application/json'}).end('{"order":"accepted"}');
    res.writeHead(/sid=S1/.test(req.headers.cookie??'')?200:401).end('ok');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {seen,base:'http://127.0.0.1:'+server.address().port};
}
async function project(t,text){
  const dir=await mkdtemp(join(tmpdir(),'mixed-qual-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'miniperf.yaml');
  await writeFile(file,text);
  return {dir,file};
}
async function bridge(t,options){
  const calls=[],receipts=[],warnings=[],controller=new AbortController();
  const b=await bridgeModule.startScopedApiRuntimeBridge({allowRuntime:true,signal:controller.signal,parallelism:8,
    steps:[{scenario:'default',stepId:'ok',instruction:'Accepted?'}],
    provider:{async decideApi(i,e){calls.push(e);return options.decide?.(e,calls.length)??pass(e);}},
    onReceipt:r=>receipts.push(r),onWarning:m=>warnings.push(m),...options});
  t.after(()=>b.close());
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=b.environment;
  const send=async(vu,iteration=0)=>{
    const res=await fetch('http://127.0.0.1:'+port+'/evaluate',{method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json','x-miniperf-skippable':'1'},
      body:JSON.stringify({scenario:'default',stepId:'ok',vu,iteration,status:200,body:'{"order":"accepted"}'})});
    return {status:res.status,json:await res.json().catch(()=>({}))};
  };
  return {b,calls,receipts,warnings,send};
}

// feature: scenarioKeys/runtimeAi
test('1 healthy mixed run: both pools, shared state, AI decisions and budget in one result',native,async t=>{
  const {seen,base}=await target(t);
  const {dir,file}=await project(t,`version: 1
browser: {executablePath: ${JSON.stringify(executablePath)}}
execution: [{scenario: shop}]
scenarios:
  shop:
    load: {protocolVus: 2, browserVus: 1}
    runtimeAi: {sampling: {strategy: cohort, users: 2}, budget: {max_decisions: 30, stop_on_exhaust: hard}, compile_majority: true}
    steps:
      - request: {url: ${base}/login, headers: {x-user: u}}
      - request: {url: ${base}/whoami, headers: {x-user: u}}
`);
  const report=await runJourney(file,{directory:dir,signal:t.signal,trustTools:true,runtimeProvider:{supportsVision:false,decideApi:async(i,e)=>pass(e)}});
  console.log('QUALIFICATION healthy report',JSON.stringify(report));
  assert.deepEqual(report.mixedVus,{protocol:2,browser:1});
  assert.equal(report.users,3);
  assert.equal(report.failed,0);
  assert.ok(seen.some(([,url,cookie])=>url==='/whoami'&&cookie.includes('sid=S1')),'a later request carried the shared login cookie');
  assert.ok(report.budget&&report.aiDecisions,'one envelope carries aiDecisions and budget');
  assert.equal(report.budget.exhausted,false);
});

test('1b sampling, majority reuse and the sampled preflight on the real runtime bridge',async t=>{
  const users=6;
  const {b,send,calls,receipts}=await bridge(t,{maxCalls:users,maxCallsPerUser:1,sampling:{strategy:'cohort',users:2},compileMajority:true});
  const waiting=send(3);
  await send(1);await send(2);
  const answers=[(await waiting).json.outcome,...await Promise.all([4,5,6].map(async vu=>(await send(vu)).json.outcome))];
  assert.deepEqual(answers,Array(4).fill('pass'));
  assert.equal(calls.length,2,'2 model calls instead of 6');
  assert.equal(receipts.filter(r=>r.deduplicated).length,4,'non-sampled iterations reused the agreed decision');
  assert.deepEqual(b.budget,{exhausted:false});
  const plan=sampling=>({steps:[{ai:{mode:'runtime'}}],concurrency:users,browsers:['chrome'],pacing:{iterations:3},executor:'journey',scenario:{runtimeAi:{sampling}}});
  const e=estimateRuntime(plan({strategy:'cohort',users:2}));
  console.log('QUALIFICATION calls',calls.length,'of',users,'preflight raw',e.initialDecisions,'sampled',e.sampledDecisions);
  assert.ok(e.sampledDecisions<e.initialDecisions);
});

test('2 hard budget stops with a named reason, never a silent pass',async t=>{
  const byCalls=await bridge(t,{maxCalls:2,maxCallsPerUser:1});
  await byCalls.send(1);await byCalls.send(2);
  assert.deepEqual(byCalls.b.budget,{exhausted:true,reason:'max_decisions'});
  assert.equal((await byCalls.send(3)).status,429);
  assert.equal(byCalls.calls.length,2);
  const byCost=await bridge(t,{maxCalls:9,maxCallsPerUser:1,maxCostUsd:0.15,costOf:()=>0.1});
  await byCost.send(1);await byCost.send(2);
  assert.deepEqual(byCost.b.budget,{exhausted:true,reason:'max_cost_usd'});
  assert.equal((await byCost.send(3)).status,429);
  assert.equal(byCost.calls.length,2);
});

test('3 a sampled disagreement is reported and promotes nothing',async t=>{
  const {b,send,calls,warnings}=await bridge(t,{maxCalls:9,maxCallsPerUser:1,sampling:{strategy:'cohort',users:2},compileMajority:true,timeoutMs:2000,
    decide:(e,n)=>({...pass(e),outcome:n===1?'pass':n===2?'fail':'pass'})});
  await send(1);await send(2);
  assert.equal(b.disagreements.length,1);
  assert.equal(warnings.length,1);
  assert.equal((await send(3)).json.outcome,'pass');
  assert.equal(calls.length,3,'the next input is decided by the model, not reused');
});

test('1c browser pool gate in real Chrome: cohort decides, others reuse the agreed verdict',native,async t=>{
  const {chromium}=await import('playwright-core');
  const {evaluateRuntime}=await import('../dist/journey/runtime.js');
  const {base}=await target(t);
  const browser=await chromium.launch({executablePath});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.goto(base+'/page');
  const gate=runtimeGate({sampling:{strategy:'cohort',users:2},compile_majority:true});
  let calls=0;
  const run=(vu,decide)=>{const receipts=[];return evaluateRuntime({instruction:'Accepted?',action:'assert'},page,decide,new AbortController().signal,
    {sample:{gate,vu,iteration:0,onSkipped:()=>{}},onReceipt:r=>receipts.push(r)}).then(()=>receipts);};
  const decide=async(_,e)=>{calls++;return pass(e);};
  await run(1,decide);await run(2,decide);
  const [reused]=await run(3,async()=>assert.fail('no model call'));
  assert.equal(reused.deduplicated,true);
  assert.equal(calls,2);
});

test('4 a plain scenario is unchanged: no mixedVus, no sampled estimate',native,async t=>{
  const {base}=await target(t);
  const {dir,file}=await project(t,`version: 1
execution: [{scenario: plain, concurrency: 2}]
scenarios:
  plain:
    steps:
      - request: {url: ${base}/login}
`);
  const report=await runJourney(file,{directory:dir,signal:t.signal});
  assert.equal(report.mixedVus,undefined);
  assert.equal(report.aiDecisions,undefined);
  assert.equal(report.budget,undefined);
  assert.equal(report.failed,0);
  assert.deepEqual(Object.keys(estimateRuntime({steps:[{ai:{mode:'runtime'}}],concurrency:2,browsers:['chrome'],pacing:{iterations:1},executor:'journey',scenario:{}})),
    ['perIteration','initialDecisions','decisionsPerStep','peakDemand']);
});

test('1d runtimeAi from the scenario drives a real run: sampling, budget limit and hard stop',async t=>{
  const {base}=await target(t);
  const run=async(runtimeAi,extra='')=>{
    const {dir,file}=await project(t,`version: 1
execution: [{scenario: shop, iterations: 1}]
scenarios:
  shop:
    load: {protocolVus: 6}
    runtimeAi: ${runtimeAi}
    steps:
      - request: {url: ${base}/order}
      - ai: {mode: runtime, action: assert, instruction: 'Order accepted?'}
`);
    let calls=0;
    const report=await runJourney(file,{directory:dir,signal:t.signal,onWarning:()=>{},runtimeProvider:{supportsVision:false,decideApi:async(i,e)=>{calls++;return pass(e);}}}).catch(e=>({error:e}));
    return {report,calls};
  };
  const sampled=await run('{sampling: {strategy: cohort, users: 2}, budget: {max_decisions: 5, stop_on_exhaust: hard}}');
  assert.ok(!sampled.report.error,String(sampled.report.error));
  assert.ok(sampled.calls<6,'fewer model calls than users: '+sampled.calls);
  assert.equal(sampled.report.aiDecisions.sampledOut,4);
  assert.equal(sampled.report.budget.limit,5,'limit comes from the scenario');
  const hard=await run('{budget: {max_decisions: 2, stop_on_exhaust: hard}}');
  assert.ok(hard.calls<=2,'budget stops model calls: '+hard.calls);
  assert.match(String(hard.report.error),/budget exhausted: max_decisions/,'the run stops loudly with the named reason');
});

test('1e load.duration paces both pools and load.regions is refused',async t=>{
  const {base}=await target(t);
  const body=load=>`version: 1
execution: [{scenario: shop}]
scenarios:
  shop:
    load: ${load}
    steps:
      - request: {url: ${base}/order}
`;
  const {file}=await project(t,body('{protocolVus: 1, duration: 1s}'));
  const {readProject}=await import('../dist/journey/project.js');
  assert.equal(readProject(file).plans[0].pacing.durationMs,1000);
  const bad=await project(t,body('{protocolVus: 1, regions: [eu]}'));
  assert.throws(()=>readProject(bad.file),/regions is not supported/);
});
