// tier: unit
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { CaseJournal, playwrightReporter } from '../dist/executors/remote/cases.js';
import { playwrightOptions } from '../dist/executors/functional/playwright-options.js';
import { replayExecutors } from '../dist/executors/replay.js';
import { workloadKeys } from '../dist/workload-keys.js';

const start = Date.parse('2026-01-02T03:04:05.000Z');
const executor = 'external-results-loader';
const step = (title, offset, duration, steps = []) => ({
  category: 'test.step', title, startTime: new Date(start + offset), duration, steps,
});

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'remote-playwright-replay-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cases = join(dir, 'cases.ndjson');
  const report = join(dir, 'report.json');
  const reporting = playwrightOptions(options, {});
  const file = join(dir, 'reporter.cjs');
  await writeFile(file, playwrightReporter(reporting.explicit));
  const { default: Reporter } = await import(pathToFileURL(file).href);
  const reporter = new Reporter();
  reporter.onBegin({}, { allTests: () => [{ retries: 0 }] });
  function record(title, offset, steps) {
    reporter.onTestEnd({ title, expectedStatus: 'passed' }, {
      status: 'passed', duration: 100, startTime: new Date(start + offset), steps, attachments: [],
    });
  }
  record('cart', 0, [step('setup: sign in', 1, 4), step('purchase', 10, 50, [
    step('item', 14, 6), step('item', 29, 12),
  ])]);
  const live = await readFile(cases);
  // A disconnect left a complete case only in the final native report.
  record('receipt', 200, [step('confirm', 220, 19)]);
  const suites = (await readFile(cases, 'utf8')).trim().split('\n')
    .flatMap(row => JSON.parse(row).suites);
  const final = Buffer.from(JSON.stringify({ suites }));
  await writeFile(report, final);
  await writeFile(cases, live);
  const events = [];
  const ctx = { signal: t.signal, async emit(row) { events.push(row); } };
  const replay = async () => {
    const plan = workloadKeys({
      execution: [{ executor, scenario: 'shop' }],
      scenarios: { shop: { dataFormat: 'remote-playwright', dataFile: 'cases.ndjson', ...options } },
    });
    const loader = replayExecutors[executor].create({
      scenarioId: 's', scenarioName: 'shop', scenario: plan.scenarios.shop, projectDir: dir,
    });
    try {
      assert.equal(await loader.check(ctx), true);
    } finally {
      await loader.shutdown?.(ctx);
    }
  };
  return { cases, report, live, final, suites, events, replay, reporting };
}

// feature: executors/remote-playwright
test('replays the native journal once, preserves repeated timed leaves and includes final-only cases', async t => {
  const { live, final, events, replay, reporting } = await fixture(t, {
    reportGranularity: 'step-leaf', reportExcludePrefix: 'setup:',
  });
  const expected = [];
  const journal = new CaseJournal('playwright-json', { scenarioId: 's', scenarioRef: 'shop', executor: 'remote-playwright' }, reporting);
  const ctx = { signal: t.signal, async emit(row) { expected.push(row); } };
  await journal.append(live, ctx);
  await journal.finish(final, ctx);
  await replay();
  const metrics = rows => rows.filter(row => row.kind === 'observation')
    .map(row => [row.label, row.timestampMs, row.elapsedMs, row.outcome]);
  assert.deepEqual(metrics(events), [
    ['item', start + 14, 6, 'passed'], ['item', start + 29, 12, 'passed'],
    ['confirm', start + 220, 19, 'passed'],
  ]);
  assert.deepEqual(metrics(events), metrics(expected));
  assert.equal(events.length, expected.length);
  assert.ok(events.every(row => row.executor === executor && row.scenarioId === 's' && row.scenarioRef === 'shop'));
});

test('default replay reconciles whole cases with the native final report', async t => {
  const { replay, events } = await fixture(t);
  await replay();
  assert.deepEqual(events.filter(row => row.kind === 'functional-case').map(row => [row.label, row.timestampMs]),
    [['cart', start], ['receipt', start + 200]]);
});

test('never publishes a journal prefix if its sibling is absent, malformed or contradictory', async t => {
  const { live, cases, report, final, suites, events, replay } = await fixture(t);
  async function rejected() {
    await assert.rejects(replay, error => {
      assert.doesNotMatch(String(error), /fixture-private/);
      return true;
    });
    assert.deepEqual(events, []);
  }
  // First prove that these exact paths and options are accepted together.
  await replay();
  assert.ok(events.length);
  events.length = 0;
  await rm(report);
  await rejected();
  await writeFile(report, '{"fixture-private":');
  await rejected();
  suites[0].specs[0].tests[0].results[0].duration++;
  await writeFile(report, JSON.stringify({ suites }));
  await rejected();
  await writeFile(report, final);
  for (const suffix of ['fixture-private\n', '{"fixture-private":', live]) {
    await writeFile(cases, Buffer.concat([live, Buffer.from(suffix)]));
    await rejected();
  }
});
