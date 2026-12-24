// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveFlows} from '../dist/journey/flows.js';
import {runtimeAction} from '../dist/journey/twin.js';

test('runtime prompts in scalar and explicit syntax keep the same default permission',()=>{
  for(const instruction of ['Click sign in','Tap checkout','Type name','Fill address','Read total','Select account']){
    for(const source of [instruction,{ai:instruction},{ai:{instruction}}]){
      const {steps}=resolveFlows([source],process.cwd(),{mode:'runtime'});
      assert.equal(steps[0].ai.action,'assert');
    }
  }
  assert.throws(()=>runtimeAction({instruction:'Type name',input:'private'},'step'),/Set action: type/);
  assert.throws(()=>runtimeAction({instruction:'Type name',action:'type'},'step'),/requires a string input/);
  assert.equal(runtimeAction({instruction:'Type name',action:'type',input:'private'},'step'),'type');
  assert.equal(runtimeAction({instruction:'Click sign in',action:'act'},'step'),'act');
});

test('a pinned workspace retains historical Click lines without granting new scalar syntax a click',()=>{
  const use='maxoperf://team@1/flows/checkout.yaml';
  const content=JSON.stringify({steps:[{ai:'Click Continue'},'Click Continue']});
  const result=resolveFlows([{use,mode:'runtime'}],process.cwd(),{read:key=>key===use?content:undefined});
  assert.deepEqual(result.steps.map(step=>step.ai.action),['act','assert']);
});
