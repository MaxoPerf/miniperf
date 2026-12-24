// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {k6ApiExport} from '../dist/executors/load/k6-api-export.js';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {K6Results} from '../dist/executors/load/k6-results.js';
import {startApiRuntimeBridge} from '../dist/journey/api-runtime-bridge.js';

const k6=process.env.MINIPERF_NATIVE_K6_BINARY;
const native={timeout:30000,skip:!k6 && 'Requires native k6'};
const scenario='Book "lookup" 🦉';
const assertions=[
  {id:'title',instruction:'Does the book title say Forest?'},
  {id:'available',instruction:'Is the book in stock?'},
];
const plan=(steps,users=1,iterations=1)=>({scenario,steps,users,iterations});
const get=(id,url,status=200,checks=[])=>({method:'GET',id,url,status,assertions:checks});

test('k6 export is deterministic and keeps provider instructions and grants out of scripts',()=>{
  const step=get('book','http://127.0.0.1/book');
  const files=k6ApiExport(plan([step]),1000);
  assert.deepEqual(Object.keys(files),['main.js']);
  assert.doesNotMatch(files['main.js'],/runtime|MINIPERF_RUNTIME|evaluate/);
  const input=plan([{...step,assertions}]);
  const live=k6ApiExport(input,1000);
  assert.deepEqual(Object.keys(live).sort(),['main.js','runtime.js']);
  assert.deepEqual(k6ApiExport(input,1000),live);
  for(const {instruction} of assertions)assert.ok(!JSON.stringify(live).includes(instruction));
});

async function fixture(t){
  const calls=[];
  const server=createServer((req,res)=>{
    calls.push([req.method,req.url]);
    if(req.url==='/redirect')return res.writeHead(302,{Location:'/never'}).end();
    if(req.url==='/missing')return res.writeHead(404).end();
    res.writeHead(req.method==='POST'?201:200,{'Content-Type':'application/json'}).end('{"title":"Forest"}');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  async function run(input,env={},options={}){
    const cwd=await mkdtemp(join(tmpdir(),'k6-api-'));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    const files=k6ApiExport(input,3000);
    for(const [name,source] of Object.entries(files))await writeFile(join(cwd,name),source);
    if(options.archive)await promisify(execFile)(k6,['archive','--archive-out','plan.tar','main.js'],{
      cwd,signal:t.signal,env:{PATH:process.env.PATH,HOME:cwd,K6_NO_USAGE_REPORT:'true'},
    });
    const args=['run','--quiet','--no-summary','--address','','--no-usage-report','--out','json=points.json',
      ...(options.flags??[]),...(options.archive?['--include-system-env-vars','plan.tar']:['main.js'])];
    const result=await promisify(execFile)(k6,args,{cwd,signal:t.signal,env:{PATH:process.env.PATH,HOME:cwd,...env}})
      .then(out=>({...out,code:0}),error=>error);
    const raw=await readFile(join(cwd,'points.json'),'utf8');
    if(env.MINIPERF_RUNTIME_TOKEN)assert.ok(!(raw+result.stdout+result.stderr+JSON.stringify(files)).includes(env.MINIPERF_RUNTIME_TOKEN));
    const reader=new K6Results(),rows=[];
    for(const line of raw.trim().split('\n').filter(Boolean))reader.json(JSON.parse(line),line.length);
    await reader.flush(async row=>{rows.push(row);},true);
    return {code:result.code,stderr:result.stderr,rows};
  }
  return {calls,base,run};
}

test('standalone k6 honors explicit expected statuses, methods and iteration count without a bridge',native,async t=>{
  const {calls,base,run}=await fixture(t);
  const {code,stderr,rows}=await run(plan([
    get('unlisted',base+'/missing',404),{...get('create',base+'/book',201),method:'POST'},
  ],2,3));
  assert.equal(code,0,stderr);
  assert.equal(calls.length,12);
  assert.equal(calls.filter(([method,url])=>method==='POST'&&url==='/book').length,6);
  assert.equal(rows.length,12);
  assert.equal(rows.filter(row=>row.label==='unlisted'&&row.responseCode==='404').length,6);
  assert.ok(rows.every(row=>row.outcome==='passed'));
});

test('k6 rejects unexpected redirect status without following it or issuing dependent requests',native,async t=>{
  const {calls,base,run}=await fixture(t);
  const {code,stderr,rows}=await run(plan([get('start',base+'/redirect'),get('later',base+'/later')],1,2));
  assert.equal(code,99,stderr);
  assert.deepEqual(calls,[['GET','/redirect'],['GET','/redirect']]);
  assert.deepEqual(rows.map(row=>[row.label,row.outcome]),Array(2).fill(['start','failed_error_code']));
});

test('native k6 evaluates ordered assertions per visit and omits bridge traffic from MiniPerf samples',native,async t=>{
  const {calls,base,run}=await fixture(t);
  const first=get('book',base+'/book',200,assertions);
  const input=plan([first,get('next',base+'/next')],2,2);
  const denied=await run(input);
  assert.notEqual(denied.code,0);
  assert.deepEqual(calls,[]);
  const receipts=[];
  const bridge=await startApiRuntimeBridge({
    steps:assertions.map(({id,instruction})=>({scenario,stepId:id,instruction})),
    maxCalls:8,maxCallsPerUser:4,parallelism:2,allowRuntime:true,signal:t.signal,
    onReceipt:receipt=>receipts.push(receipt),
    provider:{async decideApi(instruction,observation){
      assert.deepEqual(observation.response,{status:200,body:'{"title":"Forest"}'});
      return {schemaVersion:2,kind:'assertion',observationId:observation.observationId,
        outcome:instruction===assertions[1].instruction?'fail':'pass'};
    }},
  });
  t.after(()=>bridge.close());
  const {code,stderr,rows}=await run(input,bridge.environment);
  assert.equal(code,99,stderr);
  assert.deepEqual(calls,Array(4).fill(['GET','/book']));
  assert.deepEqual(rows.map(row=>row.label),Array(4).fill('book'));
  assert.equal(receipts.length,8);
  assert.ok(receipts.every(r=>r.scenario===scenario));
  for(const vu of [1,2]){
    const visits=receipts.filter(r=>r.vu===vu);
    assert.deepEqual(visits.map(r=>[r.stepId,r.outcome]),[
      ['title','passed'],['available','assertion_failed'],['title','passed'],['available','assertion_failed'],
    ]);
    assert.deepEqual(visits.map(r=>r.iteration),[0,0,1,1]);
  }
});

test('k6 rejects a conflicting native scheduler override before sending requests',native,async t=>{
  const {calls,base,run}=await fixture(t);
  const input=plan([get('start',base+'/book')],2,2);
  for(const [env,flags] of [[{},['--iterations','1']],[{K6_NO_THRESHOLDS:'true'},[]]]){
    const {code,stderr}=await run(input,env,{flags});
    assert.equal(code,108,stderr);
    assert.deepEqual(calls,[]);
  }
});

test('YAML exports to an offline k6 archive and passes a runtime check on replay',native,async t=>{
  const {calls,base,run}=await fixture(t);
  const input=apiNativePlan(`version: 1
execution:
  - {executor: http, scenario: books}
scenarios:
  books:
    steps:
      - id: lookup
        request: {url: '${base}/book', status: 200}
      - id: title
        ai: {mode: runtime, instruction: Does the title match?}
      - id: reserve
        request: {method: POST, url: '${base}/reserve', status: 201}
`);
  const receipts=[];
  const bridge=await startApiRuntimeBridge({
    steps:[{scenario:'books',stepId:'title',instruction:'Does the title match?'}],
    maxCalls:1,maxCallsPerUser:1,parallelism:1,allowRuntime:true,signal:t.signal,
    onReceipt:receipt=>receipts.push(receipt),
    provider:{async decideApi(_,observation){
      return {schemaVersion:2,kind:'assertion',observationId:observation.observationId,outcome:'pass'};
    }},
  });
  t.after(()=>bridge.close());
  const {code,stderr,rows}=await run(input,bridge.environment,{archive:true});
  assert.equal(code,0,stderr);
  assert.deepEqual(calls,[['GET','/book'],['POST','/reserve']]);
  assert.deepEqual(rows.map(row=>row.label),['lookup','reserve']);
  assert.deepEqual(receipts.map(r=>r.outcome),['passed']);
});
