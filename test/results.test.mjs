// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ResultAggregator } from '../dist/results.js';

const sample = (elapsedMs, outcome = 'passed', extra = {}) => ({
  timestampMs: 1000, scenarioId: 'scenario-a', scenarioRef: 'ref-a', executor: 'native',
  label: 'checkout', sampleKind: 'transaction', outcome, elapsedMs, ...extra,
});

test('merges partition distributions and filters without averaging percentiles', () => {
  const a = new ResultAggregator(); const b = new ResultAggregator();
  for (let i = 0; i < 19; i++) a.add(sample(10));
  b.add(sample(1000, 'failed_error_code', { timestampMs: 2000 }));
  a.merge(b);
  const all = a.snapshot();
  assert.equal(all.count, 20); assert.equal(all.sumRtMs, 1190);
  assert.equal(all.sumsqRtMs, 1001900); assert.equal(all.p95Ms, 10); assert.equal(all.p99Ms, 1000);
  assert.deepEqual(all.rtHist, { 10: 19, 1000: 1 });
  assert.equal(all.avgRtSeconds, 0.0595);
  assert.equal(a.snapshot({ outcome: 'passed' }).count, 19);
  assert.equal(a.snapshot({ outcome: 'passed' }).p95Ms, 10);
  assert.equal(a.snapshot({ outcome: 'failed_error_code' }).p95Ms, 1000);
  assert.equal(a.snapshot({ fromMs: 2000, toMs: 3000 }).count, 1);
});

test('isolates cohorts, sample tiers and identities with independent oracle', () => {
  const a = new ResultAggregator();
  for (let i = 0; i < 18; i++) a.add(sample(10));
  a.add(sample(500, 'failed_assertion'));
  a.add(sample(1000, 'failed_error_code'));
  a.add(sample(2, 'passed', { sampleKind: 'step', stepLabel: 'form' }));
  a.add(sample(3, 'passed', { sampleKind: 'request' }));
  a.add(sample(4, 'passed', { scenarioId: 'scenario-b', scenarioRef: 'ref-b' }));
  const tx = a.snapshot({ sampleKind: 'transaction', scenarioId: 'scenario-a' });
  assert.equal(tx.count, 20); assert.equal(tx.p95Ms, 500); assert.equal(tx.p99Ms, 1000);
  assert.equal(tx.outcomes.failed_assertion, 1); assert.equal(tx.outcomes.failed_error_code, 1);
  assert.equal(a.snapshot({ sampleKind: 'step', stepLabel: 'form' }).count, 1);
  assert.equal(a.snapshot({ scenarioRef: 'ref-b' }).count, 1);
  assert.equal(a.buckets().reduce((n, b) => n + b.count, 0), 23);
});

test('keeps absent timings and run failures distinct from empty data', () => {
  const a = new ResultAggregator();
  assert.equal(a.snapshot().rtHist, null); assert.equal(a.snapshot().p95Ms, null);
  a.add(sample(null, 'failed_assertion')); a.recordRunFailure('child failed');
  let result = a.snapshot({ outcome: 'passed' });
  assert.equal(result.count, 0); assert.deepEqual(result.runFailures, ['child failed']);
  result = a.snapshot();
  assert.equal(result.count, 1); assert.equal(result.rtHist, null); assert.equal(result.p95Ms, null);
  assert.equal(result.sumRtMs, null);
});

test('rejects invalid input, honors measured zero and bins transactions as recorded', () => {
  const a = new ResultAggregator();
  assert.throws(() => a.add(sample(-1)), /elapsedMs/);
  assert.throws(() => a.add(sample(1, 'all')), /outcome/);
  assert.throws(() => a.snapshot({ fromMs: 1001 }), /second/);
  a.add(sample(0)); a.add(sample(0.5)); a.add(sample(1.5)); a.add(sample(2.5));
  const summary = a.snapshot();
  assert.equal(summary.count, 4); assert.equal(summary.sumRtMs, 4.5);
  assert.deepEqual(summary.rtHist, { 0: 2, 1: 1, 2: 1 });
  assert.equal(summary.p95Ms, 2);
});

test('per-second blended buckets conserve classified counts and error groups', () => {
  const a = new ResultAggregator();
  a.add(sample(10));
  a.add(sample(20, 'failed_assertion', { error: { code: '200', message: 'assertion' } }));
  a.add(sample(30, 'failed_error_code', { error: { code: '503', message: 'unavailable' } }));
  a.add(sample(40, 'failed_error_code', { error: { code: '503', message: 'unavailable' } }));
  const rows = a.buckets();
  assert.equal(rows.length, 3);
  assert.equal(rows.reduce((n, row) => n + row.count, 0), 4);
  const blended = a.buckets({ outcome: 'all' });
  assert.equal(blended.length, 1);
  assert.equal(blended[0].outcome, 'all'); assert.equal(blended[0].count, 4);
  assert.deepEqual(blended[0].outcomes, { passed: 1, failed_error_code: 2, failed_assertion: 1 });
  assert.deepEqual(blended[0].errors, [{code: '200', message: 'assertion', count: 1}, {code: '503', message: 'unavailable', count: 2}]);
  assert.equal(a.snapshot({ outcome: 'passed' }).errors.length, 0);
});

test('mixed missing timings do not produce partial population percentiles', () => {
  const a = new ResultAggregator();
  a.add(sample(10)); a.add(sample(null));
  const value = a.snapshot();
  assert.equal(value.count, 2); assert.equal(value.timingAvailable, false);
  assert.equal(value.rtHist, null); assert.equal(value.sumRtMs, null); assert.equal(value.p95Ms, null);
});

test('native measures preserve availability and sum only independent gauges', () => {
  const a = new ResultAggregator();
  a.add(sample(10, 'passed', {responseCode:'200', bytes:100, latencyMs:4, connectMs:2, concurrency:3, partitionId:'a'}));
  a.add(sample(20, 'failed_error_code', {responseCode:'503', bytes:40, latencyMs:6, connectMs:4, concurrency:2, partitionId:'b'}));
  a.add(sample(30, 'passed', {responseCode:'200', bytes:10, latencyMs:5, connectMs:3, concurrency:4, partitionId:'a', timestampMs:2000}));
  const s=a.snapshot();
  assert.deepEqual(s.responseCodes, {'200':2,'503':1}); assert.equal(s.bytes,150);
  assert.equal(s.avgLatencySeconds,0.005); assert.equal(s.avgConnectSeconds,0.003);
  assert.equal(s.concurrency,6);
  const b = new ResultAggregator(); b.add(sample(1));
  assert.equal(b.snapshot().responseCodes,null); assert.equal(b.snapshot().concurrency,null);
  a.merge(b); assert.equal(a.snapshot().bytes,null); assert.equal(a.snapshot().responseCodes,null);
});

test('fixed windows count quiet seconds and preserve denominators across outcome and tier changes',()=>{
  const results=new ResultAggregator();
  const window={fromMs:1000,toMs:5000};
  results.add(sample(10));
  results.add(sample(500,'failed_assertion',{timestampMs:4000}));
  results.add(sample(80,'passed',{timestampMs:4000,sampleKind:'request'}));
  results.add(sample(120,'failed_error_code',{timestampMs:5000}));
  const all=results.snapshotWindow(window);
  assert.equal(all.count,2);
  assert.equal(all.samplesPerSecond,.5);
  assert.equal(all.p95Ms,500);
  for(const outcome of ['passed','failed_assertion'])
    assert.equal(results.snapshotWindow({...window,outcome}).samplesPerSecond,.25);
  assert.equal(results.snapshotWindow({...window,outcome:'failed_error_code'}).samplesPerSecond,0);
  assert.equal(results.snapshotWindow({...window,sampleKind:'request'}).samplesPerSecond,.25);
  assert.deepEqual(results.snapshotWindow(window),all);
  for(const toMs of [1000,0,1200,undefined,NaN]) assert.throws(()=>results.snapshotWindow({...window,toMs}),RangeError);
  assert.throws(()=>results.snapshotWindow({toMs:5000}),RangeError);
});

test('missing historical outcome data produces an unavailable rate instead of zero',()=>{
  const results=new ResultAggregator();
  results.addHistoricalRows([{timestamp:1,scenario_id:'s',executor:'old',label:'checkout',count:3,source_kind:'kpi'}]);
  const filter={fromMs:1000,toMs:3000};
  assert.equal(results.snapshotWindow(filter).samplesPerSecond,1.5);
  assert.equal(results.snapshotWindow({...filter,outcome:'passed'}).samplesPerSecond,null);
});

test('AC06 second twenty-sample vector keeps each failure class separate across overlapping labels', () => {
  const a = new ResultAggregator();
  for (let i = 0; i < 18; i++) a.add(sample(10, 'passed', { label: i % 2 ? 'checkout' : 'search' }));
  a.add(sample(500, 'failed_assertion'));
  a.add(sample(1000, 'failed_error_code', { label: 'search' }));
  const all = a.snapshot();
  assert.equal(all.count, 20); assert.equal(all.p95Ms, 500);
  assert.equal(a.snapshot({ outcome: 'passed' }).p95Ms, 10);
  assert.equal(a.snapshot({ outcome: 'failed_assertion' }).count, 1);
  assert.equal(a.snapshot({ outcome: 'failed_error_code' }).count, 1);
});

test('mixed-label runner partitions keep each label distribution, sum and errors apart', () => {
  const a = new ResultAggregator(); const b = new ResultAggregator();
  for (let i = 0; i < 10; i++) { a.add(sample(10)); b.add(sample(20, 'passed', { label: 'search' })); }
  for (let i = 0; i < 9; i++) { b.add(sample(10)); a.add(sample(20, 'passed', { label: 'search' })); }
  b.add(sample(1000, 'failed_error_code')); a.add(sample(500, 'failed_assertion', { label: 'search' }));
  a.merge(b);
  for (const [label, sum, p99, failure] of [['checkout', 1190, 1000, 'failed_error_code'], ['search', 880, 500, 'failed_assertion']]) {
    const s = a.snapshot({ label });
    assert.deepEqual([s.count, s.sumRtMs, s.p99Ms, s.outcomes[failure]], [20, sum, p99, 1], label);
  }
  assert.equal(a.snapshot({ label: 'checkout' }).p95Ms, 10);
  assert.equal(a.snapshot({ label: 'search' }).p95Ms, 20);
  assert.equal(a.snapshot().count, 40);
});

test('the users of a second are its highest reading; later seconds still replace it', () => {
  const a = new ResultAggregator();
  const reading = (timestampMs, concurrency) => sample(1, 'passed', {timestampMs, concurrency, partitionId:'p'});
  for (const users of [50, 30, 2]) a.add(reading(1000 + 50 - users, users));
  assert.equal(a.snapshot().concurrency, 50);
  a.add(reading(2000, 2));
  assert.equal(a.snapshot().concurrency, 2);
  assert.equal(a.snapshot({toMs:2000}).concurrency, 50);
});

test('average latency is the mean over the requests that have one', () => {
  const a = new ResultAggregator();
  a.add(sample(1, 'passed', {latencyMs:100}));
  a.add(sample(1, 'passed', {latencyMs:300}));
  a.add(sample(1, 'failed_error_code'));
  assert.equal(a.snapshot().avgLatencySeconds, 0.2);
});
