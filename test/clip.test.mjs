// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {clip} from '../dist/clip.js';

test('clip counts code points and never splits a surrogate pair',()=>{
  assert.equal(clip('abc',5),'abc');
  assert.equal(clip('abcdef',3),'abc');
  const text='a'.repeat(127)+'😀'+'b';
  assert.equal(clip(text,128),'a'.repeat(127)+'😀');
  assert.equal(clip('😀'.repeat(3),2),'😀😀');
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(clip(text,128)));
});
