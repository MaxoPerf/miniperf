import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {compileJourney,runJourney} from '@maxoperf/miniperf';
import {inspectFrozenPlan} from '../dist/journey/api.js';

const instruction='Check the delivery status';
const check=(extra={})=>({label:'check',ai:{mode:'runtime',action:'assert',instruction,...extra}});
const verdict=({observationId},outcome='pass')=>({schemaVersion:2,kind:'assertion',observationId,outcome});
const noDisclosure=/private-(?:value|header|provider|earlier)|Check the delivery status|scheduled|delivered|127\.0\.0\.1/;

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'http-journey-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml'),directory=join(root,'results');
  const hits=[],calls=[],receipts=[],samples=[];
  const server=createServer((req,res)=>{
    hits.push(req.url);
    res.setHeader('x-internal','private-header');
    if(req.url==='/html')return res.writeHead(200,{'content-type':'text/html'}).end('<p>private-value</p>');
    if(req.url==='/failed')return res.writeHead(503).end('private-value');
    if(req.url==='/echo')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({state:'scheduled',ref:'private-earlier'}));
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
      state:req.url==='/first'?'scheduled':'delivered',echo:'private-value',token:'private-value'
    }));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const request=(path='/first')=>({request:{url:'http://127.0.0.1:'+server.address().port+path}});
  await writeFile(join(root,'store.mjs'),'throw Error("must not import tools")');
  const write=(steps,iterations=1)=>writeFile(file,stringify({
    ...(steps.some(s=>s.ai?.tools)&&{tools:{store:{module:'store.mjs',functions:{lookup:{ai:true}}}}}),
    version:1,execution:[{executor:'http',scenario:'shop',iterations}],scenarios:{shop:{steps}}
  }));
  function run(choose=verdict,extra={}){
    return runJourney(file,{directory,signal:t.signal,
      runtimeProvider:{supportsVision:false,async decideApi(prompt,evidence,signal){
        calls.push({prompt,evidence,signal});
        return choose(evidence);
      }},
      onRuntimeReceipt:r=>receipts.push(r),sample:s=>samples.push(s),...extra});
  }
  return {file,directory,hits,calls,receipts,samples,request,write,run};
}

test('frozen HTTP assertions bind to API identities and reuse only the latest masked response without a browser',async t=>{
  const {file,directory,hits,calls,receipts,samples,request,write,run}=await fixture(t);
  await write([request(),check(),check(),request('/second'),check()],2);
  await compileJourney(file,{signal:t.signal});
  const nodes=[];
  const plan=await inspectFrozenPlan(file,t.signal,nodes);
  assert.deepEqual(hits,[]);
  const [execution]=plan.executions;
  assert.equal(execution.executor,'http');
  assert.equal(execution.browser,false);
  assert.equal(execution.runtime,true);
  assert.deepEqual(execution.decisions,{decisionsPerStep:1,perIteration:3,initialDecisions:6,peakDemand:6});
  const steps=[1,2,4].map(index=>{
    const path='steps['+index+']';
    const hash=createHash('sha256').update(JSON.stringify(['miniperf-runtime-v1','shop',path,'assert'])).digest('hex');
    return {path,mode:'assert',stepId:'mp-api-'+hash};
  });
  assert.deepEqual(execution.runtimeSteps,steps);
  assert.deepEqual(nodes,steps.map(({stepId:id})=>({id,mode:'assert',instruction,refs:[]})));
  assert.doesNotMatch(JSON.stringify(plan),noDisclosure);
  const result=await run(verdict,{frozen:true});
  assert.equal(result.completed,2);
  assert.equal(result.failed,0);
  assert.deepEqual(hits,['/first','/second','/first','/second']);
  assert.equal(samples.filter(s=>s.sampleKind==='request').length,4);
  assert.equal(samples.filter(s=>s.sampleKind==='step'&&s.stepLabel==='check').length,6);
  assert.equal(new Set(calls.map(c=>c.evidence.observationId)).size,6);
  for(const [index,{prompt,evidence,signal}] of calls.entries()){
    assert.equal(prompt,instruction);
    assert.ok(signal instanceof AbortSignal);
    const state=index%3===2?'delivered':'scheduled';
    assert.deepEqual(evidence,{schemaVersion:2,mode:'assert',redacted:true,observationId:evidence.observationId,
      response:{status:200,body:JSON.stringify({echo:'[REDACTED]',state})}});
  }
  const log=(await readdir(directory)).find(f=>f.endsWith('.ai.ldjson'));
  const saved=(await readFile(join(directory,log),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  for(const rows of [receipts,saved]){
    assert.deepEqual(rows.map(r=>r.stepId),[...steps,...steps].map(s=>s.stepId));
    assert.deepEqual(rows.map(r=>r.iteration),[1,1,1,2,2,2]);
    assert.equal(new Set(rows.map(r=>r.invocationId)).size,6);
    assert.ok(rows.every(r=>r.browser==='http'&&r.outcome==='passed'&&r.decisions===1));
    assert.doesNotMatch(JSON.stringify(rows),noDisclosure);
  }
});

test('HTTP runtime requires adjacent response evidence and rejects browser actions before dispatch',async t=>{
  const {write,request,run,hits,calls}=await fixture(t);
  for(const [steps,diagnostic] of [
    [[check()],/preceding request/i],
    [[request(),{resetVariables:['cart']},check()],/preceding request/i],
    [[request(),{if:true,then:[check()]}],/preceding request/i],
    [[request(),check({action:'act'})],/only assertions/i],
    [[request(),check({tools:['store.lookup']})],/does not support tools/i]
  ]){
    await write(steps);
    await assert.rejects(run(verdict,{trustTools:true}),diagnostic);
    assert.deepEqual(hits,[]);
    assert.deepEqual(calls,[]);
  }
});

test('a later HTTP assertion rejects an earlier response decision and records the failed check',async t=>{
  const {write,request,run,calls,receipts}=await fixture(t);
  await write([request(),check(),request('/second'),check()]);
  await assert.rejects(run(()=>verdict(calls[0].evidence)),/RUNTIME_AI_TARGET_CHANGED/);
  assert.equal(calls.length,2);
  assert.notEqual(calls[0].evidence.observationId,calls[1].evidence.observationId);
  assert.deepEqual(receipts.map(r=>r.outcome),['passed','operational_failure']);
  assert.equal(receipts[1].reasonCode,'RUNTIME_AI_TARGET_CHANGED');
});

for(const [reason,choose,path,decisions] of [
  ['RUNTIME_AI_ASSERTION_FALSE',e=>verdict(e,'fail'),'/first',1],
  ['RUNTIME_AI_PROVIDER_UNAVAILABLE',()=>{throw Error('private-provider');},'/first',1],
  ['RUNTIME_AI_EVIDENCE_UNAVAILABLE',verdict,'/html',0]
]){
  test('HTTP journey records '+reason+' without logging the response or raw provider error',async t=>{
    const {write,request,run,calls,receipts,samples,hits}=await fixture(t);
    await write([request(path),check(),request('/second')]);
    await assert.rejects(run(choose),error=>{
      assert.doesNotMatch(error.message,noDisclosure);
      return error.message.includes(reason);
    });
    assert.deepEqual(hits,[path]);
    assert.equal(calls.length,decisions);
    assert.equal(receipts.length,1);
    assert.equal(receipts[0].reasonCode,reason);
    assert.equal(receipts[0].decisions,decisions);
    const assertion=reason==='RUNTIME_AI_ASSERTION_FALSE';
    assert.equal(receipts[0].outcome,assertion?'assertion_failed':'operational_failure');
    assert.equal(samples.find(s=>s.stepLabel==='check').outcome,assertion?'failed_assertion':'failed_error_code');
    assert.doesNotMatch(JSON.stringify({receipts,samples}),noDisclosure);
  });
}

test('an unsuccessful second request stops before any assertion can reuse the previous response',async t=>{
  const {write,request,run,calls,receipts,hits}=await fixture(t);
  await write([request(),check(),request('/failed'),check()]);
  await assert.rejects(run(),/503/);
  assert.deepEqual(hits,['/first','/failed']);
  assert.equal(calls.length,1);
  assert.equal(receipts.length,1);
});

test('later responses cannot disclose credentials used earlier by the same HTTP user',async t=>{
  const {request,write,run,calls}=await fixture(t);
  const first=request();
  first.request.headers={Authorization:'Bearer private-earlier'};
  await write([first,request('/echo'),check()]);
  await run();
  assert.equal(calls.length,1);
  assert.equal(calls[0].evidence.redacted,true);
  assert.deepEqual(JSON.parse(calls[0].evidence.response.body),{state:'scheduled',ref:'[REDACTED]'});
});

test('a visual evaluator alone cannot authorize an HTTP decision',async t=>{
  const {request,write,run,hits}=await fixture(t);
  await write([request(),check()]);
  await assert.rejects(run(verdict,{runtimeProvider:{decide:assert.fail}}),/decideApi/);
  assert.deepEqual(hits,[]);
});

test('managed HTTP assertions cannot hide a browser launch in the same execution',async t=>{
  const {file,request,write,hits}=await fixture(t);
  await write([{go:request().request.url},request(),check()]);
  await compileJourney(file,{signal:t.signal});
  await assert.rejects(inspectFrozenPlan(file,t.signal),/without browser actions/i);
  assert.deepEqual(hits,[]);
});
