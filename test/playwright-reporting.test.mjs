// tier: integration
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { playwrightOptions } from '../dist/executors/functional/playwright-options.js';
import { readPlaywrightCases } from '../dist/executors/functional/readers.js';
import { CaseJournal, playwrightReporter } from '../dist/executors/remote/cases.js';

const command = process.env.MINIPERF_TEST_PLAYWRIGHT;
const load = { concurrency: 1, iterations: 2 };
const options = mode => playwrightOptions({ reportGranularity: mode, reportExcludePrefix: 'setup:' }, load);
const modes = {
  test: ['cart'],
  auto: ['purchase', '__untracked_failure__'],
  step: ['purchase', '__untracked_failure__'],
  'step-leaf': ['title', 'price', '__untracked_failure__'],
};

async function run(t, remote, crash) {
  const cwd = await mkdtemp(join(tmpdir(), 'pw-reporting-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const reporter = remote ? join(cwd, 'cases.cjs') :
    fileURLToPath(new URL('../dist/executors/functional/playwright-metrics.js', import.meta.url));
  if (remote) await writeFile(reporter, playwrightReporter(true));
  await writeFile(join(cwd, 'cart.spec.cjs'), `
    const {test, expect} = require('@playwright/test');
    test('setup: session', async () => { await test.step('session', async () => {}); });
    test('cart', async () => {
      await test.step('setup: sign in', async () => { await test.step('hidden', async () => {}); });
      await test.step('purchase', async () => {
        await test.step('title', async () => {});
        await test.step('price', async () => {});
      });
      ${crash ? 'process.exit(42);' : 'expect(1).toBe(2);'}
    });
  `);
  const file = join(cwd, 'report.json');
  await assert.rejects(promisify(execFile)(command,
    ['test', '--reporter', reporter + ',json', ...options('test').args],
    { cwd, timeout: 30000, env: { ...process.env, MINIPERF_PLAYWRIGHT_STEPS: '1', PLAYWRIGHT_JSON_OUTPUT_NAME: file } }),
    { code: 1 });
  const report = await readFile(file);
  const live = remote && await readFile(join(cwd, 'cases.ndjson'));
  return async mode => {
    const reporting = options(mode);
    if (!remote) {
      const result = readPlaywrightCases(report.toString(), reporting);
      assert.equal(result.completed, true);
      return result.cases;
    }
    const reader = new CaseJournal('playwright-json', { executor: 'remote-playwright', scenarioId: 'shop' }, reporting);
    const cases = [];
    const ctx = { async emit(event) { if (event.kind === 'functional-case') cases.push(event); } };
    await reader.append(live, ctx);
    assert.ok(cases.length);
    const count = cases.length;
    const result = await reader.finish(report, ctx);
    assert.equal(result.completed, true);
    assert.equal(cases.length, count);
    return cases;
  };
}

for (const reader of ['local', 'remote']) {
  test(reader + ' Playwright repeats nested measurements and distinguishes worker exits from assertions', {
    skip: !command, timeout: 70000,
  }, async t => {
    const read = await run(t, reader === 'remote', false);
    for (const [mode, labels] of Object.entries(modes)) {
      const cases = await read(mode);
      assert.deepEqual(cases.map(c => c.label), [...labels, ...labels]);
      assert.deepEqual(cases.filter(c => c.status === 'failed').map(c => c.label), Array(2).fill(labels.at(-1)));
    }
    // A worker exit also yields a failed attempt and CLI exit 1, but no suite-level errors.
    const crashed = await run(t, reader === 'remote', true);
    for (const mode of Object.keys(modes)) await assert.rejects(crashed(mode), /worker process exited unexpectedly/);
  });
}
