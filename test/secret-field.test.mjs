// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {secretFits} from '../dist/journey/secret-field.js';

const fits=(words,name,sentence,hidden=false)=>secretFits({hidden,words},'${secret.'+name+'}',sentence);

test('a secret goes into a field for it, by the name of the secret or of the field',()=>{
  assert.equal(fits('pw','ANY','Type ${secret.ANY} into the box',true),true,'a password field takes every secret');
  assert.equal(fits('email Email','LOGIN_EMAIL','Type ${secret.LOGIN_EMAIL} into the box'),true);
  assert.equal(fits('card Card','CARD','copy ${secret.CARD} into Card'),true);
  assert.equal(fits('search Search','CARD','copy ${secret.CARD} there'),false);
  assert.equal(fits('nick Nickname','PASS','Type ${secret.PASS}'),false);
});
test('a secret goes into a field that the sentence names, but not into a public one',()=>{
  assert.equal(fits('email Email','first','Type ${secret.first} into the Email field'),true);
  assert.equal(fits('nick Nickname','first','Type ${secret.first} into the Email field and click Nickname'),false);
  assert.equal(fits('comment Comment','first','Type ${secret.first} into the Comment field'),false);
  assert.equal(fits('user Field','first','Type ${secret.first} into the Email field'),false,'the word field names nothing');
});
test('the first of two secrets of a sign-in is the user',()=>{
  const line='Log in with ${secret.first} and ${secret.second}';
  assert.equal(fits('user Username','first',line),true);
  assert.equal(fits('user Username','second',line),false);
});
