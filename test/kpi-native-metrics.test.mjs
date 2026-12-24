// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeKpiRows } from '../dist/kpi-rows.js';
import { ResultAggregator } from '../dist/results.js';
import { combineOutput } from '../dist/mixed-output.js';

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
