// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveWithFallback} from '../dist/journey/heal.js';

// covers: run-level --frozen never enters rungs 3-4 (zero provider calls)
test('frozen policy never calls narrow or full rungs and fails loud',async()=>{
  let calls=0;
  const rung=async()=>{calls++;return {element:'x',to:{},confidence:1,reason:'r'}};
  await assert.rejects(resolveWithFallback({targets:[{by:'testId',value:'a'}],pinned:async()=>undefined,narrow:rung,full:rung},
    {frozen:true,heal:{maxAttempts:2,confidence:0.5,reviewDiff:true}},{isAssert:false,fail:m=>new Error('shop step: '+m)}),/\(frozen\)/);
  assert.equal(calls,0);
});
