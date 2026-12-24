// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {runNativeApi} from '@maxoperf/miniperf';
import {promisify} from 'node:util';
import {k6ApiLaunch} from '../dist/executors/load/k6-api-launch.js';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import {startApiRuntimeBridge} from '../dist/journey/api-runtime-bridge.js';

const k6=process.env.MINIPERF_NATIVE_K6_BINARY??process.env.MINIPERF_K6_PATH;
const native={timeout:30000,skip:!k6&&'Requires native k6'};
function configure(t,path){
  const before=process.env.MINIPERF_K6_PATH;
  function set(value){
    if(value===undefined)delete process.env.MINIPERF_K6_PATH;
    else process.env.MINIPERF_K6_PATH=value;
  }
  set(path);
  t.after(()=>set(before));
}

async function fixture(t,{live=false,verdict='pass',status=202,viaPath=false,corrupt}={}){
  configure(t,viaPath?undefined:k6);
  const cwd=await mkdtemp(join(tmpdir(),'k6-api-launch-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const calls=[],receipts=[],codes=[];
  const server=createServer((req,res)=>{
    calls.push({url:req.url,auth:req.headers.authorization});
    res.writeHead(status,{'Content-Type':'application/json'}).end('{"state":"scheduled"}');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const yaml=`version: 1
execution:
  - {executor: http, scenario: checkout, concurrency: 2, iterations: 2}
scenarios:
  checkout:
    steps:
      - id: order
        request: {url: 'http://127.0.0.1:${server.address().port}/order', status: 202}
${live?'      - id: delivery\n        ai: {mode: runtime, instruction: Is delivery scheduled?}':''}`;
  const {files,steps,summary}=compileNativeApi(yaml,'k6');
  for(const [name,text] of Object.entries(files))await writeFile(join(cwd,name),text);
  const bridge=live?await startApiRuntimeBridge({
    steps,maxCalls:4,maxCallsPerUser:2,parallelism:2,signal:t.signal,allowRuntime:true,
    onReceipt:receipt=>receipts.push(receipt),
    provider:{async decideApi(_,evidence){
      return {schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:verdict};
    }},
  }):undefined;
  if(bridge)t.after(()=>bridge.close());
  const host={cwd,summary,signal:t.signal,async run(binary,args,options={}){
    assert.equal(binary,viaPath?'k6':k6);
    assert.equal(Boolean(options.grant),live);
    assert.ok(args.includes('--no-usage-report'));
    const output=join(cwd,args[args.indexOf('--out')+1].slice('json='.length));
    // The launcher reads results while k6 runs, so a corrupted stream must be the only one it can see.
    const written=corrupt?output+'.raw':output;
    if(corrupt)args=args.map(arg=>arg.startsWith('json=')?'json='+written:arg);
    const env={PATH:dirname(k6),HOME:cwd,TMPDIR:cwd,...options.env,...(options.grant?bridge.environment:{})};
    const result=await promisify(execFile)(binary,args,{cwd,signal:t.signal,env})
      .then(out=>({...out,code:0}),error=>error);
    const data=await readFile(written,'utf8');
    if(bridge){
      const combined=JSON.stringify({files,args,options})+data+result.stdout+result.stderr;
      assert.ok(!combined.includes(bridge.environment.MINIPERF_RUNTIME_TOKEN));
      assert.equal(data.includes('__miniperf_runtime'),status===202);
    }
    if(corrupt)await writeFile(output,corrupt(data));
    codes.push(result.code);
    return result.code;
  }};
  return {host,calls,receipts,codes};
}

test('k6 launch counts real application requests with PATH or an explicit binary and excludes bridge samples',native,async t=>{
  for(const live of [false,true]){
    const {host,calls,receipts,codes}=await fixture(t,{live,viaPath:!live});
    assert.deepEqual(await k6ApiLaunch(host),{requests:4,failed:0});
    assert.deepEqual(codes,[0]);
    assert.deepEqual(calls,Array(4).fill({url:'/order',auth:undefined}));
    assert.equal(receipts.length,live?4:0);
  }
});

test('k6 exit 99 remains unexplained without verified host receipts',native,async t=>{
  const {host,calls,receipts,codes}=await fixture(t,{live:true,verdict:'fail'});
  await assert.rejects(k6ApiLaunch(host),/k6.*99/);
  assert.deepEqual(codes,[99]);
  assert.equal(calls.length,4);
  assert.deepEqual(receipts.map(r=>r.outcome),Array(4).fill('assertion_failed'));
});

test('k6 launch fails closed on truncated, empty, unclassified or inconsistent evidence',native,async t=>{
  for(const corrupt of [
    data=>data+'{"private-secret"',
    ()=>'',
    data=>data.replaceAll('"expected_response":"true"','"unexpected":"true"'),
    data=>data+data,
  ]){
    const {host,codes}=await fixture(t,{corrupt});
    await assert.rejects(k6ApiLaunch(host),error=>/k6/.test(error.message)&&!error.message.includes('private-secret'));
    assert.deepEqual(codes,[0]);
  }
});

test('cancelled k6 launches and relative executable overrides do not start a child',async t=>{
  let started=false;
  const host={run:async()=>{started=true;return 0;},summary:{runtimeCalls:0}};
  configure(t,'./k6');
  await assert.rejects(k6ApiLaunch({...host,signal:AbortSignal.abort()}),{name:'AbortError'});
  await assert.rejects(k6ApiLaunch({...host,signal:t.signal}),/absolute/);
  assert.equal(started,false);
});

test('k6 returns actual failed request counts for HTTP threshold failures',native,async t=>{
  const {host,calls,codes}=await fixture(t,{status:503});
  assert.deepEqual(await k6ApiLaunch(host),{requests:4,failed:4});
  assert.deepEqual(codes,[99]);
  assert.equal(calls.length,4);
});

test('k6 launch never reuses or overwrites a previous native stream',native,async t=>{
  const {host,calls}=await fixture(t);
  const old=join(host.cwd,'k6-results.json');
  await writeFile(old,'previous result');
  await assert.rejects(k6ApiLaunch(host),{code:'EEXIST'});
  assert.equal(await readFile(old,'utf8'),'previous result');
  assert.equal(calls.length,0);
});

test('SDK and CLI preserve a verified assertion failure and report only executed requests',native,async t=>{
  configure(t,k6);
  const cwd=await mkdtemp(join(tmpdir(),'k6-api-verdict-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const calls=[];
  let decisions=0;
  function decide(evidence){
    return {schemaVersion:2,kind:'assertion',observationId:evidence.observationId,
      outcome:decisions++===0?'fail':'pass'};
  }
  const server=createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url!=='/v1/chat/completions'){
      calls.push(req.url);
      return res.end('{"state":"scheduled"}');
    }
    let raw='';
    for await(const part of req)raw+=part;
    const {evidence}=JSON.parse(JSON.parse(raw).messages[1].content);
    const content=JSON.stringify({decision:decide(evidence)});
    res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const yaml=`version: 1
execution: [{executor: http, scenario: checkout, iterations: 2}]
scenarios:
  checkout:
    steps:
      - id: order
        request: {url: '${base}/order', status: 200}
      - id: delivery
        ai: {mode: runtime, instruction: Is delivery scheduled?}
      - id: confirmed
        ai: {mode: runtime, instruction: Is the order confirmed?}
      - id: details
        request: {url: '${base}/details', status: 200}
`;
  function verify(result){
    assert.equal(result.ok,false);
    assert.deepEqual(result.observed,{requests:3,failed:0});
    assert.deepEqual(result.runtime,{passed:2,failed:1,errors:0});
    assert.equal(result.summary.requests,4);
    assert.equal(result.summary.runtimeCalls,4);
    assert.deepEqual(calls,['/order','/order','/details']);
    assert.equal(decisions,3);
  }
  verify(await runNativeApi(yaml,'k6',{allowGenerated:true,signal:t.signal,
    runtime:{allowRuntime:true,maxCalls:4,provider:{async decideApi(_,evidence){return decide(evidence);}}}}));
  calls.length=0;
  decisions=0;
  await writeFile(join(cwd,'api.yaml'),yaml);
  await assert.rejects(promisify(execFile)(process.execPath,[
    join(import.meta.dirname,'../dist/cli.js'),'run','api.yaml','--executor','k6','--allow-generated',
    '--runtime-provider','local','--runtime-endpoint',base+'/v1','--runtime-model','fixture','--runtime-budget','4','--json',
  ],{cwd,signal:t.signal,env:{...process.env,TMPDIR:cwd}}),error=>{
    assert.equal(error.code,3,error.stderr);
    verify(JSON.parse(error.stdout));
    return true;
  });
});

test('k6 rejects unrelated checks and incomplete schedules even with failed receipts',native,async t=>{
  for(const corrupt of [
    data=>data.replaceAll('MiniPerf runtime delivery','MiniPerf runtime other'),
    data=>data.trim().split('\n').filter(line=>JSON.parse(line).metric!=='iterations').join('\n'),
    data=>data.trim().split('\n').filter(line=>{
      const point=JSON.parse(line);
      return point.metric!=='checks'||point.data.tags?.miniperf_internal!=='runtime';
    }).join('\n'),
  ]){
    const {host,receipts,codes}=await fixture(t,{live:true,verdict:'fail',corrupt});
    host.runtimeThreshold=()=>{
      const failed=receipts.filter(r=>r.stepId==='delivery'&&r.outcome==='assertion_failed').length;
      return {requests:4,checks:new Map([['delivery',{passed:0,failed}]])};
    };
    await assert.rejects(k6ApiLaunch(host),/k6 exited 99/);
    assert.deepEqual(codes,[99]);
    assert.equal(receipts.length,4);
  }
});

test('k6 sink preserves native timings, safe labels and extraction verdicts',async t=>{
  const time='2026-03-19T13:00:00.123456789Z';
  const point=(metric,value,tags,metadata)=>({type:'Point',metric,data:{time,value,tags,metadata}});
  const metadata={miniperf_portable_v1:'extract:0:order'};
  const tags={name:'order',url:'https://example.test/private',status:'202',expected_response:'true'};
  const check=point('checks',1,{check:'order HTTP 202'});
  const internal={name:'__miniperf_runtime',miniperf_internal:'runtime',expected_response:'true'};
  async function launch(points,requests=1){
    const cwd=await mkdtemp(join(tmpdir(),'k6-api-sample-'));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    const samples=[];
    const host={cwd,signal:t.signal,summary:{requests,users:requests,iterations:1,runtimeCalls:0},
      requestIds:['order'],sample:row=>samples.push(row),async run(){
        await writeFile(join(cwd,'k6-results.json'),points.map(p=>JSON.stringify(p)).join('\n'));
        return requests===1?0:99;
      }};
    assert.deepEqual(await k6ApiLaunch(host),{requests:1,failed:1});
    return samples;
  }
  const samples=await launch([point('http_req_duration',30,internal),
    point('http_req_duration',0.437,tags,metadata),check,point('miniperf_extract',0,{name:'order'},metadata)]);
  assert.deepEqual(samples,[{label:'order',timestampMs:Date.parse(time),elapsedMs:0.437,passed:false,responseCode:'202'}]);
  for(const [patch,extra] of [
    [{name:undefined,url:'order'}], [{name:'private-value'}], [{status:'private-value'}],
    [{name:'https://example.test/private-value'}], [{},check],
  ]){
    const failed=point('http_req_duration',17,{...tags,status:'503',expected_response:'false',...patch});
    await assert.rejects(launch([failed,check,...(extra?[extra]:[])],2),
      error=>/k6/.test(error.message)&&!error.message.includes('private-value'));
  }
});

test('k6 feeds real request outcomes to the sample sink without internal AI calls',native,async t=>{
  for(const status of [202,503]){
    const {host,receipts}=await fixture(t,{live:true,status});
    const rows=[];
    const before=Date.now();
    const counts=await k6ApiLaunch({...host,requestIds:['order'],sample:row=>rows.push(row)});
    assert.equal(counts.requests,4);
    assert.equal(rows.length,4);
    assert.equal(receipts.length,status===202?4:0);
    for(const row of rows){
      const {timestampMs,elapsedMs,...rest}=row;
      assert.deepEqual(rest,{label:'order',passed:status===202,responseCode:String(status)});
      assert.ok(timestampMs>=before&&timestampMs<=Date.now());
      assert.ok(Number.isFinite(elapsedMs)&&elapsedMs>=0);
    }
  }
});
