import {Socket} from 'node:net';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parse} from 'yaml';
import {importAIInstructions, importAIEditorLines} from '../dist/journey/import-ai.js';

test('explicit runtime If imports as a question while native If remains deterministic', () => {
  const source = '@runtime If the cookie banner is visible:\n  Click accept\nOtherwise:\n  Click continue\nIf loop.first:\n  Click start';
  const steps = parse(importAIInstructions(source).yaml).scenarios.main.steps;
  assert.deepEqual(steps[0].if, {ai:'the cookie banner is visible'});
  assert.equal(steps[0].else.length, 1);
  assert.equal(steps[1].if, 'loop.first');
  assert.throws(() => importAIInstructions('If the cookie banner is visible:\n  Click accept'), /line 1/);
  const rows = importAIEditorLines([{lineId:'a',text:'If the cookie banner is visible:',executionMode:'runtime'}, {lineId:'b',text:'Click accept',depth:1}]);
  assert.deepEqual(parse(rows.yaml).scenarios.main.steps[0].steps[0].if, {ai:'the cookie banner is visible'});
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
  for(const outer of [parse(imported.yaml).scenarios.main.steps[0],parse(rows.yaml).scenarios.main.steps[0].steps[0]]){
    assert.equal(outer.if,'IsFirst');
    assert.deepEqual(outer.then[0].if,{ai:'the cookie banner is visible'});
    assert.equal(outer.then[0].else[0].ai.instruction,'Click continue');
  }
  assert.throws(()=>importAIInstructions(source.replace('@runtime ','')),/line 2/);
  assert.deepEqual([fetch.mock.callCount(),connect.mock.callCount()],[0,0]);
});

test('runtime prose accepts possessives and contractions outside quoted colons',()=>{
  assert.deepEqual(parse(importAIInstructions("@runtime If the item isn't available:\n  Click accept").yaml).scenarios.main.steps[0].if,{ai:"the item isn't available"});
  const question="the customer's item isn't marked 'don't buy: reserved'";
  const steps=parse(importAIInstructions('@runtime If '+question+': Click accept').yaml).scenarios.main.steps;
  assert.deepEqual(steps[0].if,{ai:question});
  assert.equal(steps[0].then[0].ai.instruction,'Click accept');
  const native=parse(importAIInstructions("If label == 'Sale: today': Click accept").yaml).scenarios.main.steps[0];
  assert.equal(native.if,"label == 'Sale: today'");
  assert.throws(()=>importAIInstructions("If the item isn't available:\n  Click accept"),/native boolean/);
});
