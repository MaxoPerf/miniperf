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
import {locustApiLaunch} from '../dist/executors/load/locust-api-launch.js';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import {startApiRuntimeBridge} from '../dist/journey/api-runtime-bridge.js';

const native={skip:!process.env.MINIPERF_LOCUST_PATH && 'Requires native Locust',timeout:45000};

async function fixture(t,url,live=false) {
  const cwd=await mkdtemp(join(tmpdir(),'locust launch-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const plan=compileNativeApi(JSON.stringify({
    version:1,
    execution:[{executor:'http',scenario:'books',concurrency:2,iterations:2}],
    scenarios:{books:{steps:[
      {id:'book',request:{url:url+'/book',status:200}},
      ...(live?[{id:'available',ai:{mode:'runtime',action:'assert',instruction:'Check book availability'}}]:[]),
      {id:'read',request:{url:url+'/read',method:'POST',status:200}},
    ]}},
  }),'locust');
  for(const [name,source] of Object.entries(plan.files))await writeFile(join(cwd,name),source);
  return {cwd,signal:t.signal,summary:plan.summary,steps:plan.steps,requestIds:plan.plan.steps.map(step=>step.id)};
}

test('Locust rejects stale, missing, invalid or incomplete evidence and a nonzero exit after clean samples',async t=>{
  const host=await fixture(t,'http://127.0.0.1:8080');
  const row=(name,method,num_requests,num_failures=0)=>({name,method,num_requests,num_failures});
  const book=row('book','GET',4),read=row('read','POST',4);
  const launch=(stats,code=0)=>locustApiLaunch({...host,async run(binary,args,options){
    assert.equal(binary,process.env.MINIPERF_LOCUST_PATH||'locust');
    assert.ok(!options?.grant);
    assert.equal(options?.env,undefined);
    const i=args.indexOf('--json-file');
    assert.ok(i>=0);
    if(stats!==undefined)await writeFile(join(host.cwd,args[i+1]+'.json'),stats);
    return code;
  }});
  assert.deepEqual(await launch(JSON.stringify([book,read])),{requests:8,failed:0});
  for(const stats of [undefined,'private-report-fragment',{},[],[book],[book,book],
    [book,row('read','POST',5)],[book,row('read','POST',4,5)],
    [book,row('read','POST',4,-1)],[book,row('read','POST','4')]]){
    await assert.rejects(launch(typeof stats==='string'?stats:JSON.stringify(stats)),error=>
      /Locust/.test(error.message)&&!error.message.includes('private-report-fragment'));
  }
  await assert.rejects(launch(JSON.stringify([book,read]),2),/Locust/);
  const abort=AbortSignal.abort();
  let launched=false;
  await assert.rejects(locustApiLaunch({...host,signal:abort,run(){launched=true;}}),{name:'AbortError'});
  assert.equal(launched,false);
});

test('Locust verifies all telemetry against final counts before publishing application samples',async t=>{
  const host=await fixture(t,'http://127.0.0.1:8080');
  const timestampMs=Date.now();
  function record(index,status=200,passed=1,elapsed=2.375){
    const row=Buffer.alloc(21);
    row.writeBigUInt64BE(BigInt(timestampMs));
    row.writeDoubleBE(elapsed,8);
    row.writeUInt16BE(index,16);
    row.writeUInt16BE(status,18);
    row.writeUInt8(passed,20);
    return row;
  }
  const samples=[];
  const launch=(...records)=>locustApiLaunch({...host,sample:row=>samples.push(row),async run(binary,args,options){
    const prefix=args[args.indexOf('--json-file')+1];
    await writeFile(join(host.cwd,prefix+'.json'),JSON.stringify([
      {name:'book',method:'GET',num_requests:2,num_failures:1},
      {name:'read',method:'POST',num_requests:1,num_failures:0},
    ]));
    if(records.length)await writeFile(join(host.cwd,options.env.MINIPERF_LOCUST_SAMPLES),Buffer.concat(records));
    return 1;
  }});
  await assert.rejects(launch(),/Locust.*samples/);
  const a=record(0),b=record(1),failure=record(0,0,0);
  for(const rows of [[a,b],[a,b,failure,failure],[a,b,failure.subarray(0,20)],[a,b,a],[a,a,record(1,503,0)],
      [a,record(2),failure],[a,record(1,0),failure],[a,record(1,999),failure],
      [a,record(1,200,2),failure],[a,record(1,200,1,NaN),failure],[a,record(1,200,1,-1),failure]]){
    await assert.rejects(launch(...rows),/Locust.*samples/);
  }
  assert.deepEqual(samples,[]);
  assert.deepEqual(await launch(a,b,failure),{requests:3,failed:1});
  assert.deepEqual(samples,[
    {timestampMs,elapsedMs:2.375,label:'book',passed:true,responseCode:'200'},
    {timestampMs,elapsedMs:2.375,label:'read',passed:true,responseCode:'200'},
    {timestampMs,elapsedMs:2.375,label:'book',passed:false},
  ]);
  let ran=false;
  await assert.rejects(locustApiLaunch({...host,summary:{...host.summary,requests:1e9},
    sample(){},async run(){ran=true;return 0;}}),/Locust.*samples/);
  assert.equal(ran,false);
});

for(const mode of ['pass','http-fail','runtime-fail'])test('real Locust counts '+mode,native,async t=>{
  const live=mode==='runtime-fail';
  const traffic=[],receipts=[];
  const server=createServer((req,res)=>{
    traffic.push([req.method,req.url]);
    const bad=mode==='http-fail'&&req.url==='/book';
    res.writeHead(bad?503:200,{'Content-Type':'application/json'}).end('{"available":false}');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const host=await fixture(t,'http://127.0.0.1:'+server.address().port,live);
  const bridge=live?await startApiRuntimeBridge({
    steps:host.steps,signal:t.signal,allowRuntime:true,maxCalls:4,maxCallsPerUser:2,parallelism:2,
    onReceipt:receipt=>receipts.push(receipt.outcome),
    provider:{async decideApi(instruction,observation){
      return {schemaVersion:2,kind:'assertion',observationId:observation.observationId,
        outcome:JSON.parse(observation.response.body).available?'pass':'fail'};
    }},
  }):undefined;
  t.after(()=>bridge?.close());
  const started=Date.now(),samples=[],exitCodes=[];
  const counts=await locustApiLaunch({...host,sample:row=>samples.push(row),async run(binary,args,options={}){
    assert.equal(Boolean(options.grant),live);
    if(live)assert.ok(!JSON.stringify({binary,args,options}).includes(bridge.environment.MINIPERF_RUNTIME_TOKEN));
    const env={PATH:process.env.PATH,HOME:host.cwd,TMPDIR:host.cwd,...options.env,
      ...(options.grant?bridge.environment:{})};
    const code=await promisify(execFile)(binary,args,{cwd:host.cwd,env,signal:t.signal,timeout:20000})
      .then(()=>0,error=>error.code);
    exitCodes.push(code);
    return code;
  }});
  assert.deepEqual(exitCodes,[mode==='pass'?0:1]);
  assert.deepEqual(counts,mode==='pass'?{requests:8,failed:0}:{requests:4,failed:4});
  assert.equal(traffic.length,counts.requests);
  assert.equal(samples.length,counts.requests);
  assert.deepEqual(samples.map(row=>row.label).sort(),traffic.map(([,path])=>path.slice(1)).sort());
  for(const row of samples){
    assert.ok(row.timestampMs>=started&&row.timestampMs<=Date.now());
    assert.ok(Number.isFinite(row.elapsedMs)&&row.elapsedMs>=0);
    assert.equal(row.passed,mode==='pass');
    assert.equal(row.responseCode,mode==='http-fail'?'503':'200');
  }
  assert.equal(traffic.filter(([method,url])=>method==='GET'&&url==='/book').length,4);
  assert.equal(traffic.filter(([method,url])=>method==='POST'&&url==='/read').length,mode==='pass'?4:0);
  assert.deepEqual(receipts,live?Array(4).fill('assertion_failed'):[]);
});
