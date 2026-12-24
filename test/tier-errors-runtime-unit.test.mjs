// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MockAgent,setGlobalDispatcher} from 'undici';
import {compileJourney,runJourney} from '../dist/journey/api.js';
import {providerQueue} from '../dist/journey/api-provider-queue.js';
import {evaluateApiRuntime} from '../dist/journey/api-runtime.js';
import {decisionClock} from '../dist/journey/decision-budget.js';
import {evaluateRuntime,RuntimeFailure} from '../dist/journey/runtime.js';
import {runtimeGate} from '../dist/journey/runtime-sampling.js';

const origin='https://shop.example';
const response={status:200,body:'{"status":"open"}'};
const reply=(evidence,value)=>({schemaVersion:2,observationId:evidence.observationId,...value});
const assertion=outcome=>evidence=>reply(evidence,{kind:'assertion',outcome});
const failing=code=>()=>{throw Object.assign(Error('private'),{code});};
const allow={origins:[origin],methods:['POST']};

/** One decision on a response. `answer` is the model. */
async function decide(answer,options={}){
  let asked=0;
  const model=async(_instruction,evidence)=>{asked++;return answer(evidence);};
  const receipt=await evaluateApiRuntime(options.instruction??'Is the order open?',options.response??response,{
    provider:{decideApi:model,decideControl:model},allowRuntime:true,budget:{remaining:5},signal:new AbortController().signal,...options});
  return {...receipt,asked};
}

test('a decision on a response passes without an error code',async()=>{
  const {outcome,reasonCode,asked}=await decide(assertion('pass'));
  assert.deepEqual([outcome,reasonCode,asked],['passed','assertion_passed',1]);
});

const hooked=decisionClock();
// [code, times the model was asked, answer, options]
const decisions=[
  ['NOT_AUTHORIZED',0,assertion('pass'),{allowRuntime:false}],
  ['CANCELLED',0,assertion('pass'),{signal:AbortSignal.abort()}],
  ['INVALID_STEP',0,assertion('pass'),{instruction:' '}],
  ['EVIDENCE_UNAVAILABLE',0,assertion('pass'),{response:{status:200,body:'<html></html>'}}],
  ['BUDGET_EXCEEDED',0,assertion('pass'),{budget:{remaining:0}}],
  ['PROVIDER_UNAVAILABLE',1,()=>{throw Error('private');}],
  ['PROVIDER_REFUSED',1,failing('refused')],
  ['TIMEOUT',1,()=>new Promise(()=>{}),{timeoutMs:20}],
  ['HOOK_FAILED',1,async evidence=>{await hooked.off(async()=>{throw Error('hook');}).catch(()=>{});return assertion('pass')(evidence);},{clock:hooked}],
  ['ASSERTION_UNCERTAIN',1,assertion('uncertain')],
  ['TARGET_CHANGED',1,()=>({schemaVersion:2,observationId:'another',kind:'assertion',outcome:'pass'})],
  ['TARGET_UNCERTAIN',1,evidence=>reply(evidence,{kind:'action',op:'uncertain'}),{mode:'act',allow}],
  ['REQUEST_DENIED',1,evidence=>reply(evidence,{kind:'request',method:'POST',url:'https://other.example/'}),{mode:'act',allow}],
  ['VALUE_UNAVAILABLE',1,evidence=>reply(evidence,{kind:'value',path:'$.missing'}),{mode:'read'}],
  ['DECISION_INVALID',1,evidence=>reply(evidence,{schemaVersion:3,kind:'decision',value:'yes'}),{mode:'decide'}],
  ['DECISION_UNCERTAIN',1,()=>{throw new RuntimeFailure('DECISION_UNCERTAIN');},{mode:'decide'}],
  // A managed worker raises this one in place of an answer. No value may come with it.
  ['RECEIPT_UNCONFIRMED',1,()=>{throw new RuntimeFailure('RECEIPT_UNCONFIRMED');},{mode:'decide'}],
];
// feature: errorCodes/RUNTIME_AI_NOT_AUTHORIZED errorCodes/RUNTIME_AI_CANCELLED errorCodes/RUNTIME_AI_INVALID_STEP errorCodes/RUNTIME_AI_EVIDENCE_UNAVAILABLE
// feature: errorCodes/RUNTIME_AI_BUDGET_EXCEEDED errorCodes/RUNTIME_AI_PROVIDER_UNAVAILABLE errorCodes/RUNTIME_AI_PROVIDER_REFUSED errorCodes/RUNTIME_AI_TIMEOUT
// feature: errorCodes/RUNTIME_AI_HOOK_FAILED errorCodes/RUNTIME_AI_ASSERTION_UNCERTAIN errorCodes/RUNTIME_AI_TARGET_CHANGED errorCodes/RUNTIME_AI_TARGET_UNCERTAIN
// feature: errorCodes/RUNTIME_AI_REQUEST_DENIED errorCodes/RUNTIME_AI_VALUE_UNAVAILABLE errorCodes/RUNTIME_AI_DECISION_INVALID errorCodes/RUNTIME_AI_DECISION_UNCERTAIN
// feature: errorCodes/RUNTIME_AI_RECEIPT_UNCONFIRMED
for(const [code,asked,answer,options] of decisions)
  test('a decision ends as RUNTIME_AI_'+code,async()=>{
    const receipt=await decide(answer,options);
    assert.deepEqual([receipt.reasonCode,receipt.outcome,receipt.asked],['RUNTIME_AI_'+code,'operational_failure',asked]);
    assert.ok(!('value' in receipt)&&!('choice' in receipt));
    assert.doesNotMatch(JSON.stringify(receipt),/private/);
  });

// feature: errorCodes/RUNTIME_AI_ASSERTION_FALSE
test('a false assertion is a test result and not an operational failure',async()=>{
  const {outcome,reasonCode}=await decide(assertion('fail'));
  assert.deepEqual([outcome,reasonCode],['assertion_failed','RUNTIME_AI_ASSERTION_FALSE']);
});

// feature: errorCodes/RUNTIME_AI_OVERLOADED errorCodes/RUNTIME_AI_QUEUE_TIMEOUT
test('a full queue refuses at once and a queued decision gives up after its time',async()=>{
  const queue=providerQueue(1,1),{signal}=new AbortController();
  assert.equal(await queue.acquire(signal,1000),undefined);
  const waiting=queue.acquire(signal,20);
  assert.equal(await queue.acquire(signal,1000),'RUNTIME_AI_OVERLOADED');
  assert.equal(await waiting,'RUNTIME_AI_QUEUE_TIMEOUT');
  const next=queue.acquire(signal,1000);
  queue.release();
  assert.equal(await next,undefined);
});

/** A page without a browser: one unchanging picture and no elements. */
function page(){
  const png=Buffer.alloc(32);
  png[19]=1;png[23]=1;
  const state={metadata:{viewport:{width:1,height:1},elements:[],masks:[],secretPaintSelectors:[]},targets:[],destinations:[]};
  return {url:()=>origin+'/',locator:()=>({}),screenshot:async()=>png,evaluate:async()=>({metadata:{changed:true}}),
    evaluateHandle:async()=>({...state,evaluate:async(work,other)=>work(state,other),dispose:async()=>{}})};
}
async function look(answer,options={},ai={}){
  let asked=0;
  const receipts=[],skipped=[];
  const work=evaluateRuntime({action:'assert',instruction:'Is it open?',...ai},page(),
    async(_instruction,evidence)=>{asked++;return answer(evidence);},new AbortController().signal,
    {onReceipt:row=>receipts.push(row),...options,...(options.sample&&{sample:{...options.sample,onSkipped:row=>skipped.push(row)}})});
  const message=await work.then(()=>undefined,error=>error.message);
  return {message,asked,receipts,skipped};
}

// [code, times the model was asked, answer, options, step]
const looks=[
  ['INVALID_STEP',0,assertion('pass'),{},{action:'type',input:5}],
  ['SOURCE_CHANGED',0,assertion('pass'),{checkSource(){throw Error('changed');}}],
  ['FREE_ALLOWANCE_EXHAUSTED',1,failing('free_exhausted')],
  ['DECISION_LIMIT',3,evidence=>reply(evidence,{kind:'wait',ms:1})],
];
// feature: errorCodes/RUNTIME_AI_INVALID_STEP errorCodes/RUNTIME_AI_SOURCE_CHANGED errorCodes/RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED errorCodes/RUNTIME_AI_DECISION_LIMIT
for(const [code,asked,answer,options,ai] of looks)
  test('a browser step ends as RUNTIME_AI_'+code,async()=>{
    const result=await look(answer,options,ai);
    assert.deepEqual([result.message,result.asked],['RUNTIME_AI_'+code,asked]);
    // An invalid step stops before there is anything to record.
    assert.deepEqual(result.receipts.map(row=>row.reasonCode),code==='INVALID_STEP'?[]:['RUNTIME_AI_'+code]);
  });

// feature: errorCodes/RUNTIME_AI_SAMPLED_OUT
test('RUNTIME_AI_SAMPLED_OUT marks a check that no model saw as skipped, not passed',async()=>{
  const gate=runtimeGate({sampling:{strategy:'cohort',users:1}});
  const second=await look(assertion('pass'),{sample:{gate,vu:2,iteration:1}});
  assert.deepEqual([second.asked,second.receipts.length],[0,0]);
  assert.deepEqual(second.skipped.map(row=>[row.outcome,row.reasonCode]),[['skipped','RUNTIME_AI_SAMPLED_OUT']]);
  const first=await look(assertion('pass'),{sample:{gate,vu:1,iteration:1}});
  assert.deepEqual([first.asked,first.receipts[0].reasonCode,first.skipped.length],[1,'assertion_passed',0]);
});

/** Runs a journey against a site that exists only in memory. */
async function journey(t,steps,answer,execution={executor:'http'},secrets){
  const sent=[],site=new MockAgent();
  site.disableNetConnect();
  setGlobalDispatcher(site);
  const respond=(path,status,method='GET')=>site.get(origin).intercept({path,method}).reply(status,()=>{
    sent.push(method+' '+path);
    return '{"status":"open"}';
  },{headers:{'content-type':'application/json'}}).persist();
  respond('/order',200);respond('/branch',200);respond('/broken',500);respond('/broken',500,'POST');respond('/twice',200,'POST');
  site.get(origin).intercept({path:'/drop',method:'POST'}).replyWithError(Object.assign(Error('reset'),{code:'ECONNRESET'})).persist();
  const dir=await mkdtemp(join(tmpdir(),'tier-errors-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml'),receipts=[];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'s',iterations:1,...execution}],scenarios:{s:{steps}}}));
  await compileJourney(file,{signal:t.signal});
  const model=async(_instruction,evidence)=>answer(evidence);
  const message=await runJourney(file,{directory:join(dir,'out'),signal:t.signal,secrets,onRuntimeReceipt:row=>receipts.push(row),
    runtimeProvider:{decide:model,decideApi:model,decideControl:model}}).then(()=>undefined,error=>error.message);
  return {sent,receipts,message};
}
const get={request:origin+'/order'};
const act={ai:{mode:'runtime',action:'act',instruction:'Follow up',allow:{origins:[origin],methods:['POST'],calls:1}}};
const send=path=>evidence=>reply(evidence,{kind:'request',method:'POST',url:origin+path});
const answers=value=>evidence=>reply(evidence,{schemaVersion:3,kind:'decision',value});
const branch=path=>[get,{if:{ai:'Open?'},then:[{request:{url:origin+path,status:200}}]}];
// [code, steps, answer, requests that were sent]
const journeys=[
  ['CONTROL_PASSED',branch('/branch'),answers(true),['GET /order','GET /branch']],
  ['CONTROL_FAILED',branch('/broken'),answers(true),['GET /order','GET /broken']],
  ['ATTEMPTS_EXHAUSTED',[get,{waitFor:{ai:'Open?',maxAttempts:2,timeout:'5s',interval:'1ms',refresh:{url:origin+'/order'}}}],answers(false),
    ['GET /order','GET /order','GET /order']],
  ['REQUEST_FAILED',[get,act],send('/broken'),['GET /order','POST /broken']],
  ['ACTION_UNCERTAIN',[get,act],send('/drop'),['GET /order']],
  ['CALL_BUDGET_EXCEEDED',[{repeat:2,steps:[get,act]}],send('/twice'),['GET /order','POST /twice','GET /order']],
];
// feature: errorCodes/RUNTIME_AI_CONTROL_PASSED errorCodes/RUNTIME_AI_CONTROL_FAILED errorCodes/RUNTIME_AI_ATTEMPTS_EXHAUSTED
// feature: errorCodes/RUNTIME_AI_REQUEST_FAILED errorCodes/RUNTIME_AI_ACTION_UNCERTAIN errorCodes/RUNTIME_AI_CALL_BUDGET_EXCEEDED
for(const [code,steps,answer,requests] of journeys)
  test('a journey records RUNTIME_AI_'+code+' last',async t=>{
    const {sent,receipts}=await journey(t,steps,answer);
    assert.equal(receipts.at(-1)?.reasonCode,'RUNTIME_AI_'+code);
    assert.equal(receipts.at(-1).outcome,code==='CONTROL_PASSED'?'passed':'operational_failure');
    assert.deepEqual(sent,requests);
  });

// feature: errorCodes/RUNTIME_AI_UNISOLATED_EVIDENCE
test('RUNTIME_AI_UNISOLATED_EVIDENCE refuses a browser step before the browser starts',async t=>{
  let asked=0;
  const steps=[{ai:{mode:'runtime',action:'assert',instruction:'Open?'}},{decide:{ai:'Open?'},save:'answer'}];
  const {message}=await journey(t,steps,()=>{asked++;},{},{PASSWORD:'synthetic-secret'});
  assert.equal(message,'RUNTIME_AI_UNISOLATED_EVIDENCE');
  assert.equal(asked,0);
});
