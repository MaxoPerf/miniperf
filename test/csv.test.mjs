// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseCsvRows} from '../dist/csv.js';

test('a final record that is a single quoted empty cell is kept',()=>{
  assert.deepEqual(parseCsvRows('""',true,'dataset'),[['']]);
  assert.deepEqual(parseCsvRows('a\n""',true,'dataset'),[['a'],['']]);
  assert.deepEqual(parseCsvRows('a\n""\n',true,'dataset'),[['a'],['']]);
  assert.deepEqual(parseCsvRows('',true,'dataset'),[]);
  assert.deepEqual(parseCsvRows('a\n',true,'dataset'),[['a']]);
});
