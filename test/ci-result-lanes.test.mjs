// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// TASK-1912: these suites skip without a native engine, so a no-skip CI lane has to run each of them.
const read=file=>readFile(new URL(`../${file}`,import.meta.url),'utf8');

test('the engine outcome matrix and the pytest cohort run in no-skip CI lanes',async()=>{
  const workflows=await read('.github/workflows/native.yml')+await read('.github/workflows/native-load.yml');
  const patterns=workflows.split('\n').filter(l=>l.includes('require-all-tests')&&l.includes('test/adapter-outcome-matrix.test.mjs'))
    .map(l=>new RegExp(l.match(/--test-name-pattern='([^']+)'/)[1]));
  for(const engine of ['jmeter','k6','locust','gatling','vegeta'])assert.ok(patterns.some(p=>p.test(`${engine}: `)),engine);
  assert.match(await read('scripts/qualify-native.mjs'),/file:'test\/functional-cohort\.test\.mjs',min:4/);
  assert.match(await read('scripts/qualify-native.mjs'),/file:'test\/jmeter-markup-extractors\.test\.mjs',min:2/);
});
