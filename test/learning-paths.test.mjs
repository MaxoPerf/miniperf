// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {read} from '../scripts/features.mjs';

const paths=JSON.parse(read('docs/learning-paths.json'));
// Topics TASK-1949 requires a path for. A topic leaves this list only by being a path or a stated gap.
const required=['install','offline-setup','update','first-anonymous-run','one-file-and-multi-file-projects','cli',
  'keyboard-accessible-tui','ide','recording','debugging','watch-mode','replay','ci-json-and-exit-codes','legacy-import','profiles','filtered-percentiles','ldjson-replay','failed-exchange-diagnosis','case-isolation','local-vs-cloud-timing','contributor-internals',
  ...['source-and-locks','incremental-compilation','answers','pinning','visual-steps','runtime-modes','page-maps','nested-flows','directives','guest-limits',
    'privacy','provider-selection','installed-agents','vision','tool-calling','recover-stale-lock','recover-uncertain-action','recover-missing-capability','recover-quota'].map(name=>'ai-'+name)];

test('every required learning topic is taught in a real document or listed as a gap',()=>{
  for(const topic of required)
    assert.ok(paths.paths[topic]||paths.gaps[topic],topic+' needs a path or a stated gap');
  for(const topic of Object.keys(paths.gaps))assert.ok(!paths.paths[topic],topic+' is both a path and a gap');
});

test('each path names text that its document contains',()=>{
  for(const [topic,{level,doc,heading,text}] of Object.entries(paths.paths)){
    assert.ok(['beginner','intermediate','advanced'].includes(level),topic+' level');
    assert.ok(existsSync(new URL('../'+doc,import.meta.url)),topic+': '+doc+' is missing');
    const body=read(doc);
    if(heading)assert.match(body,new RegExp('^#{2,4} '+heading.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\s*$','m'),topic+': heading');
    else assert.ok(body.includes(text),topic+': text "'+text+'" not in '+doc);
  }
});

test('each walkthrough proof is a test file that npm test runs',()=>{
  for(const [topic,{proof=[]}] of Object.entries(paths.paths))for(const file of proof){
    assert.match(file,/^test\/[\w-]+\.test\.mjs$/,topic);
    assert.ok(existsSync(new URL('../'+file,import.meta.url)),topic+': '+file+' is missing');
  }
});
