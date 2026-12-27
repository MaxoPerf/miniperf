// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkProject} from '../dist/journey/engine.js';
import {parseProject} from '../dist/journey/project.js';

const journey=(top,step='')=>`${top}execution:
  - scenario: buy
scenarios:
  buy:${step}
    steps:
    - request: {url: "http://a.test/"}
`;
const check=yaml=>checkProject(parseProject(yaml,join(tmpdir(),'buy.yaml')),{workers:1,trustTools:true,evaluator:false});

test('a journey that lists engine plugins reports the plugins permission',()=>{
  assert.deepEqual(check(journey('plugins: [./plugins/burst.mjs]\n')).permissions,['plugins']);
});

test('a journey that only names a plugin part reports the plugins permission',()=>{
  assert.deepEqual(check(journey('','\n    transport: {plugin: "burst:t"}')).permissions,['plugins']);
});

test('a plain journey reports no plugins permission',()=>{
  assert.deepEqual(check(journey('')).permissions,[]);
});

test('the plugins permission does not change what the evidence check decides',()=>{
  const plain=check(journey('')).journeyEvidenceEligible;
  assert.equal(plain,true);
  // Listing a plugin that no step uses leaves the check as it was; naming a request part turns it off, as before.
  assert.equal(check(journey('plugins: [./plugins/burst.mjs]\n')).journeyEvidenceEligible,true);
  assert.equal(check(journey('','\n    transport: {plugin: "burst:t"}')).journeyEvidenceEligible,false);
});
