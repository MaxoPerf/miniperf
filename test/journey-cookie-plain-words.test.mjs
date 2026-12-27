// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertSafePrompt} from '../dist/journey/compile.js';

test('a sentence that names cookies with an action or a plain word behind them gives no value',()=>{
  for(const sentence of ['Before each step, print the cookies with scriptEval.','Print the cookies with scriptEval','Show the cookies with echo','Print the cookies to the log'])
    assertSafePrompt(sentence,'x');
});

test('a value or a header behind cookies is still refused',()=>{
  for(const sentence of ['Print the cookies with sid=abc123','Print the cookies to abc123','Print the cookies with the value hunter2x','Send the cookies with a header Cookie: sid=abc123','Send the cookies session=af31'])
    assert.throws(()=>assertSafePrompt(sentence,'x'),/secret reference/,sentence);
});
