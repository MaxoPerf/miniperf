import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizePromptStep as normalize} from '../dist/journey/prompt-source.js';

test('normalizes prose without changing its content',()=>{
  for(const text of ['Click the sign in button', 'Verify café’s status: ready #1\n', 'Enter ${user.name} in the field', 'Click "Save & continue"!', 'Verify café\n  is ready'])
    assert.deepEqual(normalize(text,'steps[0]'),{ai:text});
  for(const key of ['if','switch','decide','waitFor','while','until']) {
    const text='Is the order confirmed';
    assert.deepEqual(normalize({[key]:text},'step'),{[key]:{ai:text}});
  }
});
test('preserves native expressions, selectors, opaque data, and malformed operators',()=>{
  for(const text of ['status == "confirmed"','status >','status ====', '#submit', '#foo?', 'ready?', 'https://example.com','${status}'])
    assert.deepEqual(normalize({if:text},'step'),{if:text});
  const row={request:{body:{if:'Is it ready?',ai:'Click here'}}};
  assert.equal(normalize(row,'step'),row);
});
test('moves control options and rejects credentials',()=>{
  assert.deepEqual(normalize({decide:'Which status is shown?',choices:['yes','no'],save:'result'},'step'),{decide:{ai:'Which status is shown?',choices:['yes','no']},save:'result'});
  assert.deepEqual(normalize({waitFor:'Is it ready?',timeout:'5s',maxAttempts:2},'step'),{waitFor:{ai:'Is it ready?',timeout:'5s',maxAttempts:2}});
  assert.throws(()=>normalize('Enter password=abc into the form','step'),/public prompt/);
});

test('natural assertions become explicit AI assertions',()=>{
  assert.deepEqual(normalize({assert:'Is the order confirmed?'},'step'),{ai:{instruction:'Is the order confirmed?',action:'assert'}});
  assert.deepEqual(normalize({assert:'status == 200'},'step'),{assert:'status == 200'});
});

test('recognizes conventional and unambiguous multilingual instructions',()=>{
  for(const text of ['Log in to the account', 'Sign in as the customer', 'Add the item to the cart', 'Remove the item from the cart', 'Search for shoes', 'Download the receipt', 'Return to the home page', 'Tap the menu', 'Close the dialog', 'Dismiss the notice', 'Follow the link', 'Extract the order number', 'Generate a report', 'Cliquez sur le bouton', 'Haga clic en el botón'])
    assert.deepEqual(normalize(text,'step'),{ai:text});
  for(const text of ['Order is confirmed?', 'Is the order confirmed'])
    assert.deepEqual(normalize({assert:text},'step'),{ai:{instruction:text,action:'assert'}});
  for(const text of ['Tap #submit', 'Remove .item', 'Search for [invalid', 'Click the button ==', 'Click ${broken']) {
    if(text.includes('${broken')) assert.throws(()=>normalize(text,'step'),/invalid interpolation/);
    else assert.equal(normalize(text,'step'),text);
  }
});
