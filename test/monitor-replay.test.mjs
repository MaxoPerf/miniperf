// tier: unit
import { monitorTimeline } from '../dist/monitor-criteria.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replayMonitoring, evaluateMonitoring } from '../dist/monitor-replay.js';
import { RunCriteria, CriteriaExit } from '../dist/run-criteria.js';

const signal = { source: 'orders', metric: 'lag' };
const rule = { ...signal, above: '1s' };
const service = (...criteria) => ({ module: 'monitoring', criteria });
const sample = (ts, value, service = 0, unit = 'milliseconds') => ({ service, sample: { ...signal, ts, value, unit } });
const gap = (service = 0) => ({ service, gap: signal });
const recording = (events, services = [service(rule)]) => ({ version: 1, endMs: 4000, services, events });

async function save(t, data) {
  const dir = await mkdtemp(join(tmpdir(), 'monitor-replay-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'monitoring.json');
  await writeFile(path, JSON.stringify(data));
  return path;
}

test('replays delivered observations and gaps in service order with the same checks as a live session', async (t) => {
  const data = recording(
    [sample(1, 999), sample(1, 1.001, 1, 'seconds'), sample(2, 1000), gap(1), sample(3, 1001), sample(4, 0)],
    [service({ ...rule, policy: 'stop' }), service({ ...rule, policy: 'warn' }, { ...rule, when: 'end' })],
  );
  const stops = [];
  const live = new RunCriteria({ services: data.services, executions: [], reporting: [] }, (e) => stops.push(e));
  for (const event of data.events) {
    if (event.gap) live.monitoringGap(event.gap.source, event.gap.metric, event.service);
    else live.addMonitoring(event.sample, event.service);
  }
  assert.throws(() => live.finish(undefined, data.endMs), CriteriaExit);
  assert.equal(stops[0].position.rule, 1);
  const path = await save(t, data);
  const expected = { exitCode: 3, checks: live.monitorReports(), observations: 5, gaps: 1, timeline: monitorTimeline(live.monitorReports()) };
  assert.ok(expected.timeline.length && expected.timeline.every((b, i, all) => !i || (all[i - 1].ts ?? Infinity) <= (b.ts ?? Infinity)));
  assert.deepEqual(await replayMonitoring(path), expected);
  assert.deepEqual(await replayMonitoring(path), expected);
});

test('recorded end determines window expiry, with zero distinguished from missing and stale evidence', async (t) => {
  const services = [service(), service({ ...rule, when: 'end', window: '3s', reducer: 'max', maxGap: '1s' })];
  const data = recording([sample(1, 1001, 1), sample(2, 1000, 1), sample(3, 0, 1)], services);
  const path = await save(t, data);
  assert.equal((await replayMonitoring(path)).exitCode, 0);
  const stale = evaluateMonitoring({ ...data, endMs: 4001 });
  assert.equal(stale.exitCode, 3);
  assert.match(stale.checks[0].message, /stale final sample/);
  const empty = evaluateMonitoring({ ...data, events: [] });
  assert.equal(empty.observations, 0);
  assert.match(empty.checks[0].message, /no samples/);
  const late = evaluateMonitoring(recording([sample(2, 0), sample(1, 0)]));
  assert.match(late.checks[0].message, /late sample/);
  const warning = evaluateMonitoring(recording([gap()], [service({ ...rule, policy: 'warn' })]));
  assert.equal(warning.exitCode, 0);
  assert.equal(warning.checks[0].triggered, true);
});

test('rejects duplicate JSON keys, malformed UTF-8, links, directories and oversized files without disclosing input', async (t) => {
  const data = recording([sample(1, 0)]);
  const path = await save(t, data);
  const link = path + '.link';
  await symlink(path, link);
  await assert.rejects(replayMonitoring(link), /monitor/i);
  await assert.rejects(replayMonitoring(join(path, '..')), /monitor/i);
  for (const raw of [
    JSON.stringify(data).replace('"value":0', '"value":1,"\\u0076alue":0'),
    JSON.stringify(data).replace('"value":0', '"value":1e400'),
    JSON.stringify({ ...data, password: 'do-not-disclose' }),
    Buffer.from(JSON.stringify(data).replace('orders', 'ÿ'), 'latin1'),
  ]) {
    await writeFile(path, raw);
    await assert.rejects(replayMonitoring(path), (e) => {
      assert.match(e.message, /monitor/i);
      assert.doesNotMatch(e.message, /do-not-disclose/);
      return true;
    });
  }
  await writeFile(path, JSON.stringify(data).padEnd(16 * 1024 * 1024));
  assert.equal((await replayMonitoring(path)).exitCode, 0);
  await truncate(path, 16 * 1024 * 1024 + 1);
  await assert.rejects(replayMonitoring(path), /16 MiB/);
});

test('the replay format is data only and validates all records, even after an early stop', () => {
  const good = sample(1, 0);
  const data = recording([sample(1, 1001)], [service({ ...rule, policy: 'stop' })]);
  for (const bad of [
    null,
    {},
    { ...data, version: 2 },
    { ...data, endMs: -1 },
    { ...data, endMs: 0.5 },
    { ...data, services: [] },
    { ...data, services: [service()] },
    { ...data, services: [{ ...service(rule), command: [{ command: 'do-not-disclose' }] }] },
    { ...data, services: [{ ...service(rule), module: 'shellexec' }] },
    { ...data, services: [service({ ...rule, maxGap: '1s', 'max-gap': '1s' })] },
    { ...data, services: [service({ ...rule, below: 0 })] },
    { ...data, services: Array(129).fill(service(rule)) },
    { ...data, services: [service(...Array(1025).fill(rule))] },
    { ...data, events: Array(100001).fill(good) },
    ...[
      null,
      { service: 0 },
      { ...good, service: 1 },
      { ...good, service: 0.5 },
      { ...good, service: -1 },
      { ...good, ...gap() },
      { ...good, url: 'https://do-not-disclose.invalid' },
      { service: 0, gap: { ...signal, endpoint: 'do-not-disclose' } },
      ...[
        { source: '' },
        { metric: '\0' },
        { value: null },
        { value: Infinity },
        { ts: -1 },
        { ts: '1' },
        { unit: 'bad' },
        { extra: true },
      ].map((fields) => ({ service: 0, sample: { ...good.sample, ...fields } })),
    ].map((event) => ({ ...data, events: [...data.events, event] })),
  ])
    assert.throws(() => evaluateMonitoring(bad), /monitor/i);
});

test('bounds aggregate work across overlapping percentile windows', () => {
  const events = Array.from({ length: 1500 }, (_, i) => sample(i / 1000, 0));
  const services = [service(...Array(16).fill({ ...rule, window: '10s', reducer: 'p95' }))];
  assert.throws(() => evaluateMonitoring(recording(events, services)), /budget/i);
});

test('end-only windows also charge for retaining and shifting data before the final reduction', () => {
  const events = Array.from({ length: 3000 }, (_, i) => sample(i / 1000, 0));
  const services = [service(...Array(16).fill({ ...rule, when: 'end', window: '1s', reducer: 'max' }))];
  assert.throws(() => evaluateMonitoring(recording(events, services)), /budget/i);
});
