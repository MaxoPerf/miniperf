// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formMasks} from '../dist/journey/form-masks.js';

const field=(input,css='#field')=>({ai:{action:'type',runtimeOperation:'type',runtimeArguments:{css},input}});
test('collects literal runtime form inputs across plans and nested flow branches',()=>{
  const plans=[{steps:[{transaction:'checkout',steps:[field('alpha'),{if:true,then:[field('bravo')],else:[{repeat:2,do:[field('charlie')]}]}]}]},
    {steps:[field('alpha'),{ai:{action:'type',runtimeOperation:'type',input:'ignored'}}]}];
  assert.deepEqual(formMasks(plans),['alpha','bravo','charlie']);
  assert.throws(()=>formMasks([{steps:[{if:true,then:[field('abc')]}]}]),/at least four/);
});
