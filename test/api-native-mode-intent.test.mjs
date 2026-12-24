// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {project, serve, skipK6} from './api-intent-fixture.mjs';
import {runNativeApi,runLocalNativeJourney} from '../dist/journey/api-native-run.js';
import {apiIntentRequest,previewApiIntent,recompileApiIntent} from '../dist/journey/api-intent.js';
import {runtimeNode} from '../dist/journey/runtime-step.js';
import {reader,readerEnv} from './helpers-reader.mjs';

const intent=(mode,path='/books')=>`      - ai: {mode: ${mode}, action: request, instruction: 'GET BASE${path} and expect 200'}\n`;

// Native intents reach the provider as the bare sentence.
const literal={async compile(prompt){
  return [{request:{...apiIntentRequest(prompt.split('\n').at(-1)),followRedirects:false}}];
}};
// A journey with a native driver reviews each check, names the step after its source path and hands
// the predicate to the native run.
const reviewed=async(path,question,guidance=[])=>{
  const id=runtimeNode('s',path,'assert','http').stepId;
  return {id,checks:new Map([[id,(await reader.compilePredicate({domain:'http',question,guidance})).predicate]])};
};
const refused=/cannot be compiled for --executor/;

test('auto and fresh literal native requests compile with a provider and run with no live grant', {skip:skipK6}, async t=>{
  const {base,log}=await serve(t,(_,res)=>res.writeHead(200).end('ok'));
  const yaml=project(intent('auto')+intent('compile-on-run','/fresh'),base);
  await assert.rejects(runNativeApi(yaml,'k6',{signal:t.signal,allowGenerated:true}),/needs an AI provider to compile/);
  assert.equal(log.length,0);
  const result=await runNativeApi(yaml,'k6',{signal:t.signal,allowGenerated:true,compileProvider:literal});
  assert.equal(result.ok,true);
  assert.equal(result.summary.runtimeCalls,0);
  assert.deepEqual(log,[['GET','/books',200],['GET','/fresh',200]]);
});

test('native compilation records a replayable request and verifies the locked operation',async()=>{
  const yaml=project(intent('auto'),'https://example.org');
  assert.equal(previewApiIntent(yaml).compileCalls,1);
  await assert.rejects(recompileApiIntent(yaml,undefined),/needs an AI provider to compile/);
  const first=await recompileApiIntent(yaml,literal);
  assert.equal(previewApiIntent(yaml,first.lock).compileCalls,0);
  assert.deepEqual(first.compiled,['step-1']);
  assert.deepEqual((await recompileApiIntent(yaml,undefined,{frozen:true,lock:first.lock})).reused,['step-1']);
  first.lock.steps['step-1'].request.method='DELETE';
  await assert.rejects(recompileApiIntent(yaml,undefined,{frozen:true,lock:first.lock}),/Frozen/);
});

test('native read-only compiled assertions evaluate the current response with zero live demand', {skip:skipK6}, async t=>{
  let state='confirmed';
  const {base}=await serve(t,(_,res)=>res.writeHead(200).end(JSON.stringify({status:state})));
  const {id,checks}=await reviewed('steps[1]','Is this order confirmed?',['Compare the JSON field $.status to the string confirmed.']);
  const yaml=project(`      - request: {url: 'BASE/orders', status: 200}
      - id: ${id}
        ai:
          mode: compiled
          action: assert
          instruction: Is this order confirmed?
          directives: ["Compare the JSON field $.status to the string confirmed."]
`,base);
  const receipts=[];
  const opts={signal:t.signal,allowGenerated:true,onAssertionReceipt:r=>receipts.push(r)};
  await assert.rejects(runNativeApi(yaml,'k6',opts),refused);
  const run=()=>runLocalNativeJourney(yaml,'k6',opts,undefined,undefined,undefined,checks);
  const first=await run();
  assert.equal(first.ok,true);
  assert.deepEqual(first.runtime,{passed:0,failed:0,errors:0});
  state='pending';
  assert.equal((await run()).ok,false);
  assert.deepEqual(receipts.map(r=>[r.outcome,r.decisions]),[['passed',0],['assertion_failed',0]]);
  assert.notEqual(receipts[0].observationId,receipts[1].observationId);
});

test('native managed read-only steps consume only their live grants and report local receipts',{skip:skipK6}, async t=>{
  const {runBrokeredNativeApi}=await import('../dist/journey/api-native-run.js');
  const {base,log}=await serve(t,(_,res)=>res.writeHead(200).end('ok'));
  const {id,checks}=await reviewed('steps[1]','Expect HTTP status 200');
  const yaml=project(`      - request: {url: 'BASE/orders', status: 200}
      - id: ${id}
        ai: {action: assert, mode: auto, instruction: Expect HTTP status 200}
`,base);
  const receipts=[];
  const opts={runId:'managed',runnerId:'worker',signal:t.signal,broker:{path:'/unavailable.sock',handshake:'a'.repeat(64)},
    maxCalls:0,onReceipt:r=>receipts.push(r)};
  await assert.rejects(runBrokeredNativeApi(yaml,'k6',opts),refused);
  await assert.rejects(runBrokeredNativeApi(yaml,'k6',{...opts,maxCalls:1},undefined,checks),/grant/);
  assert.equal(log.length,0);
  const result=await runBrokeredNativeApi(yaml,'k6',opts,undefined,checks);
  assert.equal(result.ok,true);
  assert.equal(result.summary.runtimeCalls,0);
  assert.deepEqual(receipts.map(r=>[r.path,r.chargeStatus,r.decisions,r.userId,r.iteration]),[['steps[1]','unbilled',0,1,1]]);
});

test('native mixed read-only steps admit just the live evaluator',{skip:skipK6},async t=>{
  const {base}=await serve(t,(_,res)=>res.writeHead(200).end('ok'));
  const {id,checks}=await reviewed('steps[1]','Expect status 200');
  const yaml=project(`      - request: {url: 'BASE/orders', status: 200}
      - id: ${id}
        ai: {action: assert, mode: compile-on-run, instruction: Expect status 200}
      - ai: {action: assert, mode: runtime, instruction: Is this ready?}
`,base);
  let calls=0;
  const receipts=[];
  const result=await runLocalNativeJourney(yaml,'k6',{signal:t.signal,allowGenerated:true,onAssertionReceipt:r=>receipts.push(r),
    runtime:{allowRuntime:true,maxCalls:1,provider:{async decideApi(instruction,{observationId}){
      calls++;
      assert.equal(instruction,'Is this ready?');
      return {kind:'assertion',schemaVersion:2,observationId,outcome:'pass'};
    }}}},undefined,undefined,undefined,checks);
  assert.equal(result.ok,true);
  assert.equal(result.summary.runtimeCalls,1);
  assert.equal(calls,1);
  assert.deepEqual(receipts.map(r=>r.decisions),[0,1]);
});

test('fresh native preparation calls the approved compiler once per expanded instruction per run', {skip:skipK6}, async t=>{
  const {base,log}=await serve(t,(_,res)=>res.writeHead(200).end('ok'));
  const yaml=project(`      - ai:
          action: request
          mode: compile-on-run
          directives: ["Use the public inventory endpoint."]
          instruction: GET BASE/books and expect 200
`,base).replace('iterations: 1','iterations: 2');
  const calls=[];
  const opts={signal:t.signal,allowGenerated:true,compileProvider:{async compile(instruction){
    calls.push(instruction);
    return [{request:{url:base+'/books',method:'GET',status:200,followRedirects:false}}];
  }}};
  for(let i=0;i<2;i++)assert.equal((await runNativeApi(yaml,'k6',opts)).ok,true);
  assert.deepEqual(calls,Array(2).fill('Use the public inventory endpoint.\nGET '+base+'/books and expect 200'));
  assert.equal(log.length,4);
  await assert.rejects(runNativeApi(yaml,'k6',{...opts,compileProvider:{async compile(){
    return [{request:{url:base+'/other',method:'GET',status:200,followRedirects:false}}];
  }}}),/exactly/);
  assert.equal(log.length,4);
});

test('native control branch evaluates its deterministic assertion without a second live grant',{skip:skipK6},async t=>{
  const {base,log}=await serve(t,(_,res)=>res.writeHead(200).end('ok'));
  const {id,checks}=await reviewed('steps[1].then[1]','Expect status 200');
  const yaml=project(`      - request: {url: 'BASE/state', status: 200}
      - if: {ai: Is it ready?}
        then:
          - request: {url: 'BASE/receipt', status: 200}
          - id: ${id}
            ai: {action: assert, instruction: Expect status 200}
`,base);
  const receipts=[];
  const result=await runLocalNativeJourney(yaml,'k6',{signal:t.signal,allowGenerated:true,onAssertionReceipt:r=>receipts.push(r),
    runtime:{allowRuntime:true,maxCalls:1,provider:{async decideControl(_,{observationId}){
      return {kind:'decision',schemaVersion:3,observationId,value:true};
    }}}},undefined,undefined,undefined,checks);
  assert.equal(result.ok,true);
  assert.equal(result.summary.runtimeCalls,1);
  assert.deepEqual(receipts.map(r=>r.decisions),[0]);
  assert.deepEqual(log.map(r=>r[1]),['/state','/receipt']);
});

test('native CLI preserves request guidance through an explicitly configured compile provider',{skip:skipK6},async t=>{
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {join,resolve}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const dir=await mkdtemp(join(tmpdir(),'native-guided-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {base:target,log}=await serve(t,(_,res)=>res.writeHead(200).end('ok'));
  const prompts=[];
  const sentence='GET '+target+'/books and expect 200';
  const {base:compiler}=await serve(t,(req,res,bytes)=>{
    const wire=JSON.parse(bytes.toString());
    prompts.push(JSON.parse(wire.messages[1].content).instruction);
    const content=JSON.stringify({steps:[{request:{url:target+'/books',method:'GET',status:200,followRedirects:false}}]});
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  const yaml=project(`      - ai:
          action: request
          mode: compile-on-run
          directives: ["Use the public inventory endpoint."]
          instruction: ${sentence}
`,target);
  const {env}=await readerEnv(t);
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd:dir,env,timeout:30000});
  // An English check has no reviewed predicate here, so the plan refuses it.
  await writeFile(join(dir,'project.yaml'),yaml+'      - ai: {action: assert, instruction: Expect status 200}\n');
  await assert.rejects(cli('plan','project.yaml','--executor','k6','--json'),
    error=>refused.test(error.stdout+error.stderr));
  await writeFile(join(dir,'project.yaml'),yaml);
  const plan=JSON.parse((await cli('plan','project.yaml','--executor','k6','--json')).stdout);
  assert.deepEqual([plan.compileCalls,plan.runtimeCalls,prompts.length,log.length],[1,0,0,0]);
  const result=JSON.parse((await cli('run','project.yaml','--executor','k6','--allow-generated','--compile-provider','local',
    '--compile-endpoint',compiler+'/v1','--compile-model','fixture','--json')).stdout);
  assert.equal(result.ok,true);
  assert.deepEqual(result.runtime,{passed:0,failed:0,errors:0});
  assert.deepEqual(prompts,['Use the public inventory endpoint.\n'+sentence]);
  assert.equal(log.length,1);
});
