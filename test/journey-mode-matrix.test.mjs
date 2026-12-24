// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,access} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {compileJourney,planJourney,runJourney} from '@maxoperf/miniperf';
import {resolveFlows} from '../dist/journey/flows.js';
import {InferenceFailure} from '@maxoperf/miniperf-sdk';

async function project(t,doc,flow){
  const dir=await mkdtemp(join(process.cwd(),'.modes-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  await writeFile(file,stringify(doc));
  if(flow)await writeFile(join(dir,'check.yaml'),stringify(flow));
  return file;
}
const rows=file=>planJourney(file,{explain:true})[0].resolution.map(r=>[r.mode,r.modeSource]);

// covers: AI mode selection levels
test('project, scenario, flow, call and line modes each win in order and explain why',async t=>{
  const file=await project(t,{
    ai:{mode:'compiled'},
    scenarios:{shop:{ai:{mode:'compile-on-run'},steps:[
      {ai:'Click Buy'},
      {ai:'Click Cart',mode:'runtime'},
      {use:'./check.yaml',mode:'compiled',id:'called'},
      {use:'./check.yaml',id:'plain'},
      {ai:{instruction:'Click Pay',mode:'runtime',action:'assert'}}
    ]}}
  },{mode:'runtime',steps:[{ai:{instruction:'Click Sure',action:'assert'}}]});
  assert.deepEqual(rows(file),[
    ['compile-on-run','scenario'],
    ['runtime','step'],
    ['compiled','call'],
    ['runtime','flow'],
    ['runtime','ai']
  ]);
});
test('project mode applies when nothing overrides it and auto is the default',async t=>{
  const inherited=await project(t,{ai:{mode:'compiled'},scenarios:{shop:{steps:[{ai:'Click Buy'}]}}});
  assert.deepEqual(rows(inherited),[['compiled','project']]);
  const none=await project(t,{scenarios:{shop:{steps:[{ai:'Click Buy'}]}}});
  assert.deepEqual(rows(none),[['auto','default']]);
});
test('an invalid mode at any level is rejected, not defaulted',async t=>{
  const file=await project(t,{ai:{mode:'sometimes'},scenarios:{shop:{steps:[{ai:'Click Buy'}]}}});
  assert.throws(()=>planJourney(file,{explain:true}),/Invalid AI mode in project/);
});

// covers: failed compile never becomes runtime spend
test('a failed compile never turns a compile-mode line into runtime AI spend',async t=>{
  const file=await project(t,{scenarios:{shop:{steps:[
    {ai:{instruction:'Click Buy',mode:'compile-on-run',action:'click'}}]}}});
  const signal=AbortSignal.timeout(30000);
  let runtimeCalls=0;
  const compileProvider={compile:async()=>{throw Error('provider lost');}};
  const runtimeProvider={decide:async()=>{runtimeCalls++;return {};}};
  await assert.rejects(compileJourney(file,{signal,compileProvider}),/compile provider failed/);
  await assert.rejects(access(file.replace(/\.yaml$/,'.lock.yaml')),'no lock is published after a failed compile');
  assert.equal(runtimeCalls,0,'runtime provider must not be called after a failed compile');
  // A real run compiles first and must stop there instead of asking the runtime provider.
  await assert.rejects(runJourney(file,{signal,compileProvider,runtimeProvider}),/compile provider failed/);
  await assert.rejects(access(file.replace(/\.yaml$/,'.lock.yaml')));
  assert.equal(runtimeCalls,0);
});

test('a failed compile names the failure code and nothing from the provider reply',async t=>{
  const file=await project(t,{scenarios:{shop:{steps:[{ai:{instruction:'Click Buy',action:'click'}}]}}});
  const signal=AbortSignal.timeout(30000);
  for(const [error,code] of [[new InferenceFailure('unauthorized'),'unauthorized'],[new TypeError('fetch failed'),'unreachable']])
    await assert.rejects(compileJourney(file,{signal,compileProvider:{compile:async()=>{throw error;}}}),
      {message:new RegExp('compile provider failed \\('+code+'\\)$')});
  await assert.rejects(compileJourney(file,{signal,compileProvider:{compile:async()=>{throw Error('sk-secret reply');}}}),
    error=>/compile provider failed$/.test(error.message)&&!error.message.includes('sk-secret'));
});

test('a scalar click permits exactly one generated click',async t=>{
  const file=await project(t,{scenarios:{shop:{steps:[{ai:{instruction:'Click Buy',action:'click'}}]}}});
  const click={click:{css:'#buy'}};
  const compile=actions=>compileJourney(file,{signal:t.signal,compileProvider:{compile:async()=>actions}});
  await assert.rejects(compile([click,click]),/expected action sequence/);
  await assert.rejects(access(file.replace(/\.yaml$/,'.lock.yaml')));
  await compile([click]);
});

// covers: frozen mode and step policy resolve through the same override chain
test('frozen resolves at every scope and explains its source with fallback and heal policy',async t=>{
  const file=await project(t,{
    ai:{mode:'frozen'},
    scenarios:{shop:{steps:[
      {ai:'Click Buy'},
      {ai:'Click Cart',mode:'runtime'},
      {ai:{instruction:'Click Pay',mode:'frozen',ai_fallback:false,heal:{max_attempts:1,confidence:0.9,review_diff:true}}}
    ]}}
  });
  const plan=planJourney(file,{explain:true})[0].resolution;
  assert.deepEqual(plan.map(r=>[r.mode,r.modeSource]),[['frozen','project'],['runtime','step'],['frozen','ai']]);
  assert.deepEqual(plan.map(r=>r.aiFallback),[true,true,false]);
  assert.deepEqual(plan[2].heal,{maxAttempts:1,confidence:0.9,reviewDiff:true});
});
test('hosted native export still rejects frozen',()=>{
  assert.throws(()=>resolveFlows([{ai:'Click Buy',mode:'frozen'}],process.cwd(),{nativeApi:true}),/Invalid AI mode in step/);
});
