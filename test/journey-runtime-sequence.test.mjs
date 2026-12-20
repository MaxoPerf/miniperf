import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveFlows} from '../dist/journey/flows.js';

test('runtime sequences lower in order with separate identities and local input',()=>{
  const {steps,resolution}=resolveFlows([{id:'checkout',ai:{mode:'runtime',instruction:'Complete checkout',action:['click','type','assert-text'],input:'Ada'}}],process.cwd());
  assert.deepEqual(steps.map(step=>[step.id,step.ai.action,step.ai.runtimeOperation,step.ai.input]),[
    ['checkout-1','act','click',undefined],['checkout-2','type','type','Ada'],['checkout-3','assert','assertText',undefined]
  ]);
  assert.deepEqual(resolution.map(row=>row.id),['checkout-1','checkout-2','checkout-3']);
});

test('runtime sequences reject ambiguous effects and forged metadata',()=>{
  const make=ai=>()=>resolveFlows([{ai:{mode:'runtime',instruction:'Complete checkout',...ai}}],process.cwd());
  for(const ai of [{action:['click','go']},{action:['type']},{action:['click'],input:'Ada'},
    {action:['type','type'],input:'Ada'},{action:['click'],tools:['reserve']},
    {action:'act',runtimeOperation:'click'}]) assert.throws(make(ai));
});

test('a live sequence cannot duplicate source hooks or combine form and script effects',()=>{
  const ai={mode:'runtime',instruction:'Complete checkout',action:['click']};
  for(const key of ['formInputs','data','compiled','allow','tools'])
    assert.throws(()=>resolveFlows([{ai:{...ai,[key]:{}}}],process.cwd()),/action sequence/);
  for(const fields of [{hooks:{}},{save:'answer'},{id:''}])
    assert.throws(()=>resolveFlows([{ai,...fields}],process.cwd()),/action sequence/);
  for(const action of [['scriptEval'],['request'],Array(41).fill('click')])
    assert.throws(()=>resolveFlows([{ai:{...ai,action}}],process.cwd()),/action sequence/);
});

test('navigation, key and wait arguments remain local and validated',()=>{
  const ai={mode:'runtime',instruction:'Open the form and wait',action:[{go:{url:'https://example.com/form'}},{press:{key:'Enter'}},{wait:{timeout:'2s'}}]};
  const {steps}=resolveFlows([{id:'form',ai}],process.cwd());
  assert.deepEqual(steps.map(step=>[step.ai.action,step.ai.runtimeOperation,step.ai.runtimeArguments]),[
    ['act','go',{url:'https://example.com/form'}],['act','press',{key:'Enter'}],['act','wait',{timeout:'2s'}]
  ]);
  for(const entry of [{go:{url:'https://u:p@example.com'}},{go:{url:'javascript:alert(1)'}},{press:{key:''}},{wait:{timeout:'0s'}},{wait:{timeout:'2s',other:true}}])
    assert.throws(()=>resolveFlows([{ai:{...ai,action:[entry]}}],process.cwd()));
});
