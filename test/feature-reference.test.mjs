// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertedResult,renderReference} from '../scripts/feature-reference.mjs';
import {read} from '../scripts/features.mjs';

const matrix=JSON.parse(read('docs/feature-matrix.json'));

test('docs/feature-reference.md lists every feature with the fixture and result its test asserts',()=>{
  const text=read('docs/feature-reference.md');
  assert.equal(text,renderReference(matrix),'run node scripts/feature-reference.mjs --write');
  for(const {features} of Object.values(matrix.areas))
    for(const name of Object.keys(features))assert.ok(text.includes('| `'+name+'` |'),name);
});

test('every feature has a fixture and an expected result read from its test',()=>{
  const rows=read('docs/feature-reference.md').split('\n').filter(line=>line.startsWith('| `'));
  assert.ok(rows.length>400,'the reference lists no features');
  assert.deepEqual(rows.filter(row=>/\| (gap|see the test file) \|/.test(row)),[]);
  assert.equal(assertedResult("// feature: a/b\nfor(const m of x)test(\n  m+' stops',()=>{});",'a/b'),'<m> stops');
});

test('negative control: a renamed test or a lost fixture changes the reference',()=>{
  assert.equal(assertedResult("// feature: a/b\ntest('it stops',()=>{});",'a/b'),'it stops');
  assert.equal(assertedResult("// feature: a/c\ntest('it stops',()=>{});",'a/b'),null);
  const mutated=structuredClone(matrix);
  mutated.areas.commands.features.run.test=null;
  assert.notEqual(renderReference(mutated),read('docs/feature-reference.md'));
});
