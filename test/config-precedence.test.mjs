// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadConfig} from '../dist/config.js';
import {read} from '../scripts/features.mjs';

test('precedence: defaults, then files in order, then -o overrides',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'precedence-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await writeFile(join(cwd,'a.yaml'),'settings: {default-executor: first, check-interval: 1s}\n');
  await writeFile(join(cwd,'b.yaml'),'settings: {default-executor: second}\n');
  const load=(files,overrides)=>loadConfig(files,{cwd,overrides,env:{HOME:cwd},defaults:{settings:{'default-executor':'built-in'}}});
  assert.equal((await load([])).settings['default-executor'],'built-in');
  assert.equal((await load(['a.yaml'])).settings['default-executor'],'first');
  const both=await load(['a.yaml','b.yaml']);
  assert.equal(both.settings['default-executor'],'second');
  assert.equal(both.settings['check-interval'],'1s');
  assert.equal((await load(['a.yaml','b.yaml'],['settings.default-executor=third'])).settings['default-executor'],'third');
  assert.match(read('docs/internals.md'),/^## Precedence$/m);
});
