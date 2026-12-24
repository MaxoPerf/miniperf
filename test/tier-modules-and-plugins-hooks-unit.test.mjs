// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {newLoadState,registerPlugin} from '../dist/plugin-register.js';
import {PluginHookRunner} from '../dist/plugin-hooks.js';

const manifest={id:'probe',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:[]};
const runner=(hooks,limit)=>{
  const state=newLoadState([]);
  registerPlugin(state,{name:'probe',version:'1.0.0',loaded:{manifest,contributions:{hooks}}});
  return new PluginHookRunner(state.registry.hooks,limit);
};
const live=new AbortController().signal,stopped=AbortSignal.abort(Error('stopped'));
const pairs=['Run','Worker','User','Iteration','Scenario','Transaction','Step','Loop','LoopItem','Branch','Request','Tool',
  'Decision','Inference','Browser','Navigation','Load','Validate','Resolve','Compile','Line','Question',
  'Session','Page','Sample','Aggregate','Report','Export'];
// A cancelled run starts nothing new, but still closes what it opened.
const rows=[...pairs.flatMap(phase=>[['before'+phase,false],['after'+phase,true]]),
  ['onFailure',true],['onCancel',true],['teardown',true],['onRetry',false],['onSkip',false]];

// feature: hookEvents/beforeRun hookEvents/afterRun hookEvents/beforeUser hookEvents/afterUser hookEvents/beforeIteration hookEvents/afterIteration hookEvents/beforeTransaction hookEvents/afterTransaction hookEvents/beforeLoop hookEvents/afterLoop hookEvents/beforeLoopItem hookEvents/afterLoopItem hookEvents/beforeBranch hookEvents/afterBranch hookEvents/beforeStep hookEvents/afterStep hookEvents/beforeRequest hookEvents/afterRequest hookEvents/beforeTool hookEvents/afterTool hookEvents/beforeDecision hookEvents/afterDecision hookEvents/beforeBrowser hookEvents/afterBrowser hookEvents/onFailure hookEvents/onCancel hookEvents/teardown hookEvents/beforeScenario hookEvents/afterScenario hookEvents/beforeWorker hookEvents/afterWorker hookEvents/beforeNavigation hookEvents/afterNavigation hookEvents/beforeInference hookEvents/afterInference hookEvents/onSkip hookEvents/onRetry hookEvents/beforeLoad hookEvents/afterLoad hookEvents/beforeValidate hookEvents/afterValidate hookEvents/beforeResolve hookEvents/afterResolve hookEvents/beforeCompile hookEvents/afterCompile hookEvents/beforeLine hookEvents/afterLine hookEvents/beforeQuestion hookEvents/afterQuestion hookEvents/beforeSession hookEvents/afterSession hookEvents/beforePage hookEvents/afterPage hookEvents/beforeSample hookEvents/afterSample hookEvents/beforeAggregate hookEvents/afterAggregate hookEvents/beforeReport hookEvents/afterReport hookEvents/beforeExport hookEvents/afterExport
for(const [event,closes] of rows)test('a plugin hook receives '+event+(closes?', also after cancellation':', but not after cancellation'),async()=>{
  const seen=[];
  const hooks=runner({only:{events:[event],run:call=>{seen.push([call.event,call.draining,call.scope.run?.id]);}}});
  for(const [other] of rows)await hooks.emit(other,live,{run:{id:'r1'}});
  assert.deepEqual(seen,[[event,closes,'r1']]);
  const late=hooks.emit(event,stopped);
  await (closes?late:assert.rejects(late,/stopped/));
  assert.equal(seen.length,closes?2:1);
  assert.throws(()=>runner({only:{events:[event+'s'],run(){}}}),/Hook probe:only must subscribe to known project events/);
});

// feature: pluginContributions/hooks
test('a hook option changes order, retries, time limit and what a failure does',async()=>{
  const calls=[];
  const call=(name,extra={})=>({events:['beforeRun'],run:({attempt})=>{calls.push(name+attempt);},...extra});
  await runner({b:call('b'),a:call('a'),late:call('late',{priority:5}),first:call('first',{priority:-1})}).emit('beforeRun',live);
  assert.deepEqual(calls.splice(0),['first1','a1','b1','late1']);

  const flaky=succeeds=>({events:['beforeRun'],run:({attempt})=>{calls.push(attempt);if(attempt<succeeds)throw Error('attempt '+attempt);}});
  await runner({flaky:{...flaky(3),retries:2}}).emit('beforeRun',live);
  assert.deepEqual(calls.splice(0),[1,2,3]);
  await assert.rejects(runner({flaky:{...flaky(3),retries:1}}).emit('beforeRun',live),/attempt 2/);
  const skipping=runner({flaky:{...flaky(9),onFailure:'skip'}});
  await skipping.emit('beforeRun',live);
  assert.deepEqual(skipping.skipped.map(({hook,event})=>[hook,event]),[['probe:flaky','beforeRun']]);
  await assert.rejects(runner({stuck:{events:['beforeRun'],run:()=>new Promise(()=>{}),timeoutMs:20}}).emit('beforeRun',live),
    /probe:stuck beforeRun did not finish within 20 ms/);

  for(const [bad,message] of [[{run:1},/requires run\(\)/],[{events:[]},/known project events/],[{retries:6},/retries must be an integer from 0 to 5/],
    [{timeoutMs:0},/timeoutMs must be a positive integer/],[{priority:'high'},/priority must be a number/],
    [{onFailure:'ignore'},/onFailure must be fail or skip/],[{permissions:['net']},/does not declare: net/]])
    assert.throws(()=>runner({bad:{events:['beforeRun'],run(){},...bad}}),message);
});
