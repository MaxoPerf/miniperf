// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeKpiRows } from '../dist/kpi-rows.js';
import { ResultAggregator } from '../dist/results.js';
import { combineOutput } from '../dist/mixed-output.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunOutput } from '../dist/run-output.js';
import { inferVersion, validate } from '../dist/schemas/index.js';

const row = {
  schema_version: 1,
  source_kind: 'kpi',
  timestamp: 1,
  scenario_id: 's',
  scenario_ref: 's',
  executor: 'fixture',
  label: 'checkout',
  sample_kind: 'transaction',
  step_label: '',
  outcome: 'all',
  count: 1,
  succ: 1,
  fail: 0,
  sum_rt_ms: 1,
  sumsq_rt_ms: 1,
  min_rt_ms: 1,
  max_rt_ms: 1,
  rt_hist: { 1: 1 },
};
const first = { ...row, avg_ct: 0, avg_lt: 0.1, bytes: 31 };
const other = {
  ...row,
  timestamp: 2,
  count: 3,
  succ: 3,
  fail: 0,
  sum_rt_ms: 3,
  sumsq_rt_ms: 3,
  rt_hist: { 1: 3 },
  avg_ct: 0.2,
  bytes: 90,
};
function check(metrics) {
  assert.ok(Math.abs(metrics.avgConnectSeconds - 0.15) < 1e-12);
  assert.equal(metrics.avgLatencySeconds, null);
  assert.equal(metrics.bytes, 121);
}
test('measured KPI fields use sample-weighted seconds, summed bytes and field-specific unknowns across fresh and old inputs', () => {
  const rows = [first, { ...first, label: 'COMBINED' }, other, { ...other, label: 'COMBINED' }];
  check(summarizeKpiRows(rows));
  check(summarizeKpiRows(rows, { outcome: 'passed' }));
  const history = new ResultAggregator();
  history.addHistoricalRows(rows);
  check(history.snapshot());
  const mixed = new ResultAggregator();
  mixed.add({
    timestampMs: 1000,
    executor: 'live',
    scenarioId: 's',
    label: 'checkout',
    sampleKind: 'transaction',
    outcome: 'passed',
    elapsedMs: 1,
    connectMs: 0,
    latencyMs: 100,
    bytes: 31,
  });
  mixed.addHistoricalRows([other]);
  check(mixed.snapshot());
  history.addHistoricalRows([{ ...row, executor: 'old', timestamp: 3 }]);
  assert.equal(history.snapshot().avgConnectSeconds, null);
  assert.equal(history.snapshot().bytes, null);
  assert.throws(() => summarizeKpiRows([{ ...row, avg_lt: -1 }]), /Invalid historical native KPI metric/);
  const old = summarizeKpiRows([row]);
  assert.equal(old.bytes, null);
  assert.equal(old.avgConnectSeconds, null);
});
test('overlapping managed partitions merge each native field only when independently measured in every included sample', () => {
  const source = (r, id) => ({
    kpis: [
      { ...r, runner_id: id },
      { ...r, runner_id: id, label: 'COMBINED' },
    ],
    errors: [],
    untimed: [],
  });
  const merged = combineOutput(source(first, 'fresh'), source({ ...other, timestamp: 1 }, 'prior'), 'managed', true);
  const all = merged.kpis.find((r) => r.label === 'checkout' && r.outcome === 'all');
  assert.equal(all.count, 4);
  assert.ok(Math.abs(all.avg_ct - 0.15) < 1e-12);
  assert.equal('avg_lt' in all, false);
  assert.equal(all.bytes, 121);
  check(summarizeKpiRows(merged.kpis));
});

test('a request without an answer keeps the latency of the others, and rows carry the count behind it', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'kpi-latency-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = await createRunOutput(dir, {}, undefined, 'west', true);
  const sample = (timestampMs, latencyMs) => ({
    kind: 'observation', timestampMs, timestamp: timestampMs, scenarioId: 's', scenarioRef: 's', executor: 'jmeter',
    label: 'cart', sampleKind: 'transaction', elapsedMs: 5, connectMs: 0, bytes: 0,
    ...(latencyMs === undefined
      ? { outcome: 'failed_error_code', error: { code: '', message: 'refused' } }
      : { outcome: 'passed', latencyMs }),
  });
  // Second 1: one answer and one refusal. Second 2: refusals only. Second 3: two answers.
  for (const [ms, latency] of [[1000, 100], [1001], [2000], [2001], [3000, 400], [3001, 400]])
    await output.accept(sample(ms, latency));
  await output.finish();
  const rows = (await readFile(output.writer.kpiPath, 'utf8')).trim().split('\n').map(JSON.parse);
  const all = rows.find((r) => r.label === 'cart' && r.outcome === 'all' && r.timestamp === 1);
  assert.equal(all.avg_lt, 0.1);
  assert.equal(all.latency_count, 1);
  assert.equal(inferVersion('scenario-kpi', all), '1.6.0');
  for (const row of rows) assert.deepEqual(validate('scenario-kpi', inferVersion('scenario-kpi', row), row), []);
  for (const summary of [output.aggregate.snapshot(), summarizeKpiRows(rows), summarizeKpiRows(rows, { label: 'cart' })])
    assert.ok(Math.abs(summary.avgLatencySeconds - 0.3) < 1e-12, String(summary.avgLatencySeconds));
  const history = new ResultAggregator();
  history.addHistoricalRows(rows);
  history.add(sample(4000, 700));
  assert.ok(Math.abs(history.snapshot().avgLatencySeconds - 0.4) < 1e-12);
  const merged = combineOutput(
    { kpis: rows.map((r) => ({ ...r, runner_id: 'a' })), errors: [], untimed: [] },
    { kpis: rows.map((r) => ({ ...r, runner_id: 'b' })), errors: [], untimed: [] },
    'west', true,
  ).kpis.find((r) => r.label === 'cart' && r.outcome === 'all' && r.timestamp === 1);
  assert.equal(merged.count, 4);
  assert.equal(merged.avg_lt, 0.1);
  assert.equal(merged.latency_count, 2);
});

test('a passed sample without a latency keeps the mean unavailable, live and from the saved rows', async (t) => {
  const passed = (timestampMs, latencyMs) => ({
    kind: 'observation', timestampMs, timestamp: timestampMs, scenarioId: 's', scenarioRef: 's', executor: 'jmeter',
    label: 'cart', sampleKind: 'transaction', elapsedMs: 5, connectMs: 0, bytes: 0, outcome: 'passed',
    ...(latencyMs !== undefined && { latencyMs }),
  });
  const refused = { ...passed(1000), outcome: 'failed_error_code', error: { code: '', message: 'refused' } };
  const cases = {
    'one of ten in one second': Array.from({ length: 10 }, (_, i) => passed(1000, i ? undefined : 500)),
    'a second of its own': [passed(1000, 100), passed(2000)],
    'beside a refusal': [passed(1000, 100), passed(1001), refused],
  };
  for (const [name, samples] of Object.entries(cases)) {
    const dir = await mkdtemp(join(tmpdir(), 'kpi-latency-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const output = await createRunOutput(dir, {}, undefined, 'west', true);
    for (const sample of samples) await output.accept(sample);
    await output.finish();
    const rows = (await readFile(output.writer.kpiPath, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(output.aggregate.snapshot().avgLatencySeconds, null, name + ' live');
    assert.equal(summarizeKpiRows(rows).avgLatencySeconds, null, name + ' saved');
  }
});

test('the public pages say when the mean latency is left out', async () => {
  for (const page of ['../site/ref/results.md', '../docs/phantom-phout.md', '../docs/failure-criteria.md']) {
    const text = await readFile(new URL(page, import.meta.url), 'utf8');
    assert.match(text, /passed (request|sample) (has|with) no(ne| latency)/i, page);
  }
  assert.match(await readFile(new URL('../site/ref/results.md', import.meta.url), 'utf8'), /latency_count/);
});
