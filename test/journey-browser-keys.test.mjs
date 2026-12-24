// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkBrowserKeys,InvalidStepAction} from '../dist/journey/project.js';

test('misspelt browser step keys fail with an actionable diagnostic; known keys pass',()=>{
  assert.throws(()=>checkBrowserKeys({action:'click',target:'#a',ignorCase:true},'s'),e=>e instanceof InvalidStepAction&&/ignorCase/.test(e.message));
  assert.throws(()=>checkBrowserKeys({click:{target:'#a',tagret:'x'}},'s'),/tagret/);
  assert.throws(()=>checkBrowserKeys({click:'#a',frobnicate:1},'s'),/frobnicate/);
  assert.doesNotThrow(()=>checkBrowserKeys({action:'click',target:'#a',ignoreCase:true,id:'x',save:'v'},'s'));
  assert.doesNotThrow(()=>checkBrowserKeys({click:{target:'#a',timeout:'1s'},label:'L'},'s'));
});

import {parseProject} from '../dist/journey/project.js';
import {checkProject} from '../dist/journey/engine.js';
const run=step=>checkProject(parseProject('version: 1\nname: t\nscenarios:\n  s:\n    steps:\n      - '+step+'\n','p.yaml'),{workers:1});
test('checkProject rejects a misspelt modifier before any traffic and accepts the correct one',()=>{
  assert.throws(()=>run('click: "#a"\n        ignorCase: true'),/Unsupported option ignorCase/);
  assert.throws(()=>run('action: click\n        target: "#a"\n        tagret: x'),/Unsupported option tagret/);
  assert.doesNotThrow(()=>run('action: click\n        target: "#a"\n        ignoreCase: true'));
});
