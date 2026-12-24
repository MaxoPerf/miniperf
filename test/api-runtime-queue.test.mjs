// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {stringify} from 'yaml';
import {runNativeApi,startApiRuntimeBridge} from '@maxoperf/miniperf';

const pass=({observationId})=>({kind:'assertion',schemaVersion:2,observationId,outcome:'pass'});
async function fixture(t,overrides){
  const receipts=[];
  const bridge=await startApiRuntimeBridge({allowRuntime:true,signal:new AbortController().signal,
    parallelism:4,maxCalls:4,maxCallsPerUser:1,steps:[{scenario:'default',stepId:'ok',instruction:'Accepted?'}],
    onReceipt:r=>receipts.push(r),...overrides});
  t.after(()=>bridge.close());
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
  const send=vu=>fetch('http://127.0.0.1:'+port+'/evaluate',{method:'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({scenario:'default',stepId:'ok',vu,iteration:0,status:200,body:'yes'})})
    .then(r=>r.status,()=>'closed');
  return {receipts,send,bridge};
}
async function until(check){while(!check())await delay(5);}

// feature: errorCodes/RUNTIME_AI_OVERLOADED
test('a concurrency cap queues decisions and rejects overflow without calling the model',async t=>{
  const held=[];
  const {send,receipts}=await fixture(t,{concurrency:1,queueLimit:1,
    provider:{decideApi:(_,evidence)=>new Promise(resolve=>held.push(()=>resolve(pass(evidence))))}});
  const first=send(1);await until(()=>held.length===1);
  const second=send(2);await delay(50);
  assert.equal(await send(3),503);
  assert.equal(held.length,1);
  held[0]();await until(()=>held.length===2);held[1]();
  assert.deepEqual([await first,await second],[200,200]);
  assert.deepEqual(receipts.map(r=>[r.vu,r.outcome,r.reasonCode,r.decisions]),[
    [3,'operational_failure','RUNTIME_AI_OVERLOADED',0],
    [1,'passed','assertion_passed',1],[2,'passed','assertion_passed',1]]);
  assert.ok(receipts[2].queueMs>=40&&receipts[1].queueMs<40,JSON.stringify(receipts));
  // Queue wait, inference and end-to-end duration are separate fields. The model calls are the cost unit.
  for(const r of receipts)assert.ok(r.totalMs>=r.queueMs+r.aiMs-2&&r.decisions<=1,JSON.stringify(r));
});

// feature: errorCodes/RUNTIME_AI_QUEUE_TIMEOUT
test('queue wait spends the decision deadline and never passes late work',async t=>{
  let calls=0;
  const {send,receipts}=await fixture(t,{concurrency:1,timeoutMs:300,
    provider:{async decideApi(_,evidence){
      if(++calls===1){await delay(200);return pass(evidence);}
      // Hold the loop past every deadline, so no jitter can hand the third request a slot in time.
      for(const end=performance.now()+400;performance.now()<end;);
      return new Promise(()=>{});
    }}});
  const results=await Promise.all([send(1),send(2),send(3)]);
  assert.deepEqual(results.sort(),[200,504,504]);
  assert.equal(receipts.filter(r=>r.outcome==='passed').length,1);
  assert.ok(receipts.some(r=>r.reasonCode==='RUNTIME_AI_QUEUE_TIMEOUT'&&r.decisions===0),JSON.stringify(receipts));
  assert.equal(calls,2);
});

test('closing the bridge releases queued work without starting it',async t=>{
  let calls=0;
  const {send,bridge}=await fixture(t,{concurrency:1,provider:{decideApi:()=>{calls++;return new Promise(()=>{});}}});
  const pending=[send(1),send(2)];
  await until(()=>calls===1);await delay(50);
  await bridge.close();
  assert.equal((await Promise.all(pending)).includes(200),false);
  assert.equal(calls,1);
});

test('queue settings are validated',async t=>{
  for(const bad of [{concurrency:0},{concurrency:1.5},{concurrency:5},{queueLimit:1},{concurrency:1,queueLimit:-1}])
    await assert.rejects(fixture(t,{...bad,provider:{decideApi:pass}}),/budget/,JSON.stringify(bad));
});

for(const [engine,binary] of Object.entries({k6:'K6_PATH',jmeter:'JMETER_PATH',gatling:'GATLING_PROJECT',locust:'LOCUST_PATH'})){
  test(engine+' honors the runtime concurrency cap under concurrent users',
    {skip:!process.env['MINIPERF_'+binary],timeout:120000},async t=>{
    const server=createServer((req,res)=>res.end('scheduled'));
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const yaml=stringify({version:1,execution:[{executor:'http',scenario:'books',concurrency:3,iterations:2}],
      scenarios:{books:{steps:[{request:{url:'http://127.0.0.1:'+server.address().port+'/',status:200}},
        {id:'checked',ai:{mode:'runtime',action:'assert',instruction:'Scheduled?'}}]}}});
    let active=0,peak=0;const receipts=[];
    const result=await runNativeApi(yaml,engine,{allowGenerated:true,signal:t.signal,timeoutMs:80000,
      runtime:{allowRuntime:true,maxCalls:6,concurrency:1,onReceipt:r=>receipts.push(r),provider:{
        async decideApi(_,evidence){peak=Math.max(peak,++active);await delay(150);active--;return pass(evidence);}}}});
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.deepEqual(result.runtime,{passed:6,failed:0,errors:0});
    assert.equal(peak,1);
    assert.ok(receipts.some(r=>r.queueMs>=100),JSON.stringify(receipts.map(r=>r.queueMs)));
  });
}

const post=(port,token,body,headers={})=>fetch('http://127.0.0.1:'+port+'/evaluate',{method:'POST',
  headers:{authorization:'Bearer '+token,'content-type':'application/json',...headers},body:JSON.stringify(body)})
  .then(async r=>[r.status,await r.json().catch(()=>({}))]);
const probe=(vu,body='yes',iteration=0)=>({scenario:'default',stepId:'ok',vu,iteration,status:200,body});

// feature: errorCodes/RUNTIME_AI_SAMPLED_OUT
test('sampling skips deterministically, only for a client that can be skipped, and never passes',async t=>{
  let calls=0;
  const receipts=[];
  const make=()=>startApiRuntimeBridge({allowRuntime:true,signal:new AbortController().signal,sampleRate:0.5,
    parallelism:4,maxCalls:64,maxCallsPerUser:1,steps:[{scenario:'default',stepId:'ok',instruction:'Accepted?'}],
    provider:{decideApi:(_,e)=>{calls++;return pass(e);}},onReceipt:r=>receipts.push(r)});
  const run=async()=>{
    const bridge=await make();
    const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
    const out=[];
    for(let vu=1;vu<=40;vu++)out.push((await post(port,token,probe(vu),{'x-miniperf-skippable':'1'}))[1].outcome);
    await bridge.close();
    return out;
  };
  const first=await run(),second=await run();
  assert.deepEqual(first,second);
  const skipped=first.filter(o=>o==='skipped').length;
  assert.ok(skipped>5&&skipped<35,String(skipped));
  assert.equal(calls,2*(40-skipped));
  assert.ok(receipts.filter(r=>r.outcome==='skipped').every(r=>r.reasonCode==='RUNTIME_AI_SAMPLED_OUT'&&r.decisions===0));
  assert.ok(first.every(o=>o==='skipped'||o==='pass'));
  // A client that did not declare it can handle a skip is always evaluated.
  const bridge=await make();
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
  const outcomes=[];
  for(let vu=1;vu<=40;vu++)outcomes.push((await post(port,token,probe(vu)))[1].outcome);
  await bridge.close();
  assert.ok(outcomes.every(o=>o==='pass'));
});

test('sampleRate and dedupe are validated',async()=>{
  for(const sampleRate of [0,1.5,Number.NaN,'1'])
    await assert.rejects(startApiRuntimeBridge({allowRuntime:true,signal:new AbortController().signal,sampleRate,
      parallelism:1,maxCalls:1,maxCallsPerUser:1,steps:[{scenario:'default',stepId:'ok',instruction:'x'}],
      provider:{decideApi:pass}}),/Invalid runtime grant or budget/);
});

test('deduplication reuses only a settled verdict for identical evidence and spends no call',async t=>{
  let calls=0;
  const receipts=[];
  const bridge=await startApiRuntimeBridge({allowRuntime:true,signal:new AbortController().signal,dedupe:true,
    parallelism:4,maxCalls:10,maxCallsPerUser:1,steps:[{scenario:'default',stepId:'ok',instruction:'Accepted?'}],
    provider:{decideApi:(_,e)=>{calls++;return e.response.body==='no'?{kind:'assertion',schemaVersion:2,observationId:e.observationId,outcome:'fail'}:pass(e);}},
    onReceipt:r=>receipts.push(r)});
  t.after(()=>bridge.close());
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
  const answers=[];
  for(const [vu,body] of [[1,'yes'],[2,'yes'],[3,'no'],[4,'no'],[5,'yes']])answers.push((await post(port,token,probe(vu,body)))[1].outcome);
  assert.deepEqual(answers,['pass','pass','fail','fail','pass']);
  assert.equal(calls,2);
  assert.deepEqual(receipts.map(r=>[r.vu,r.outcome,r.decisions,r.deduplicated===true]),[
    [1,'passed',1,false],[2,'passed',0,true],[3,'assertion_failed',1,false],[4,'assertion_failed',0,true],[5,'passed',0,true]]);
  // A reused identity is still refused a second time.
  assert.equal((await post(port,token,probe(2,'yes')))[0],409);
});
