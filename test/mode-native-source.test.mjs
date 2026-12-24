// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {parse,stringify} from 'yaml';
import {expandNativeApi} from '../dist/journey/api-native-flows.js';

const request={request:{url:'https://example.test',method:'GET'}};
const project=(steps,extra={})=>stringify({version:1,execution:[{executor:'http',scenario:'x'}],scenarios:{x:{steps}},...extra});
test('native expansion binds shorthand and explicit control settings without treating them as actions',t=>{
  const root=mkdtempSync(join(tmpdir(),'native-mode-')); t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'flows'));
  writeFileSync(join(root,'flows/check.yaml'),stringify({steps:[request,{decide:'Is the order confirmed?',save:'ready',mode:'compiled',directives:['Use status']}]}));
  const yaml=expandNativeApi(project([request,{use:'check',mode:'auto'},request,{if:'Is the order confirmed?',mode:'runtime',then:[]}]),root).yaml;
  const steps=parse(yaml).scenarios.x.steps;
  assert.equal(steps[2].decide.mode,'compiled');
  assert.deepEqual(steps[2].decide.directives,['Use status']);
  assert.equal(steps[4].if.mode,'runtime');
  assert.equal(steps[4].if.ai,'Is the order confirmed?');
  assert.throws(()=>expandNativeApi(project([request,{decide:{ai:'Ready?',mode:'bogus'},save:'ready'}]),root),/mode/i);
});
test('project mode reaches nested controls',()=>{
  const steps=parse(expandNativeApi(project([request,{if:'Is it ready?',then:[request,{decide:{ai:'Ready?'},save:'ready'}]}],{ai:{mode:'compile-on-run'}}),'.').yaml).scenarios.x.steps;
  assert.equal(steps[1].if.mode,'compile-on-run');
  assert.equal(steps[1].then[1].decide.mode,'compile-on-run');
});
