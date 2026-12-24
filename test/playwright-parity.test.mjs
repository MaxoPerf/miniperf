// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { metricsReporter } from '../dist/executors/functional/playwright-metrics.js';
import { attachPlaywrightSteps, playwrightOptions } from '../dist/executors/functional/playwright-options.js';
import { readPlaywrightCases } from '../dist/executors/functional/readers.js';
import { playwrightReporter } from '../dist/executors/remote/cases.js';

function read(text, mode) {
  return readPlaywrightCases(text, playwrightOptions({reportGranularity: mode, reportExcludePrefix: 'hide:'}, {})).cases;
}

function step(title, duration, steps = []) {
  return {category: 'test.step', title, startTime: new Date(500), duration, steps};
}

function report(status, steps) {
  const result = {status, workerIndex: 0, startTime: new Date(100), duration: 500, steps, attachments: []};
  attachPlaywrightSteps(result);
  for (const receipt of result.attachments) receipt.body = receipt.body.toString('base64');
  return JSON.stringify({suites: [{specs: [{title: 'cart', tests: [{results: [result]}]}]}]});
}

// Earlier measurements were lost on a mid-test skip, even through the remote reporter.
test('a late skip retains completed steps without synthesizing a whole test or a failure', () => {
  const skipped = {...step('omitted', 1), annotations: [{type: 'skip'}]};
  const text = report('skipped', [
    step('hide:setup', 10, [step('secret', 3)]), step('checkout', 20, [step('pay', 7)]), skipped,
  ]);
  assert.deepEqual(read(text, 'test'), []);
  for (const mode of ['auto', 'step', 'step-leaf']) {
    assert.deepEqual(read(text, mode).map(x => [x.label, x.status, x.elapsedMs]),
      [[mode === 'step-leaf' ? 'pay' : 'checkout', 'passed', mode === 'step-leaf' ? 7 : 20]]);
    assert.deepEqual(read(report('skipped', [skipped]), mode), []);
  }
});

// Playwright leaves steps that never received onStepEnd at duration -1 on timeout.
test('unfinished steps are not timed or counted and completed children remain visible', () => {
  const text = report('timedOut', [step('open', -1, [step('finished', 2)])]);
  assert.deepEqual(read(text, 'step-leaf').map(x => [x.label, x.elapsedMs, x.bytes]),
    [['finished', 2, undefined], ['__untracked_failure__', 0, 0]]);
  assert.deepEqual(read(text, 'step').map(x => x.label), ['__untracked_failure__']);
  assert.deepEqual(read(text, 'auto').map(x => x.label), ['cart']);
  assert.throws(() => read(report('failed', [step('invalid', -2)]), 'step'), /Invalid Playwright user step/);
});

test('overlapping steps are reported in completion order', () => {
  const text = report('passed', [step('last', 30), step('first', 10)]);
  assert.deepEqual(read(text, 'step').map(x => x.label), ['first', 'last']);
});

const command = process.env.MINIPERF_TEST_PLAYWRIGHT;
for (const isRemote of [false, true]) test((isRemote ? 'remote' : 'local') + ' reporter keeps completed steps on late skip and timeout',
  {skip: !command, timeout: 35000}, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'pw-late-skip-'));
    t.after(() => rm(cwd, {recursive:true, force:true}));
    await writeFile(join(cwd, 'cart.spec.cjs'), `
      const {test} = require('@playwright/test');
      test('late', async () => {
        await test.step('checkout', async () => {
          await test.step('pay', async () => { console.log('during checkout'); });
        });
        test.skip();
      });
      test.skip('never', async () => {});
      test('timeout', async () => {
        test.setTimeout(500);
        await test.step('before', async () => {});
        await test.step('pending', async () => await new Promise(() => {}));
      });`);
    const file = join(cwd,'report.json');
    const remote = join(cwd,'remote.cjs');
    await writeFile(remote, playwrightReporter(true));
    await assert.rejects(promisify(execFile)(command,
      ['test','--workers=1','--reporter',(isRemote ? remote : metricsReporter) + ',json'],
      {cwd, timeout:30000, env:{...process.env, MINIPERF_PLAYWRIGHT_STEPS:'1', PLAYWRIGHT_JSON_OUTPUT_NAME:file}}),
      {code:1});
    const reportText = await readFile(file,'utf8');
    const journal = isRemote && (await readFile(join(cwd,'cases.ndjson'),'utf8')).trim().split('\n');
    for (const [mode, labels] of Object.entries({
      auto:['checkout','before','__untracked_failure__'], test:['timeout'],
      step:['checkout','before','__untracked_failure__'], 'step-leaf':['pay','before','__untracked_failure__'],
    })) {
      assert.deepEqual(read(reportText,mode).map(x=>x.label),labels);
      if (isRemote) assert.deepEqual(journal.flatMap(row=>read(row,mode)).map(x=>x.label),labels);
    }
  });

test('a saved Playwright report imports the cases the live run measured', {skip: (!command || process.platform === 'win32') && 'Set MINIPERF_TEST_PLAYWRIGHT on a POSIX host', timeout: 60000}, async t => {
  const {functionalExecutors} = await import('../dist/executors/functional.js');
  const {readNativeReport} = await import('../dist/executors/import-snapshot.js');
  const cwd = await mkdtemp(join(tmpdir(), 'pw-import-'));
  t.after(() => rm(cwd, {recursive:true, force:true}));
  await writeFile(join(cwd, 'shop.spec.cjs'), `
    const {test, expect} = require('@playwright/test');
    test('browse', async () => {});
    test('browse again', async () => {});
    test('pay', async () => { expect(1).toBe(2); });
    test.skip('never', async () => {});`);
  // The executor removes its own report, so keep a copy of the one it read.
  const saved = join(cwd, 'saved.json'), wrapper = join(cwd, 'playwright-keep');
  await writeFile(wrapper, '#!/bin/sh\n"' + command + '" "$@"; code=$?\ncp "$PLAYWRIGHT_JSON_OUTPUT_NAME" "' + saved + '"\nexit $code\n', {mode: 0o700});
  const live = [], ctx = {signal: t.signal, emit: async event => live.push(event), reportFailure: () => {}};
  const run = await functionalExecutors.playwright.create({scenarioId:'s', scenario:{script:'shop.spec.cjs'}, projectDir:cwd, moduleSettings:{command:wrapper}}, ctx);
  try {
    await run.prepare(ctx);
    await run.startup(ctx);
    await assert.rejects(async () => { while (!await run.check(ctx)) await new Promise(done => setTimeout(done, 20)); }, /native test run failed/);
  } finally { await run.shutdown(ctx); await run.postProcess(ctx); }
  const outcomes = events => events.filter(event => event.kind === 'observation')
    .map(event => [event.sampleKind, event.label, event.outcome, Math.round(event.elapsedMs)]).sort();
  assert.ok(outcomes(live).length >= 3, JSON.stringify(live));
  assert.deepEqual(outcomes([...readNativeReport('playwright-json', await readFile(saved), 's')]), outcomes(live));
});
