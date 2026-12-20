import test from 'node:test';
import assert from 'node:assert/strict';
import {project, serve, skipK6} from './api-intent-fixture.mjs';
import {apiNativeBounds,apiNativePlan} from '../dist/journey/api-native-plan.js';
import {previewApiIntent,recompileApiIntent} from '../dist/journey/api-intent.js';
import {compileNativeApi,compilePortableApi,compileNativeShard} from '../dist/journey/api-native-export.js';
import {compilePortableK6} from '../dist/journey/api-portable-k6.js';

import {runNativeApi,runBrokeredNativeApi} from '../dist/journey/api-native-run.js';
import {startScopedApiRuntimeBridge} from '../dist/journey/api-runtime-bridge.js';
import {expandNativeApi} from '../dist/journey/api-native-flows.js';
import {randomBytes} from 'node:crypto';

const row=`      - id: reserve
        ai:
          action: request
          mode: runtime
          directives: ["Use the public endpoint."]
          instruction: POST BASE/reserve and expect 201
`;
const yaml=project(row,'https://example.org');

test('offline runtime request planning retains exactly one explicit decision per authored visit',async()=>{
  const {yaml:source,compileCalls}=previewApiIntent(yaml);
  assert.equal(compileCalls,0);
  assert.equal(source,yaml);
  const plan=apiNativePlan(source);
  assert.equal(plan.steps[0].authorize,true);
  assert.deepEqual(apiNativeBounds(plan),{requests:1,runtimeCalls:1});
  assert.equal(JSON.stringify(plan.steps).includes('Use the public endpoint'),false);
  assert.throws(()=>compileNativeApi(source,'k6'),/runtime request/i);
  assert.throws(()=>compilePortableK6(source),/runtime request/i);
  await assert.rejects(compilePortableApi(source,'k6'),/runtime request/i);
  await assert.rejects(recompileApiIntent(source,undefined,{frozen:true}),/runtime request/i);
});

test('free sessions, assertion-only providers and managed v2 grants cannot authorize a request',async t=>{
  const {base,log}=await serve(t,(_,res)=>res.writeHead(201).end());
  const source=project(row,base);
  const local={allowGenerated:true,signal:t.signal};
  await assert.rejects(runNativeApi(source,'k6',{...local,freeRuntime:{maxCalls:1,origin:base}}),/local runtime provider/);
  await assert.rejects(runNativeApi(source,'k6',{...local,runtime:{allowRuntime:true,maxCalls:1,provider:{decideApi(){}}}}),/decideRequest/);
  await assert.rejects(runBrokeredNativeApi(source,'k6',{runId:'run',runnerId:'worker',signal:t.signal,maxCalls:1,
    broker:{path:'/unavailable.sock',handshake:'a'.repeat(64)}}),/local runtime provider/);
  assert.deepEqual(log,[]);
});

test('runtime effects require a literal, explicit action with no other grants or hidden inputs',()=>{
  const inherited=yaml.replace('version: 1','version: 1\nai: {mode: runtime}').replace('          mode: runtime\n','');
  assert.deepEqual(apiNativePlan(expandNativeApi(inherited,'.').yaml),apiNativePlan(yaml));
  for(const source of [
    yaml.replace('action: request',''),
    yaml.replace('action: request','action: assert'),
    yaml.replace('mode: runtime','mode: runtime,'),
    yaml.replace('action: request','action: request\n          allow: {calls: 1}'),
    yaml.replace('action: request','action: request\n          tools: [other]'),
    yaml.replace('id: reserve','id: reserve\n        authorize: true'),
    yaml.replace('/reserve and','/reserve?extra=1 and'),
    yaml.replace('/reserve and','/reserve/%24%7Bsecret.key%7D and'),
    yaml.replace('Use the public endpoint.','token=hidden'),
    yaml.replace('Use the public endpoint.','Use ${env.MY_TOKEN}'),
    yaml.replace('/reserve and','/reserve/../other and'),
    yaml.replace('expect 201','expect 201 and send again'),
    yaml+row.replace('BASE','https://example.org'),
  ])assert.throws(()=>previewApiIntent(source));
});

const visit={stepId:'reserve',scenario:'s',vu:1,iteration:0};
const operation={method:'POST',url:'https://example.org/reserve',status:201,followRedirects:false};
const approve=({observationId,request})=>({kind:'request',schemaVersion:2,observationId,...request});
async function open(t,decideRequest,options={}){
  const {requestGrants}=apiNativePlan(yaml);
  const receipts=[];
  const bridge=await startScopedApiRuntimeBridge({
    signal:t.signal,protocol:2,schedule:{users:2,iterations:2},parallelism:2,maxCalls:4,maxCallsPerUser:2,
    allowRuntime:true,provider:{decideRequest},steps:[{scenario:'s',stepId:'reserve',instruction:requestGrants.get('reserve').instruction}],
    onReceipt:r=>receipts.push(r),...options
  },undefined,undefined,requestGrants);
  t.after(bridge.close);
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
  async function send(overrides={},attempt=randomBytes(16).toString('hex'),path='/v2/authorize',headers={}){
    const body=typeof overrides==='string'?overrides:JSON.stringify({...visit,...operation,...overrides});
    const response=await fetch('http://127.0.0.1:'+port+path,{method:'POST',body,headers:{
      'Content-Type':'application/json',Authorization:'Bearer '+token,'X-MiniPerf-Attempt':attempt,...headers}});
    const text=await response.text();
    if(response.ok&&text!=='{"outcome":"stop"}'){
      assert.equal(response.headers.get('x-miniperf-attempt'),attempt);
      assert.equal(text,'{"outcome":"authorized"}');
    }else if(!response.ok)assert.ok(!text||text==='{}');
    return response.ok&&text==='{"outcome":"stop"}'?'stop':response.status;
  }
  return {send,receipts,token,release:bridge.release};
}

test('host binds each request grant to one exact v2 visit before admitting provider work',async t=>{
  const calls=[];
  const first=await open(t,async (instruction,evidence)=>{
    calls.push({instruction,evidence});
    return approve(evidence);
  },{sampleRate:0.01,dedupe:true});
  const {send,receipts}=first;
  const nonce='a'.repeat(32);
  for(const overrides of [
    {scenario:'other'},{vu:3},{iteration:2},{stepId:'other'},{method:'GET'},{url:operation.url+'/more'},
    {status:200},{followRedirects:true},{body:''},{tools:[]},{path:'steps[0]'},{visitId:'another'},
    JSON.stringify({...visit,...operation}).replace('"status":201','"status":200,"status":201')
  ]) assert.ok(await send(overrides)>=400);
  assert.equal(await send({},'bad'),400);
  assert.equal(await send({},nonce,'/authorize'),400);
  assert.equal(await send(JSON.stringify({...visit,status:200,body:''}),nonce,'/v2/evaluate'),403);
  for(const name of ['X-MiniPerf-Redacted','X-MiniPerf-Skippable'])
    assert.equal(await send({},nonce,undefined,{[name]:'1'}),403);
  assert.equal(calls.length,0);
  assert.equal(await send({},nonce),200);
  assert.equal(await send({}),409);
  assert.equal(await send({vu:2},nonce),409);
  assert.equal(await send({vu:2}),200);
  assert.equal(await send({iteration:1}),200);
  assert.equal(await send({iteration:1,vu:2}),200);
  assert.equal(new Set(calls.map(c=>c.evidence.observationId)).size,4);
  for(const {instruction,evidence} of calls){
    assert.equal(instruction,'Use the public endpoint.\nPOST https://example.org/reserve and expect 201');
    assert.deepEqual(evidence,{schemaVersion:2,observationId:evidence.observationId,mode:'request',request:operation});
  }
  assert.deepEqual(receipts.map(r=>[r.vu,r.iteration,r.decisions]),[[1,0,1],[2,0,1],[1,1,1],[2,1,1]]);
  assert.doesNotMatch(JSON.stringify(receipts),/https|public endpoint/);
  const second=await open(t,async (_,evidence)=>approve(evidence));
  assert.equal(await second.send({},nonce,undefined,{Authorization:'Bearer '+first.token}),403);
  assert.equal(await second.send({},nonce),200);
});

test('a concurrent replay cannot spend twice and cancellation discards a late approval', {timeout:10000}, async t=>{
  const started=Promise.withResolvers(),pending=Promise.withResolvers();
  let calls=0;
  const {send,release,receipts}=await open(t,async (_,evidence)=>{
    calls++;
    started.resolve();
    await pending.promise;
    return approve(evidence);
  });
  const first=send({});
  await started.promise;
  assert.equal(await send({}),409);
  release();
  pending.resolve();
  assert.equal(await first,'stop');
  assert.equal(calls,1);
  assert.deepEqual(receipts.map(r=>[r.reasonCode,r.decisions]),[['RUNTIME_AI_CANCELLED',1]]);
});

test('missing authorization, unsupported clients, denial, widening, stale replies and timeouts cannot permit a send',async t=>{
  const accept=async (_,evidence)=>approve(evidence);
  for(const options of [{protocol:1},{allowRuntime:false},{maxCalls:3},{provider:{decideApi:accept}},{schedule:undefined}])
    await assert.rejects(open(t,accept,options));
  let touched=false;
  const answers=[
    e=>({...approve(e),method:'GET'}),e=>({...approve(e),status:202}),e=>({...approve(e),followRedirects:true}),
    e=>({...approve(e),observationId:'stale'}),e=>({...approve(e),kind:'denied'}),
    e=>({...approve(e),headers:{}}),e=>({...approve(e),get extra(){touched=true;return true;}}),
    e=>{e.request.url+='/changed';return approve(e);},()=>{throw Error('private-error');},()=>new Promise(()=>{}),
  ];
  for(const answer of answers){
    const {send,receipts}=await open(t,async (_,e)=>answer(e),{timeoutMs:100});
    assert.ok([502,504].includes(await send({})));
    assert.equal(await send({}),409);
    assert.deepEqual(receipts.map(r=>[r.outcome,r.decisions]),[['operational_failure',1]]);
    assert.doesNotMatch(JSON.stringify(receipts),/private-error|https/);
  }
  assert.equal(touched,false);
  const masked=await open(t,accept,{secrets:['reserve']});
  assert.equal(await masked.send({}),502);
  assert.equal(masked.receipts[0].decisions,0);
});

test('native CLI requests require explicit approval and a fresh exact local provider response', {skip:skipK6}, async t=>{
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {join,resolve}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const dir=await mkdtemp(join(tmpdir(),'native-authorize-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls=[];
  const {base:target,log}=await serve(t,(_,res)=>res.writeHead(201).end());
  let deny=false;
  const {base:provider}=await serve(t,(_,res,bytes)=>{
    const wire=JSON.parse(bytes.toString());
    const input=JSON.parse(wire.messages[1].content);
    calls.push(input);
    const decision=approve(input.evidence);
    if(deny)decision.method='DELETE';
    const content=JSON.stringify({decision});
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  const source=project(row,target).replace('iterations: 1','iterations: 2');
  await writeFile(join(dir,'project.yaml'),source);
  const cli=(command,...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),command,'project.yaml','--executor','k6','--json',...args],{cwd:dir,timeout:60000});
  const args=['--allow-generated','--runtime-provider','local','--runtime-endpoint',provider+'/v1','--runtime-model','fixture','--runtime-budget'];
  const plan=JSON.parse((await cli('plan')).stdout);
  assert.deepEqual([plan.runtimeCalls,plan.compileCalls??0],[2,0]);
  await assert.rejects(cli('run','--allow-generated'),/runtime-provider/);
  await assert.rejects(cli('run',...args,'1'),/runtime-budget/);
  assert.equal(calls.length+log.length,0);
  const result=JSON.parse((await cli('run',...args,'2')).stdout);
  assert.equal(result.ok,true);
  assert.deepEqual(result.observed,{requests:2,failed:0});
  assert.deepEqual(result.runtime,{passed:2,failed:0,errors:0});
  assert.equal(calls.length,2);
  assert.equal(calls[0].instruction,'Use the public endpoint.\nPOST '+target+'/reserve and expect 201');
  assert.notEqual(calls[0].evidence.observationId,calls[1].evidence.observationId);
  deny=true;
  await assert.rejects(cli('run',...args,'2'));
  assert.ok(calls.length>2);
  assert.deepEqual(log,[['POST','/reserve',201],['POST','/reserve',201]]);
});

test('runtime requests in exclusive control branches reserve the reachable maximum and authorize only the selected branch',{skip:skipK6},async t=>{
  const {base,log}=await serve(t,(_,res)=>res.writeHead(200).end('ok'));
  const source=project(`      - request: {url: 'BASE/state', status: 200}
      - if: {ai: Is it ready?}
        then:
          - id: yes
            ai: {action: request, mode: runtime, instruction: GET BASE/yes and expect 200}
        else:
          - id: no
            ai: {action: request, mode: runtime, instruction: GET BASE/no and expect 200}
`,base);
  const plan=apiNativePlan(source);
  assert.deepEqual(apiNativeBounds(plan),{requests:2,runtimeCalls:2});
  for(const driver of ['k6','locust']) {
    const built=compileNativeShard(source,driver,10000);
    assert.equal(built.summary.runtimeCalls,2);
    assert.ok(Object.values(built.files).some(file=>file.includes('/v2/authorize')));
  }
  const calls=[];
  let selected=true;
  const result=await runNativeApi(source,'k6',{signal:t.signal,allowGenerated:true,runtime:{allowRuntime:true,maxCalls:2,provider:{
    async decideControl(_,{observationId}){return {kind:'decision',schemaVersion:3,observationId,value:selected};},
    async decideRequest(_,evidence){calls.push(evidence.request.url);return approve(evidence);}
  }}});
  assert.equal(result.ok,true);
  assert.deepEqual(log.map(r=>r[1]),['/state','/yes']);
  assert.deepEqual(calls,[base+'/yes']);
  selected=false;
  const other=await runNativeApi(source,'k6',{signal:t.signal,allowGenerated:true,runtime:{allowRuntime:true,maxCalls:2,provider:{
    async decideControl(_,{observationId}){return {kind:'decision',schemaVersion:3,observationId,value:selected};},
    async decideRequest(_,evidence){calls.push(evidence.request.url);return approve(evidence);}
  }}});
  assert.equal(other.ok,true);
  assert.deepEqual(log.map(r=>r[1]),['/state','/yes','/state','/no']);
  assert.deepEqual(calls,[base+'/yes',base+'/no']);
  const before=log.length;
  try {
    const denied=await runNativeApi(source,'k6',{signal:t.signal,allowGenerated:true,runtime:{allowRuntime:true,maxCalls:2,provider:{
      async decideControl(_,{observationId}){return {kind:'decision',schemaVersion:3,observationId,value:true};},
      async decideRequest(_,evidence){return {...approve(evidence),method:'DELETE'};}
    }}});
    assert.equal(denied.ok,false);
  } catch (error) {
    assert.match(String(error),/exited|request|control|runtime|Locust/i);
  }
  assert.deepEqual(log.slice(before).map(r=>r[1]),['/state']);
});

test('locust runtime requests in exclusive control branches reserve the reachable maximum and authorize only the selected branch',{skip:!process.env.MINIPERF_LOCUST_PATH&&'Requires native Locust'},async t=>{
  const {base,log}=await serve(t,(_,res)=>res.writeHead(200).end('ok'));
  const source=project(`      - request: {url: 'BASE/state', status: 200}
      - if: {ai: Is it ready?}
        then:
          - id: yes
            ai: {action: request, mode: runtime, instruction: GET BASE/yes and expect 200}
        else:
          - id: no
            ai: {action: request, mode: runtime, instruction: GET BASE/no and expect 200}
`,base);
  const plan=apiNativePlan(source);
  assert.deepEqual(apiNativeBounds(plan),{requests:2,runtimeCalls:2});
  for(const driver of ['k6','locust']) {
    const built=compileNativeShard(source,driver,10000);
    assert.equal(built.summary.runtimeCalls,2);
    assert.ok(Object.values(built.files).some(file=>file.includes('/v2/authorize')));
  }
  const calls=[];
  let selected=true;
  const result=await runNativeApi(source,'locust',{signal:t.signal,allowGenerated:true,runtime:{allowRuntime:true,maxCalls:2,provider:{
    async decideControl(_,{observationId}){return {kind:'decision',schemaVersion:3,observationId,value:selected};},
    async decideRequest(_,evidence){calls.push(evidence.request.url);return approve(evidence);}
  }}});
  assert.equal(result.ok,true);
  assert.deepEqual(log.map(r=>r[1]),['/state','/yes']);
  assert.deepEqual(calls,[base+'/yes']);
  selected=false;
  const other=await runNativeApi(source,'locust',{signal:t.signal,allowGenerated:true,runtime:{allowRuntime:true,maxCalls:2,provider:{
    async decideControl(_,{observationId}){return {kind:'decision',schemaVersion:3,observationId,value:selected};},
    async decideRequest(_,evidence){calls.push(evidence.request.url);return approve(evidence);}
  }}});
  assert.equal(other.ok,true);
  assert.deepEqual(log.map(r=>r[1]),['/state','/yes','/state','/no']);
  assert.deepEqual(calls,[base+'/yes',base+'/no']);
  const before=log.length;
  try {
    const denied=await runNativeApi(source,'locust',{signal:t.signal,allowGenerated:true,runtime:{allowRuntime:true,maxCalls:2,provider:{
      async decideControl(_,{observationId}){return {kind:'decision',schemaVersion:3,observationId,value:true};},
      async decideRequest(_,evidence){return {...approve(evidence),method:'DELETE'};}
    }}});
    assert.equal(denied.ok,false);
  } catch (error) {
    assert.match(String(error),/exited|request|control|runtime|Locust/i);
  }
  assert.deepEqual(log.slice(before).map(r=>r[1]),['/state']);
});

test('branch and bounded loop request grants reserve reachable maxima',{skip:skipK6},async t=>{
  const {base,log}=await serve(t,(_,res)=>res.writeHead(200).end('ok'));
  const source=project(`      - request: {url: 'BASE/state', status: 200}
      - repeat: 2
        until: {ai: Done?}
        timeout: 10s
        interval: 10ms
        refresh: {url: 'BASE/refresh'}
        do:
          - id: loop
            ai: {action: request, mode: runtime, instruction: GET BASE/loop and expect 200}
`,base);
  assert.deepEqual(apiNativeBounds(apiNativePlan(source)),{requests:5,runtimeCalls:4});
  let decisions=0,grants=0;
  const result=await runNativeApi(source,'k6',{signal:t.signal,allowGenerated:true,runtime:{allowRuntime:true,maxCalls:4,provider:{
    async decideControl(_,{observationId}){decisions++;return {kind:'decision',schemaVersion:3,observationId,value:decisions===2};},
    async decideRequest(_,evidence){grants++;return approve(evidence);}
  }}});
  assert.equal(result.ok,true);
  assert.equal(grants,2);
  assert.equal(log.filter(r=>r[1]==='/loop').length,2);
});

test('branch budget selects the maximum reachable request and decision counts',()=>{
  const source=project(`      - request: {url: 'BASE/state', status: 200}
      - if: {ai: Is it ready?}
        then:
          - id: yes
            ai: {action: request, mode: runtime, instruction: GET BASE/yes and expect 200}
          - request: {url: 'BASE/extra', status: 200}
        else:
          - request: {url: 'BASE/no', status: 200}
`, 'https://example.org');
  assert.deepEqual(apiNativeBounds(apiNativePlan(source)),{requests:3,runtimeCalls:2});
});
