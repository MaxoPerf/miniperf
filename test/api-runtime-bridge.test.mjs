import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {startApiRuntimeBridge,createJourneyProvider,k6RuntimePlugin} from '@maxoperf/miniperf';
import {K6Results} from '../dist/executors/load/k6-results.js';

const identity={scenario:'default',stepId:'confirmed',vu:1,iteration:0};
const response={...identity,status:200,body:'{"order":"accepted"}'};
const decision=({observationId})=>({kind:'assertion',schemaVersion:2,observationId,outcome:'pass'});
async function fixture(t,overrides={}){
  const calls=[],receipts=[],controller=new AbortController();
  const options={allowRuntime:true,signal:controller.signal,parallelism:4,maxCalls:4,maxCallsPerUser:2,
    steps:[{scenario:'default',stepId:'confirmed',instruction:'Was the order accepted?'}],
    provider:{async decideApi(instruction,evidence){calls.push({instruction,evidence});return decision(evidence);}},
    onReceipt:r=>receipts.push(r),...overrides};
  const bridge=await startApiRuntimeBridge(options);
  t.after(()=>bridge.close());
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
  const send=(changes={},headers={})=>fetch('http://127.0.0.1:'+port+'/evaluate',{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',...headers},
    body:JSON.stringify({...response,...changes})});
  return {calls,receipts,controller,bridge,send};
}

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
