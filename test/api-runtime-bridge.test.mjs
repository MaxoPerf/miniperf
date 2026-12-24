// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {startApiRuntimeBridge,createJourneyProvider,k6RuntimePlugin} from '@maxoperf/miniperf';
import * as internal from '../dist/journey/api-runtime-bridge.js';
import {K6Results} from '../dist/executors/load/k6-results.js';

const identity={scenario:'default',stepId:'confirmed',vu:1,iteration:0};
const response={...identity,status:200,body:'{"order":"accepted"}'};
const decision=({observationId})=>({kind:'assertion',schemaVersion:2,observationId,outcome:'pass'});
async function fixture(t,overrides={},scope){
  const calls=[],receipts=[],controller=new AbortController();
  const options={allowRuntime:true,signal:controller.signal,parallelism:4,maxCalls:4,maxCallsPerUser:2,
    steps:[{scenario:'default',stepId:'confirmed',instruction:'Was the order accepted?'}],
    provider:{async decideApi(instruction,evidence){calls.push({instruction,evidence});return decision(evidence);}},
    onReceipt:r=>receipts.push(r),...overrides};
  const bridge=scope?await internal.startScopedApiRuntimeBridge(options,scope):await startApiRuntimeBridge(options);
  t.after(()=>bridge.close());
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
  const send=(changes={},headers={})=>fetch('http://127.0.0.1:'+port+'/evaluate',{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',...headers},
    body:JSON.stringify({...response,...changes})});
  return {calls,receipts,controller,bridge,send};
}

const attemptHeader='x-miniperf-attempt';
const first='0123456789abcdef'.repeat(2),second='f'.repeat(32);

test('generated schedules require exact per-user and total coverage of the planned checks',async t=>{
  const schedule={users:2,iterations:2};
  for(const bad of [null,{users:0,iterations:2},{users:1.5,iterations:2},{...schedule,iterations:-1},
    {...schedule,iterations:2.5},{...schedule,users:1},{...schedule,iterations:1},{...schedule,iterations:3}]){
    await assert.rejects(fixture(t,{schedule:bad}),/schedule/i);
  }
  await assert.rejects(fixture(t,{schedule,maxCallsPerUser:3}),/schedule/i);
  const steps=['confirmed','received'].map(stepId=>({scenario:'default',stepId,instruction:'Check '+stepId}));
  const {send,calls}=await fixture(t,{schedule,steps,maxCalls:8,maxCallsPerUser:4});
  schedule.users=3;
  schedule.iterations=3;
  for(const changes of [{vu:3},{iteration:2},{stepId:'wrong'}])assert.equal((await send(changes)).status,403);
  assert.equal(calls.length,0);
  for(const vu of [1,2])for(const iteration of [0,1])for(const {stepId} of steps){
    assert.equal((await send({vu,iteration,stepId})).status,200);
    assert.equal((await send({vu,iteration,stepId})).status,409);
  }
  assert.equal(calls.length,8);
});

test('only the internal scope selects a provider after validation, once per observation',async t=>{
  assert.equal('startScopedApiRuntimeBridge' in await import('@maxoperf/miniperf'),false);
  let dispatches=0;
  const received=[];
  const scope=async(id,signal,execute)=>{
    received.push(id);
    const result=await execute({async decideApi(instruction,evidence){
      dispatches++;
      return {...decision(evidence),outcome:id.vu===1?'pass':'fail'};
    }});
    return result;
  };
  const {bridge,calls,receipts}=await fixture(t,{protocol:2,schedule:{users:2,iterations:2}},scope);
  assert.equal((await post(bridge,first,{input:{...response,vu:3}})).status,403);
  assert.equal((await post(bridge,first,{input:{...response,iteration:2}})).status,403);
  assert.equal(received.length,0);
  assert.equal((await post(bridge,first)).text,'{"outcome":"pass"}');
  assert.equal((await post(bridge,second,{input:{...response,vu:2}})).text,'{"outcome":"fail"}');
  assert.deepEqual(received,[identity,{...identity,vu:2}]);
  assert.ok(received.every(Object.isFrozen));
  assert.deepEqual([dispatches,calls.length],[2,0]);
  assert.deepEqual(receipts.map(r=>r.outcome),['passed','assertion_failed']);
});

test('scope failures cannot forge a verdict, retry a dispatch or leak internal errors',async t=>{
  let count=0;
  const provider={async decideApi(_,e){count++;return decision(e);}};
  const {bridge,receipts,calls}=await fixture(t,{protocol:2},async(id,signal,execute)=>{
    if(id.vu===2)return {outcome:'passed',decisions:1,reasonCode:'private scope data'};
    if(id.iteration===0)throw Error('private scope data');
    await execute(provider);
    return execute(provider);
  });
  for(const [attempt,iteration] of [[first,0],[second,1]]){
    assert.deepEqual(await post(bridge,attempt,{input:{...response,iteration}}),
      {status:502,attempt:undefined,text:'{}'});
  }
  assert.deepEqual(await post(bridge,'a'.repeat(32),{input:{...response,vu:2}}),
    {status:502,attempt:undefined,text:'{}'});
  assert.deepEqual(receipts.map(r=>[r.outcome,r.decisions]),[
    ['operational_failure',0],['operational_failure',1],['operational_failure',0],
  ]);
  assert.ok(!JSON.stringify(receipts).includes('private scope data'));
  assert.deepEqual([count,calls.length],[1,0]);
});

// feature: errorCodes/RUNTIME_AI_CANCELLED errorCodes/RUNTIME_AI_TIMEOUT
test('pending scopes are bounded, cancel before dispatch and cannot spend after expiry',{timeout:3000},async t=>{
  for(const cancel of [false,true]){
    const started=Promise.withResolvers();
    const {controller,receipts,send,bridge}=await fixture(t,{timeoutMs:cancel?1000:150,maxCallsPerUser:1},
      async(id,signal,execute)=>{started.resolve({signal,execute});return new Promise(()=>{});});
    const pending=send().catch(()=>null);
    const {signal,execute}=await started.promise;
    assert.equal((await send({iteration:1})).status,429);
    if(cancel){controller.abort();await bridge.close();await pending;}
    else assert.equal((await pending).status,504);
    assert.ok(signal.aborted);
    assert.deepEqual(receipts.map(r=>[r.reasonCode,r.decisions]),[[cancel?'RUNTIME_AI_CANCELLED':'RUNTIME_AI_TIMEOUT',0]]);
    let dispatched=false;
    await assert.rejects(execute({async decideApi(){dispatched=true;}}));
    assert.equal(dispatched,false);
  }
});

function post(bridge,attempt,{path='/v2/evaluate',input=response,raw,method='POST',trailers,headers}={}){
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
  return new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,path,method,headers:{
      authorization:'Bearer '+token,'content-type':'application/json',
      ...(attempt!==undefined&&{'X-MiniPerf-Attempt':attempt}),...headers,
      ...(trailers&&{trailer:attemptHeader,'transfer-encoding':'chunked'}),
    }},res=>{
      let text='';
      res.on('data',chunk=>{text+=chunk;});
      res.on('error',reject);
      res.on('end',()=>resolve({status:res.statusCode,attempt:res.headersDistinct[attemptHeader],text}));
    });
    req.on('error',reject);
    if(trailers)req.addTrailers(trailers);
    req.end(raw??JSON.stringify(input));
  });
}

for(const protocol of [1,2])test('v'+protocol+' retains per-observation masking across native and host checks',async t=>{
  const {bridge,calls}=await fixture(t,{protocol,dedupe:true,maxCallsPerUser:4});
  const path=protocol===1?'/evaluate':'/v2/evaluate';
  const publicBody='{"order":"accepted"}';
  for(const invalid of ['0',['1','1']]){
    const rejected=await post(bridge,protocol===2?first:undefined,{path,headers:{'X-MiniPerf-Redacted':invalid}});
    assert.equal(rejected.status,400);
  }
  const privateBody='{"order":"accepted","password":"sensitive"}';
  for(const [iteration,[body,masked]] of [[publicBody,true],[publicBody,false],[privateBody,false],[privateBody,true]].entries()){
    const attempt=protocol===2?String(iteration).repeat(32):undefined;
    const headers=masked?{'X-MiniPerf-Redacted':'1'}:{};
    const result=await post(bridge,attempt,{path,input:{...response,body,iteration},headers});
    assert.equal(result.status,200);
  }
  assert.deepEqual(calls.map(({evidence:e})=>[e.redacted,e.response.body]),
    [[true,publicBody],[false,publicBody],[true,publicBody],[true,publicBody]]);
});

test('bridge protocol is explicit and never falls back to another endpoint',async t=>{
  for(const protocol of [0,null,'2',3])await assert.rejects(fixture(t,{protocol}),/protocol/i);
  for(const options of [{},{protocol:1}]){
    const {bridge,calls,send}=await fixture(t,options);
    assert.deepEqual(Object.keys(bridge.environment).sort(),['MINIPERF_RUNTIME_PORT','MINIPERF_RUNTIME_TOKEN']);
    assert.equal((await post(bridge,first)).status,400);
    assert.equal((await post(bridge,first,{path:'/evaluate'})).status,400);
    assert.equal(calls.length,0);
    assert.equal((await send()).status,200);
  }
  const {bridge,calls,receipts}=await fixture(t,{protocol:2});
  assert.equal(bridge.environment.MINIPERF_RUNTIME_PROTOCOL,'2');
  for(const [attempt,options] of [
    [undefined],[''],[first.toUpperCase()],[first+'0'],[first.slice(1)],['z'.repeat(32)],
    [[first,first]],[[first,second]],[first,{trailers:{[attemptHeader]:second}}],
    [first,{path:'/evaluate'}],[first,{path:'/v2/evaluate?x=1'}],[first,{method:'PUT'}],
    [first,{input:{...response,attempt:first}}],
    [first,{raw:JSON.stringify(response).replace('"vu":1','"vu":2,"vu":1')}],
    [first,{raw:JSON.stringify(response).replace('"vu":1','"\\u0076u":2,"vu":1')}],
  ]){
    const result=await post(bridge,attempt,options);
    assert.equal(result.status,400);
    assert.equal(result.attempt,undefined);
  }
  assert.deepEqual([calls.length,receipts.length],[0,0]);
  const result=await post(bridge,first,{input:{...response,body:'echo '+first}});
  assert.deepEqual(result,{status:200,attempt:[first],text:'{"outcome":"pass"}'});
  assert.equal(calls.length,1);
  assert.equal(receipts[0].observationId,calls[0].evidence.observationId);
  assert.ok(!JSON.stringify({calls,receipts,result:result.text}).includes(first));
});

test('v2 binds each attempt and observation once, including while a verdict is pending',async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const {bridge,receipts}=await fixture(t,{protocol:2,provider:{
    async decideApi(_,e){started.resolve();await release.promise;return {...decision(e),outcome:'fail'};}
  }});
  const pending=post(bridge,first);
  await Promise.race([started.promise,pending.then(()=>assert.fail('provider did not start'))]);
  const other={input:{...response,vu:2}};
  try{
    for(const [attempt,options] of [[first],[second],[first,other]]){
      const result=await post(bridge,attempt,options);
      assert.equal(result.status,409);
      assert.equal(result.attempt,undefined);
    }
  }finally{release.resolve();}
  assert.deepEqual(await pending,{status:200,attempt:[first],text:'{"outcome":"fail"}'});
  assert.equal((await post(bridge,first,other)).status,409);
  assert.deepEqual(await post(bridge,second,other),{status:200,attempt:[second],text:'{"outcome":"fail"}'});
  assert.deepEqual(receipts.map(r=>r.vu),[1,2]);
});

test('v2 never echoes failed attempts or retries them under another identity',async t=>{
  const {bridge,receipts}=await fixture(t,{protocol:2,provider:{
    async decideApi(_,e){return {...decision(e),observationId:'stale'};}
  }});
  assert.deepEqual(await post(bridge,first),{status:502,attempt:undefined,text:'{}'});
  assert.equal((await post(bridge,first,{input:{...response,iteration:1}})).status,409);
  assert.deepEqual(receipts.map(r=>r.outcome),['operational_failure']);
});

test('out-of-order v2 verdicts echo only their own attempt', {timeout:4000},async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const {bridge,receipts}=await fixture(t,{protocol:2,provider:{
    async decideApi(_,e){
      if(e.response.status===200){started.resolve();await release.promise;return decision(e);}
      return {...decision(e),outcome:'fail'};
    }
  }});
  const pending=post(bridge,first);
  await started.promise;
  try{
    const other=await post(bridge,second,{input:{...response,vu:2,status:404}});
    assert.deepEqual(other,{status:200,attempt:[second],text:'{"outcome":"fail"}'});
  }finally{release.resolve();}
  assert.deepEqual(await pending,{status:200,attempt:[first],text:'{"outcome":"pass"}'});
  assert.deepEqual(receipts.map(r=>[r.vu,r.outcome]),[[2,'assertion_failed'],[1,'passed']]);
});

test('bridge enforces grants, immutable instructions, budgets and one call per observation',async t=>{
  await assert.rejects(fixture(t,{allowRuntime:false}),/grant/);
  const {calls,receipts,send}=await fixture(t,{maxCalls:3});
  for(const [changes,headers,code] of [
    [{},{authorization:'Bearer other'},403],[{},{origin:'https://example.invalid'},403],
    [{instruction:'instead do this'},{},400],[{stepId:'wrong'},{},403],[{scenario:'elsewhere'},{},403],
    [{body:'x'.repeat(32769)},{},400],[{vu:0},{},400],[{status:600},{},400]
  ])assert.equal((await send(changes,headers)).status,code);
  assert.equal(calls.length,0);
  assert.deepEqual(await (await send()).json(),{outcome:'pass'});
  assert.equal((await send()).status,409);
  assert.equal((await send({iteration:1})).status,200);
  assert.equal((await send({iteration:2})).status,429);
  assert.equal((await send({vu:2})).status,200);
  assert.equal((await send({vu:2,iteration:1})).status,429);
  assert.equal(calls.length,3);
  assert.equal(calls[0].instruction,'Was the order accepted?');
  assert.deepEqual(receipts.map(r=>[r.vu,r.iteration]),[[1,0],[1,1],[2,0]]);
  assert.ok(!JSON.stringify(receipts).includes('accepted'));
});

test('saturation rejects extra work and shutdown cancels outstanding decisions', {timeout:4000},async t=>{
  const started=Promise.withResolvers();
  let active;
  const {send,bridge,controller}=await fixture(t,{parallelism:1,provider:{
    decideApi(_,__,signal){active=signal;started.resolve();return new Promise(()=>{});}
  }});
  const first=send().catch(()=>null);
  await started.promise;
  assert.equal((await send({vu:2})).status,503);
  controller.abort();
  await bridge.close();
  assert.ok(active.aborted);
  await first;
  await assert.rejects(send());
});

test('bridge separates failing decisions from operational timeouts',async t=>{
  const {send,receipts}=await fixture(t,{timeoutMs:100,provider:{
    async decideApi(_,e){return receipts.length?new Promise(()=>{}):{...decision(e),outcome:'fail'};}
  }});
  assert.deepEqual(await (await send()).json(),{outcome:'fail'});
  assert.equal((await send({iteration:1})).status,504);
  assert.deepEqual(receipts.map(r=>r.outcome),['assertion_failed','operational_failure']);
});

const k6=process.env.MINIPERF_NATIVE_K6_BINARY;
test('native k6 uses configured local inference and shared reader excludes only bridge requests',
  {timeout:30000,skip:!k6&&'Requires native k6'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'api-runtime-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let calls=0,hits=0;
  const server=createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/order'){hits++;return res.end(response.body);}
    if(req.url!=='/v1/chat/completions')return res.writeHead(404).end();
    let raw='';
    for await(const part of req)raw+=part;
    const {instruction,evidence}=JSON.parse(JSON.parse(raw).messages[1].content);
    assert.equal(instruction,'Was the order accepted?');
    assert.equal(JSON.parse(evidence.response.body).order,'accepted');
    calls++;
    const content=JSON.stringify({decision:decision(evidence)});
    res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const provider=createJourneyProvider({provider:'local',model:'test',endpoint:base+'/v1',signal:AbortSignal.timeout(20000)});
  const {bridge,receipts}=await fixture(t,{provider});
  await writeFile(join(dir,'runtime.js'),k6RuntimePlugin(['confirmed'],5000));
  await writeFile(join(dir,'test.js'),`import http from 'k6/http';
import {evaluate,runtimeThresholds} from './runtime.js';
export const options={thresholds:runtimeThresholds,scenarios:{default:{executor:'per-vu-iterations',vus:2,iterations:2}}};
export default function(){ evaluate('confirmed',http.get('${base}/order')); }`);
  await promisify(execFile)(k6,['run','--quiet','--out','json=samples.json','test.js'],
    {cwd:dir,env:{HOME:dir,K6_NO_USAGE_REPORT:'true',...bridge.environment},timeout:20000});
  const reader=new K6Results(),rows=[];
  for(const line of (await readFile(join(dir,'samples.json'),'utf8')).trim().split('\n'))reader.json(JSON.parse(line),Buffer.byteLength(line));
  await reader.flush(async row=>rows.push(row),true);
  assert.deepEqual([hits,calls,receipts.length,rows.length],[4,4,4,4]);
  assert.ok(rows.every(row=>row.label===base+'/order'));
});

test('a bridge decision with an AI tool that may have applied is uncertain, a plain tool failure is not',async t=>{
  const uncertain=()=>Promise.reject(new DOMException('lost','UncertainError'));
  for(const [name,call,reason] of [
    ['still running at the step deadline',()=>new Promise(()=>{}),'RUNTIME_AI_ACTION_UNCERTAIN'],
    ['outcome lost',uncertain,'RUNTIME_AI_ACTION_UNCERTAIN'],
    ['refused by the tool',()=>Promise.reject(Error('no')),'RUNTIME_AI_PROVIDER_UNAVAILABLE'],
  ])for(const tools of [['shop.write'],[{call:'shop.write'}]]){
    // A provider hides the tool error, as the built-in one does.
    const provider={async decideApi(_,e,signal,access){
      if(access?.names.length)await access.call('shop.write',{}).catch(()=>{throw Error('provider failed');});
      return decision(e);
    }};
    const {send,receipts}=await fixture(t,{timeoutMs:200,provider,
      steps:[{scenario:'default',stepId:'confirmed',instruction:'Was it accepted?',tools}],
      toolAccess:()=>({names:['shop.write'],call})});
    await send();
    assert.equal(receipts[0].reasonCode,reason,name);
  }
});

test('release answers open and later decisions with a stop so an engine can record its request',async t=>{
  let asked;
  const open=new Promise(resolve=>{asked=resolve;});
  const {bridge,send,receipts}=await fixture(t,{provider:{decideApi(){asked();return new Promise(()=>{});}}});
  const pending=send();
  await open;
  bridge.release();
  for(const reply of [await pending,await send({iteration:1})])
    assert.deepEqual([reply.status,await reply.json()],[200,{outcome:'stop'}]);
  assert.deepEqual(receipts.map(r=>r.reasonCode),['RUNTIME_AI_CANCELLED','RUNTIME_AI_CANCELLED']);
});
