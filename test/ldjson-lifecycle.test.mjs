// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LdjsonWriter } from '../dist/ldjson.js';

const readRows = async path => (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(l => JSON.parse(l));
async function setup(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'miniperf-ldjson-life-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  return LdjsonWriter.create({directory, ...options});
}
const sample = (elapsedMs, outcome = 'passed', rest = {}) => ({timestampMs:1000999, scenarioId:'scn-abc1234567', scenarioRef:'cart', executor:'fixture', label:'checkout', sampleKind:'transaction', outcome, elapsedMs, ...rest});
const pick = (rows, label, outcome) => rows.find(r => r.label === label && r.outcome === outcome && r.sample_kind === 'transaction');

test('19 identical 10 ms passes report exact count, moments and one histogram bin', async t => {
  const w = await setup(t);
  for (let i = 0; i < 19; i++) await w.add(sample(10));
  await w.finalize();
  const all = pick(await readRows(w.kpiPath), 'checkout', 'all');
  assert.deepEqual({c:all.count, s:all.sum_rt_ms, q:all.sumsq_rt_ms, min:all.min_rt_ms, max:all.max_rt_ms, h:all.rt_hist, succ:all.succ, fail:all.fail}, {c:19, s:190, q:1900, min:10, max:10, h:{10:19}, succ:19, fail:0});
});

test('50 passes and 50 failures under one label keep independent segments and passing-only percentiles', async t => {
  const w = await setup(t);
  for (let i = 0; i < 50; i++) await w.add(sample(40));
  for (let i = 0; i < 50; i++) await w.add(sample(400, 'failed_error_code'), {responseCode:'500', responseMessage:'x'});
  await w.finalize();
  const rows = await readRows(w.kpiPath);
  assert.equal(pick(rows, 'checkout', 'all').count, 100);
  assert.deepEqual(pick(rows, 'checkout', 'passed').rt_hist, {40:50});
  assert.deepEqual(pick(rows, 'checkout', 'failed_error_code').rt_hist, {400:50});
  assert.deepEqual(pick(rows, 'checkout', 'all').rt_hist, {40:50, 400:50});
  const errors = await readRows(w.errorPath);
  assert.ok(errors.length >= 1 && errors.every(e => e.sample_count === 50 || e.label === 'COMBINED' && e.sample_count === 50));
});

test('empty run writes no rows, and out-of-order samples within one open second land in one bucket', async t => {
  const empty = await setup(t);
  await empty.finalize();
  assert.deepEqual(await readRows(empty.kpiPath), []);
  const w = await setup(t);
  await w.add(sample(30, 'passed', {timestampMs:1000900}));
  await w.add(sample(10, 'passed', {timestampMs:1000100}));
  await w.add(sample(20, 'passed', {timestampMs:1000500}));
  await w.finalize();
  const all = pick(await readRows(w.kpiPath), 'checkout', 'all');
  assert.deepEqual({c:all.count, min:all.min_rt_ms, max:all.max_rt_ms}, {c:3, min:10, max:30});
});

test('duplicate delivery is counted, never silently deduped, and repeated flush/finalize never re-emit rows', async t => {
  const w = await setup(t);
  await w.add(sample(10)); await w.add(sample(10));
  await w.flushBefore(1001000);
  const once = await readRows(w.kpiPath);
  await w.flushBefore(1001000); // same watermark again
  await w.finalize(); await w.finalize();
  const after = await readRows(w.kpiPath);
  assert.deepEqual(after, once);
  assert.equal(pick(after, 'checkout', 'all').count, 2);
});

test('long run keeps buffered memory and output bounded by seconds, not sample volume', async t => {
  const w = await setup(t, {maxBufferedSamples:200, flushIntervalMs:600_000}); // epoch-1000 s samples: a wall-clock timer flush would outrun them
  const seconds = 60, perSecond = 150; // 9000 samples, cap 200: only works if flushing drains the buffer
  for (let s = 0; s < seconds; s++) {
    for (let i = 0; i < perSecond; i++) await w.add(sample(5 + (i % 7), 'passed', {timestampMs:(1000 + s) * 1000 + 10}));
    await w.flushBefore((1001 + s) * 1000);
  }
  await w.finalize();
  const rows = await readRows(w.kpiPath);
  const all = rows.filter(r => r.label === 'checkout' && r.outcome === 'all');
  assert.equal(all.length, seconds);
  assert.equal(all.reduce((n, r) => n + r.count, 0), seconds * perSecond);
  assert.ok(rows.length <= seconds * 4, `rows ${rows.length} must scale with seconds, not samples`);
  const over = await setup(t, {maxBufferedSamples:200});
  for (let i = 0; i < 200; i++) await over.add(sample(5));
  await assert.rejects(over.add(sample(5)), /capacity/);
  await assert.rejects(over.finalize(), /capacity/);
});

test('idle writer flushes a sparse completed second on its timer with no further input', {timeout:4000}, async t => {
  const w = await setup(t, {flushIntervalMs:20, allowedLatenessMs:0});
  await w.add(sample(77, 'passed', {timestampMs:Date.now() - 5000}));
  const deadline = Date.now() + 3000; let rows = [];
  while (Date.now() < deadline && !rows.length) { rows = await readRows(w.kpiPath); await new Promise(r => setTimeout(r, 20)); }
  assert.equal(pick(rows, 'checkout', 'all')?.sum_rt_ms, 77);
  await w.finalize();
  assert.equal(pick(await readRows(w.kpiPath), 'checkout', 'all').count, 1);
});
