// tier: integration
import {Socket} from 'node:net';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parse} from 'yaml';
import {importAIInstructions, importAIEditorLines} from '../dist/journey/import-ai.js';
import {parseProject} from '../dist/journey/project.js';

test('explicit runtime If imports as a question while native If remains deterministic', () => {
  const source = '@runtime If the cookie banner is visible:\n  Click accept\nOtherwise:\n  Click continue\nIf loop.first:\n  Click start';
  const steps = parse(importAIInstructions(source).yaml).scenarios.main.steps[0].steps;
  assert.deepEqual(steps[0].if, {ai:'the cookie banner is visible',mode:'runtime'});
  assert.equal(steps[0].else.length, 1);
  assert.equal(steps[1].if, 'loop.first');
  const implicit = importAIInstructions('If the cookie banner is visible:\n  Click accept');
  assert.deepEqual(parse(implicit.yaml).scenarios.main.steps[0].steps[0].if,{ai:'the cookie banner is visible'});
  assert.throws(() => importAIInstructions('If banner visible:\n  Click accept'), /line 1/);
  const rows = importAIEditorLines([{lineId:'a',text:'If the cookie banner is visible:',executionMode:'runtime'}, {lineId:'b',text:'Click accept',depth:1}]);
  assert.deepEqual(parse(rows.yaml).scenarios.main.steps[0].steps[0].if, {ai:'the cookie banner is visible',mode:'runtime'});
});

test('runtime If rejects dynamic questions and unsupported modes', () => {
  assert.throws(() => importAIInstructions('@runtime If ${secret}:\n  Click accept'), /line 1/);
  assert.throws(() => importAIInstructions('@compiled If loop.first:\n  Click accept'), /line 1/);
});

test('nested Otherwise keeps source IDs and variable casing without a network connection',t=>{
  const fetch=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected fetch');});
  const connect=t.mock.method(Socket.prototype,'connect',()=>{throw Error('unexpected connection');});
  const source='If IsFirst:\n  @runtime If the cookie banner is visible:\n    Click accept\n  Otherwise:\n    Click continue';
  const imported=importAIInstructions(source);
  const rows=importAIEditorLines([
    {lineId:'outer',text:'If IsFirst:'},
    {lineId:'cookie',depth:1,executionMode:'runtime',text:'If the cookie banner is visible:'},
    {lineId:'accept',depth:2,text:'Click accept'},
    {lineId:'separator',depth:1,text:'Otherwise:'},
    {lineId:'continue',depth:2,text:'Click continue'}
  ]);
  assert.deepEqual(rows.separators,[{line:4,id:'separator',parentId:'cookie'}]);
  for(const outer of [parse(imported.yaml).scenarios.main.steps[0].steps[0],parse(rows.yaml).scenarios.main.steps[0].steps[0]]){
    assert.equal(outer.if,'IsFirst');
    assert.deepEqual(outer.then[0].if,{ai:'the cookie banner is visible',mode:'runtime'});
    assert.equal(outer.then[0].else[0].ai.instruction,'Click continue');
  }
  assert.throws(()=>importAIInstructions(source.replace('@runtime If the cookie banner is visible','If banner visible')),/line 2/);
  assert.deepEqual([fetch.mock.callCount(),connect.mock.callCount()],[0,0]);
});

test('runtime prose accepts possessives and contractions outside quoted colons',()=>{
  assert.deepEqual(parse(importAIInstructions("@runtime If the item isn't available:\n  Click accept").yaml).scenarios.main.steps[0].steps[0].if,{ai:"the item isn't available",mode:"runtime"});
  const question="the customer's item isn't marked 'don't buy: reserved'";
  const steps=parse(importAIInstructions('@runtime If '+question+': Click accept').yaml).scenarios.main.steps[0].steps;
  assert.deepEqual(steps[0].if,{ai:question,mode:'runtime'});
  assert.equal(steps[0].then[0].ai.instruction,'Click accept');
  const native=parse(importAIInstructions("If label == 'Sale: today': Click accept").yaml).scenarios.main.steps[0].steps[0];
  assert.equal(native.if,"label == 'Sale: today'");
  assert.deepEqual(parse(importAIInstructions("If the item isn't available:\n  Click accept").yaml).scenarios.main.steps[0].steps[0].if,{ai:"the item isn't available"});
  assert.throws(()=>importAIInstructions('If the item is:\n  Click accept'),/native boolean/);
});

for(const prefix of ['', 'auto', 'runtime', 'compiled', 'compile-on-run', 'onrun']) {
  test('text and editor preserve '+(prefix||'inherited mode')+' on If, actions and Use',()=>{
    const mode=prefix==='onrun'?'compile-on-run':prefix;
    const label=prefix?'@'+prefix+' ':'';
    const question='Is the order marked “Prêt: #1”?';
    const guidance=['Inspect the label','Ignore the footer'];
    const rows=['If '+question+':','Verify receipt','Use Checkout'].map((text,index)=>({
      lineId:'row'+index,text,depth:index===1?1:0,...(prefix?{executionMode:prefix}:{}),...(index?{}:{guidance})
    }));
    const raw=rows.map(({text,depth})=>'  '.repeat(depth)+label+text).join('\n');
    const imported=parse(importAIInstructions(raw).yaml).scenarios.main.steps[0].steps;
    const editor=parse(importAIEditorLines(rows).yaml).scenarios.main.steps[0].steps;
    for(const [gate,call] of [imported,editor]){
      assert.deepEqual(gate.if,{ai:question,...(mode?{mode}:{})});
      assert.equal(gate.then[0].ai.instruction,'Verify receipt');
      assert.equal(gate.then[0].ai.mode,mode||undefined);
      assert.equal(call.use,'Checkout');
      assert.equal(call.mode,mode||undefined);
    }
    assert.deepEqual(editor[0].directives,guidance);
    const plan=parseProject(importAIEditorLines(rows.slice(0,2)).yaml,'review.yaml').plans[0];
    assert.equal(plan.controls[0].question,question);
    assert.deepEqual(plan.controls[0].guidance,guidance);
    assert.equal(plan.controls[0].mode,mode||undefined);
    assert.equal(plan.controls[0].modeSource,mode?'ai':undefined);
    assert.equal(plan.resolution[0].mode,mode||'auto');
    assert.equal(plan.resolution[0].modeSource,mode?'ai':'default');
  });
}

test('ambiguous and malformed conditions fail locally before script conversion',()=>{
  for(const text of ['If status ==','@runtime If status ==','@auto If status == 200','@runtime If loop.first',
    'If Is run() ready?','@compiled If Is run() ready?','@onrun If Is the ${status} ready?',
    'While Is it ready?', 'Repeat until Is it ready?', 'Switch Which state?', 'Decide Which state?', 'WaitFor Is it ready?',
    'Until Is it ready?', '@compiled @runtime If Is it ready?', '@runtime If token=DUMMY', 'Verify run()', 'Verify `state`']) {
    assert.throws(()=>importAIInstructions(text+':\n  Click Pay'),error=>/line 1:/.test(error.message)&&!error.message.includes('DUMMY'),text);
  }
  assert.throws(()=>importAIEditorLines([{lineId:'a',text:'@runtime Verify receipt',executionMode:'compiled'}]),/line 1/);
});

// Bug: Select and Scroll were silently imported as runtime clicks.
// Fix: preserve the established runtime verbs, refusing any other effect.
test('runtime import never substitutes click for another operation',()=>{
  for(const text of ['Select a language','Scroll down','Type text','Press Escape','Open a page']) {
    for(const run of [()=>importAIInstructions('@runtime '+text),()=>importAIEditorLines([{lineId:'a',text,executionMode:'runtime'}])])
      assert.throws(run,/line 1:.*YAML/,text);
  }
  for(const [text,action] of [['Tap Buy','act'],['Click Buy','act'],['Check availability','assert'],['Is the order confirmed?','assert']]){
    assert.deepEqual(parse(importAIInstructions('@runtime '+text).yaml).scenarios.main.steps[0].steps[0].ai,{instruction:text,mode:'runtime',action});
  }
});

test('inline code fragments require explicit source, including under a nested If',()=>{
  for(const text of ['Verify run()','Verify `state`','Visit javascript:run()','Open data:text/plain,value','Verify status ===','Verify {broken}','Verify [broken','Click ${broken','Type ${broken into the field']){
    assert.throws(()=>importAIInstructions('If ready:\n  '+text),/line 2:/,text);
    assert.throws(()=>importAIEditorLines([{lineId:'a',text}]),/line 1:/,text);
  }
  for(const text of ['Verify "run()"','Click #open','Type data:code into the discount code field','Enter ${user.name} in the field'])
    assert.equal(parse(importAIInstructions(text).yaml).scenarios.main.steps[0].steps[0].ai.instruction,text);
});

test('declarative If keeps literal one-time codes away from the compiler',()=>{
  assert.throws(()=>importAIInstructions('If the one-time code field is shown:\n  Type 123456 into the one-time code field'),error=>/line 2:.*secret/.test(error.message)&&!error.message.includes('123456'));
});

test('explicit modes never turn malformed operators or credential fragments into questions',()=>{
  for(const text of ['status &&','count |','Is (broken?', 'password foo', "the customer's status && isn't known"]) {
    assert.throws(()=>importAIInstructions('@runtime If '+text+': Click Buy'),/line 1:/,text);
  }
});
