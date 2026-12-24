// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {estimateRuntime,aiAccount,sharedBudget} from '../dist/journey/decision-budget.js';

const plan=(over={},steps=[{ai:{mode:'runtime'}}])=>({steps,concurrency:12,browsers:['chrome'],pacing:{iterations:3},executor:'journey',scenario:{},loopFiles:undefined,...over});
const sampled=sampling=>plan({scenario:{runtimeAi:{sampling}}});

test('cohort sampling reports a sampled estimate below the raw estimate',()=>{
  const e=estimateRuntime(sampled({strategy:'cohort',users:2}));
  assert.equal(e.initialDecisions,36);
  assert.equal(e.sampledDecisions,6);
  assert.ok(e.sampledDecisions<e.initialDecisions);
});

test('iterationsEvery samples ceil(iterations/n) per user',()=>{
  assert.equal(estimateRuntime(sampled({strategy:'iterationsEvery',iterationsEvery:2})).sampledDecisions,24);
});

test('no sampling leaves the estimate exactly as before',()=>{
  const e=estimateRuntime(plan());
  assert.deepEqual(Object.keys(e),['perIteration','initialDecisions','decisionsPerStep','peakDemand']);
});

test('unknown size propagates null through the sampled estimate',()=>{
  const e=estimateRuntime(plan({scenario:{runtimeAi:{sampling:{strategy:'cohort',users:2}}}},[{'for-each':'${rows}',steps:[{ai:{mode:'runtime'}}]}]));
  assert.equal(e.initialDecisions,null);
  assert.equal(e.sampledDecisions,null);
});

test('aiAccount folds receipts and the budget into one summary',()=>{
  const budget={remaining:30};
  const account=aiAccount(budget);
  account.add({outcome:'passed',decisions:1,aiMs:40});
  account.add({outcome:'assertion_failed',decisions:2,aiMs:60,deduplicated:true});
  account.add({outcome:'skipped',reasonCode:'RUNTIME_AI_SAMPLED_OUT',decisions:0,aiMs:0});
  budget.remaining=27;
  assert.deepEqual(account.summary(),{
    aiDecisions:{count:3,sampled:2,sampledOut:1,latency:100,cost:0,outcomes:{passed:1,assertion_failed:1,skipped:1}},
    budget:{limit:30,spent:3,exhausted:false}});
  assert.equal(sharedBudget([estimateRuntime(plan())]).decisionsPerRun,30);
});
