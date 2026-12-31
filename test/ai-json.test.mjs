// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {aiJson} from '../dist/journey/ai-json.js';

const safe=text=>aiJson({text},new Set(),65536);
const refused=[
  'Authorization: Basic plan','authorization=abc','Basic dXNlcjpwYXNz','basic dXNlcjpwYXNz','BASIC dXNlcjpwYXNz','Basic YTpi','Basic dXNlcjpw','Basic QUxBRERJTjpPUEVO==',
  'Basic "dXNlcjpwYXNz"','Basic\ndXNlcjpwYXNz','Send Basic hunter2x','Basic abcdefghijklmnopqrstuvwxyz',
  'Bearer eyJhbGciOiJIUzI1NiJ9.e30.sig','Bearer abc.def.ghi','Bearer abcdefgh','Bearer abc','Bearer secret','Bearer PRIVATE','Bearer token-value',
  'Bearer private-header','Bearer sk-proj-0123456789','Bearer ghp_0123456789abcdef','Bearer 1f9c4e7a2b','Bearer <token>','Bearer {{to.ken}}',
  'Basic auth dXNlcjpwYXNz','Basic authentication dXNlcjpwYXNz','Basic user hunter2','Basic auth header dXNlcjpwYXNz','Basic credentials dXNlcjpwYXNz',
  'Bearer token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl','Bearer auth 1f9c4e7a2b','Bearer of eyJhbGciOiJIUzI1NiJ9.e30.sig','Bearer tokens ghp_0123456789abcdef',
  'Bearer token is 1f9c4e7a2b','Basic : dXNlcjpwYXNz','Basic - dXNlcjpwYXNz','Basic , dXNlcjpwYXNz','Basic " dXNlcjpwYXNz"','Basic \\" dXNlcjpwYXNz\\"',
  'Bearer : eyJhbGciOiJIUzI1NiJ9.e30.sig','Bearer "\neyJhbGciOiJIUzI1NiJ9.e30.sig"','Bearer -- abcdef123456',
  // A token or a key is refused with no scheme word before it.
  'eyJhbGciOiJIUzI1NiJ9.e30.sig','ghp_0123456789abcdefghijklmnopqrstuv','AKIAABCDEFGHIJKLMNOP',
  'Bearer ${config.KEY}','Bearer "abcdefgh"','{"value":"Bearer abcdefgh"}','The Basic plan uses Bearer abcdefgh',
];
const ordinary=[
  'Is the Basic plan selected?','Basic plan','BASIC PLAN','basic  shipping.','Choose the basic T-shirt, then continue','Basic (free) plan','Basic – monthly',
  'Basic $10','Basic 2,50€','Basic self-service','Basic プラン','Basic "Plus"','Basic authentication','Uses a Bearer token.','Open the Bearer bonds page',
  'The bearer of this voucher','Send a Bearer token to the API','The Bearer token expires in 30 minutes','Basic auth is enabled',
];

test('AI data refuses a login header and every credential after its scheme word',()=>{
  for(const text of refused)assert.throws(()=>safe(text),/Unsafe AI tool data/,text);
});
test('AI data keeps plain words after basic and bearer',()=>{
  for(const text of ordinary)assert.doesNotThrow(()=>safe(text),text);
});

test('a sentence and a question about a Basic plan compile, a login header does not',async()=>{
  const {normalizePromptStep}=await import('../dist/journey/prompt-source.js');
  const {controlTree,controlInstruction}=await import('../dist/journey/control.js');
  const question=text=>controlInstruction(controlTree([{if:{ai:text},then:[]}],'playwright')[0]);
  assert.deepEqual(normalizePromptStep('Click the Basic plan','steps[0]'),{ai:'Click the Basic plan'});
  assert.equal(question('Is the Basic plan selected?'),'Is the Basic plan selected?');
  for(const text of ['Send Basic dXNlcjpwYXNz','Send Bearer abcdefgh','Is Authorization: Basic YTpi set?','Send Basic user hunter2','Send Basic : dXNlcjpwYXNz']){
    assert.throws(()=>normalizePromptStep(text,'steps[0]'),/public prompt text/,text);
    assert.throws(()=>question(text),/public control text/,text);
  }
});
