// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parse} from 'yaml';

test('native CI qualifies every control driver through the installed package', async () => {
  const paths=['.github/workflows/native.yml','.github/workflows/native-load.yml'];
  const selected=[];
  for (const path of paths) {
    const workflow=parse(await readFile(path,'utf8'));
    for (const job of Object.values(workflow.jobs)) for (const step of job.steps ?? []) {
      if (!step.run?.includes('node scripts/ci/qualify-controls.mjs')) continue;
      assert.ok(step.env?.MINIPERF_CONTROL_DRIVERS, `${path}: explicit driver roster required`);
      selected.push(...step.env.MINIPERF_CONTROL_DRIVERS.split(','));
    }
  }
  assert.deepEqual(selected.sort(),['gatling','jmeter','k6','k6-browser','locust','playwright','selenium'].sort());
  const harness=await readFile('scripts/ci/qualify-controls.mjs','utf8');
  assert.match(harness,/test\/qualify-mode-parity-standalone\.mjs/);
  assert.match(harness,/--test-reporter=\.\/scripts\/ci\/require-all-tests\.mjs/);
});

test('native CI runs each driver native regression suite with the no-skips reporter', async () => {
  const runs=[];
  for (const path of ['.github/workflows/native.yml','.github/workflows/native-load.yml']) {
    const workflow=parse(await readFile(path,'utf8'));
    for (const job of Object.values(workflow.jobs)) for (const step of job.steps ?? [])
      for (const line of String(step.run ?? '').split('\n'))
        if (line.includes('require-all-tests.mjs')) runs.push(line);
  }
  const selected=(file,engine)=>runs.some(line=>line.includes(file)
    && (!engine || new RegExp("--test-name-pattern='\\^\\(?[^']*\\b"+engine+"\\b").test(line)));
  assert.ok(selected('control-native-jmeter.test.mjs'));
  assert.ok(selected('control-native-gatling.test.mjs'));
  for (const engine of ['k6','locust']) assert.ok(selected('control-native-script.test.mjs',engine),engine+' script suite');
  for (const engine of ['k6','jmeter','gatling','locust']) assert.ok(selected('control-native-run.test.mjs',engine),engine+' run suite');
});
