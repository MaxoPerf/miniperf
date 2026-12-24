// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseProject} from '../dist/journey/project.js';

const project=step=>'version: 1\nname: t\nscenarios:\n  s:\n    steps:\n      - '+step+'\n';

test('an unknown action name is rejected before any traffic with an actionable diagnostic',()=>{
  for(const step of ['action: frobnicate\n        target: x','frobnicate: x','action: 7'])
    assert.throws(()=>parseProject(project(step),'p.yaml'),/Expected exactly one step action in s/,step);
});

test('two actions in one step are rejected with the conflicting line',()=>{
  assert.throws(()=>parseProject(project('go: http://127.0.0.1:1\n        click: "#a"'),'p.yaml'),/click conflicts with go/);
});

test('a step with no action key is rejected and known browser actions still parse',()=>{
  assert.throws(()=>parseProject(project('target: "#a"'),'p.yaml'),/Expected exactly one step action/);
  assert.doesNotThrow(()=>parseProject(project('action: click\n        target: "#a"'),'p.yaml'));
  assert.doesNotThrow(()=>parseProject(project('click: "#a"'),'p.yaml'));
});
