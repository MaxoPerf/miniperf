// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {locustApiExport} from '../dist/executors/load/locust-api-export.js';
import {startApiRuntimeBridge} from '../dist/journey/api-runtime-bridge.js';

const binary=process.env.MINIPERF_LOCUST_PATH;
const native={skip:!binary && 'Requires native Locust',timeout:45000};
const grants=[
  {id:'check.title',instruction:'Check the Forest title'},
  {id:'check.edition',instruction:'Confirm the first edition'},
];
const scenario='Book "lookup" 🦉';
const step=(id,url,status=200,assertions=[])=>({id,method:'GET',url,status,assertions});
const plan=(steps,users=1,iterations=1)=>({scenario,users,iterations,steps});

test('export separates project literals and instructions from executable Python',()=>{
  const text='print("keep me in data")';
  const p={...plan([step('read','https://example.test/books/%27')]),scenario:text};
  const files=locustApiExport(p,5000);
  assert.deepEqual(locustApiExport(p,5000),files);
  assert.deepEqual(Object.keys(files).sort(),['locustfile.py','requests.json']);
  assert.ok(!files['locustfile.py'].includes(text));
  assert.equal(JSON.parse(files['requests.json']).scenario,text);
  assert.doesNotMatch(files['locustfile.py'],/MINIPERF_RUNTIME|import evaluate/);
  const live=plan([step('read','https://example.test/books',200,grants)]);
  const exported=locustApiExport(live,5000);
  assert.deepEqual(exported,locustApiExport(live,5000));
  assert.ok(exported['miniperf_runtime.py']);
  assert.doesNotMatch(JSON.stringify(exported),/Check the Forest|Confirm the first/);
  assert.throws(()=>locustApiExport(live,0),/timeout/i);
  for(const users of [0,-1,1.5,NaN])assert.throws(()=>locustApiExport({...p,users},5000),/budget/i);
});

async function fixture(t) {
  const cwd=await mkdtemp(join(tmpdir(),'locust-export-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const calls=[];
  const server=createServer((req,res)=>{
    calls.push([req.method,req.url]);
    if(req.url==='/redirect')return res.writeHead(302,{Location:'/never'}).end();
    if(req.url==='/missing')return res.writeHead(404).end();
    res.writeHead(200,{'Content-Type':'application/json'}).end('{"title":"Forest","edition":1}');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const run=async(p,env={},options=[])=>{
    calls.length=0;
    for(const [name,source] of Object.entries(locustApiExport(p,5000)))
      await writeFile(join(cwd,name),source);
    return promisify(execFile)(binary,['-f','locustfile.py','--headless','--only-summary','--json',...options],{
      cwd,env:{PATH:process.env.PATH,HOME:cwd,PYTHONDONTWRITEBYTECODE:'1',...env},
      signal:t.signal,timeout:15000,
    }).then(result=>({...result,code:0}),err=>err);
  };
  return {base,run,calls};
}

test('standalone Locust respects fixed counts, exact status, labels and redirect policy without a bridge',native,async t=>{
  const {base,run,calls}=await fixture(t);
  const p=plan([step('lookup',base+'/redirect',302),step('missing',base+'/missing',404)],3,2);
  const result=await run(p);
  assert.equal(result.code,0,result.stderr);
  assert.equal(calls.length,12);
  for(const path of ['/redirect','/missing'])assert.equal(calls.filter(([,url])=>url===path).length,6);
  const stats=JSON.parse(result.stdout);
  assert.deepEqual(stats.map(s=>[s.name,s.num_requests,s.num_failures]).sort(),[['lookup',6,0],['missing',6,0]]);
  const invalid=await run(p,{},['--users','4']);
  assert.equal(invalid.code,1,invalid.stderr);
  assert.match(invalid.stderr,/exported Locust budget/);
  assert.deepEqual(calls,[]);
});

test('unexpected status fails a request and skips the rest of each failed iteration',native,async t=>{
  const {base,run,calls}=await fixture(t);
  const result=await run(plan([step('expected',base+'/redirect'),step('skip',base+'/never')],2,2));
  assert.equal(result.code,1,result.stderr);
  assert.deepEqual(calls,Array(4).fill(['GET','/redirect']));
  const [stats]=JSON.parse(result.stdout);
  assert.equal(stats.num_requests,4);
  assert.equal(stats.num_failures,4);
});

test('real bridge receives each user, iteration and check once and never appears in request metrics',native,async t=>{
  const {base,run,calls}=await fixture(t);
  const receipts=[],evaluations=[];
  const bridge=await startApiRuntimeBridge({
    steps:grants.map(({id,instruction})=>({scenario,stepId:id,instruction})),
    maxCalls:8,maxCallsPerUser:4,parallelism:4,allowRuntime:true,signal:t.signal,
    onReceipt:r=>receipts.push([r.scenario,r.vu,r.iteration,r.stepId,r.outcome]),
    provider:{async decideApi(instruction,observation){
      evaluations.push([instruction,observation.response]);
      return {schemaVersion:2,kind:'assertion',observationId:observation.observationId,
        outcome:instruction===grants[1].instruction?'fail':'pass'};
    }},
  });
  t.after(()=>bridge.close());
  const p=plan([{...step('find',base+'/check',200,grants),method:'POST'},step('skip',base+'/never')],2,2);
  const denied=await run(p);
  assert.equal(denied.code,1,denied.stderr);
  assert.match(denied.stderr,/runtime bridge settings/);
  assert.deepEqual(calls,[]);
  const result=await run(p,bridge.environment);
  assert.equal(result.code,1,result.stderr);
  assert.deepEqual(calls,Array(4).fill(['POST','/check']));
  assert.deepEqual(JSON.parse(result.stdout).map(s=>[s.name,s.num_requests,s.num_failures]),[['find',4,4]]);
  const expected=[];
  for(const vu of [1,2])for(const i of [0,1])for(const [n,g] of grants.entries())
    expected.push([scenario,vu,i,g.id,n?'assertion_failed':'passed']);
  assert.deepEqual(receipts.sort(),expected.sort());
  assert.equal(evaluations.length,8);
  assert.ok(evaluations.every(([,response])=>response.status===200 && JSON.parse(response.body).title==='Forest'));
  assert.ok(!(result.stdout+result.stderr).includes(bridge.environment.MINIPERF_RUNTIME_TOKEN));
});

test('successful runtime check continues, exhausted grant aborts without another step',native,async t=>{
  const {base,run,calls}=await fixture(t);
  const receipts=[];
  const bridge=await startApiRuntimeBridge({
    steps:[{scenario,stepId:grants[0].id,instruction:grants[0].instruction}],
    maxCalls:1,maxCallsPerUser:1,parallelism:1,allowRuntime:true,signal:t.signal,
    onReceipt:r=>receipts.push(r.outcome),
    provider:{async decideApi(instruction,observation){
      return {schemaVersion:2,kind:'assertion',observationId:observation.observationId,outcome:'pass'};
    }},
  });
  t.after(()=>bridge.close());
  const steps=[step('find',base+'/check',200,[grants[0]]),step('next',base+'/next')];
  const result=await run(plan(steps),bridge.environment);
  assert.equal(result.code,0,result.stderr);
  assert.deepEqual(calls,[['GET','/check'],['GET','/next']]);
  assert.deepEqual(receipts,['passed']);
  // A second launch cannot replay an already consumed identity.
  const second=await run(plan(steps,1,3),bridge.environment);
  assert.equal(second.code,1,second.stderr);
  assert.deepEqual(calls,[['GET','/check']]);
  assert.deepEqual(receipts,['passed']);
});
