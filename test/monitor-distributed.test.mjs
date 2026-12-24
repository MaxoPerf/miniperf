// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMonitors, startMonitors } from '../dist/journey/monitors.js';
import { evaluateMonitoring } from '../dist/monitor-replay.js';

// A distributed run is judged from partition 0 alone. The boundary is exact: 1000 ms passes, 1001 ms fails.
const row = { label: 'queue', metric: 'lag', unit: 'milliseconds', interval: '20ms', timeout: '1s' };
const criteria = [{ source: 'queue', metric: 'lag', above: '1s' }];

for (const [value, exit] of [[999, 0], [1000, 0], [1001, 3]]) {
  test('partition 0 alone polls and judges ' + value + ' ms with exit ' + exit + ', replay agrees', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'monitor-dist-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const polls = [0, 0];
    const sources = (index) => ({ 'fixture:lag': { create: () => async () => (polls[index]++, value) } });
    const start = (index) =>
      startMonitors(readMonitors({ 'fixture:lag': [row], replay: true, criteria }, dir), {
        directory: join(dir, 'w' + index),
        signal: new AbortController().signal,
        permissions: ['fixture:lag'],
        sources: sources(index),
        partition: { index, count: 2 },
      });
    assert.equal(await start(1), undefined);
    const monitors = await start(0);
    await new Promise((done) => setTimeout(done, 150));
    const failure = await monitors.finish(false);
    assert.equal(polls[1], 0);
    assert.ok(polls[0] > 0);
    assert.equal(failure?.exitCode ?? 0, exit);
    if (exit) assert.match(failure.message, new RegExp('observed ' + value + ' milliseconds'));
    const replay = JSON.parse(await readFile(join(dir, 'w0', 'monitor-replay.json'), 'utf8'));
    assert.equal(evaluateMonitoring(replay).exitCode, exit);
  });
}

test('collector overhead stays under half of one core at 20 ms polling of 20 signals, with no dropped polls', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'monitor-load-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rows = Array.from({ length: 20 }, (_, i) => ({ ...row, label: 'q' + i, interval: '20ms' }));
  let health;
  const monitors = await startMonitors(readMonitors({ 'fixture:lag': rows }, dir), {
    directory: dir,
    signal: new AbortController().signal,
    permissions: ['fixture:lag'],
    sources: { 'fixture:lag': { create: () => async () => 1 } },
  });
  const cpu = process.cpuUsage(), start = performance.now();
  await new Promise((done) => setTimeout(done, 1500));
  const used = process.cpuUsage(cpu), wall = performance.now() - start;
  await monitors.finish(false);
  health = JSON.parse(await readFile(join(dir, 'monitor-results.json'), 'utf8')).collectors;
  assert.equal(health.length, 20);
  assert.ok(health.every((h) => h.polls >= 20 && h.dropped === 0 && h.failed === 0), JSON.stringify(health[0]));
  assert.ok((used.user + used.system) / 1000 < wall * 0.5, 'cpu ms ' + (used.user + used.system) / 1000 + ' over ' + wall);
});

/** Run partition 0 of two until the source has been read `values.length` times, then judge live and replayed. */
async function judge(t, rows, checks, values) {
  const dir = await mkdtemp(join(tmpdir(), 'monitor-shape-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const read = {};
  let done;
  const all = new Promise((resolve) => (done = resolve));
  const sources = {
    'fixture:lag': {
      create: ({ queue }) => async () => {
        const series = values[queue], n = (read[queue] = (read[queue] ?? 0) + 1);
        if (Object.entries(values).every(([key, list]) => (read[key] ?? 0) >= list.length)) done();
        const value = series[Math.min(n, series.length) - 1];
        if (value === null) throw new Error('series stopped reporting');
        return value;
      },
    },
  };
  const monitors = await startMonitors(readMonitors({ 'fixture:lag': rows, replay: true, criteria: checks }, dir), {
    directory: dir, signal: new AbortController().signal, permissions: ['fixture:lag'], sources,
    partition: { index: 0, count: 2 },
  });
  await all;
  const failure = await monitors.finish(false);
  const replay = evaluateMonitoring(JSON.parse(await readFile(join(dir, 'monitor-replay.json'), 'utf8')));
  assert.equal(replay.exitCode, failure?.exitCode ?? 0);
  return failure;
}
const lag = (queue, unit = 'milliseconds') => ({ ...row, label: queue, unit, queue, interval: '50ms' });
const above = (queue, more) => ({ source: queue, metric: 'lag', above: '1s', ...more });

test('distributed boundary in seconds: 0.999 and 1 pass, 1.001 fails', async (t) => {
  for (const [value, exit] of [[0.999, 0], [1, 0], [1.001, 3]])
    assert.equal((await judge(t, [lag('orders', 'seconds')], [above('orders')], { orders: [value] }))?.exitCode ?? 0, exit, String(value));
});

test('distributed multi-queue: only the breaching queue is named', async (t) => {
  const failure = await judge(t, [lag('orders'), lag('returns')], [above('orders'), above('returns')], { orders: [999], returns: [1001] });
  assert.equal(failure.exitCode, 3);
  assert.match(failure.message, /returns\.lag/);
  assert.doesNotMatch(failure.message, /orders\.lag/);
});

test('distributed spike passes a sustained rule; a sustained breach fails even after recovery', async (t) => {
  const rule = [above('orders', { for: '120ms' })];
  assert.equal(await judge(t, [lag('orders')], rule, { orders: [500, 1500, 500, 500, 500, 500] }), undefined);
  const failure = await judge(t, [lag('orders')], rule, { orders: [1500, 1500, 1500, 1500, 1500, 1500, 500, 500] });
  assert.equal(failure.exitCode, 3);
  assert.match(failure.message, /orders\.lag > 1s for 120ms/);
});

test('distributed end check allows recovery and fails a series that went stale', async (t) => {
  const rule = [above('orders', { when: 'end' })];
  assert.equal(await judge(t, [lag('orders')], rule, { orders: [1001, 1000] }), undefined);
  const stale = await judge(t, [lag('orders')], rule, { orders: [999, null] });
  assert.equal(stale.exitCode, 3);
  assert.match(stale.message, /orders\.lag > 1s at end: .*(unavailable|stale|missing)/i);
});

// In-process isolation only: a source that throws or ignores cancellation becomes its own gap. A source that
// exits or blocks the process is outside this guarantee, so plugins need the explicit monitor grant.
test('a throwing and a hung plugin source do not stop the healthy one, and both fail their required checks', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'monitor-crash-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const behaviour = {
    ok: async () => 999,
    throws: () => { throw new Error('plugin crashed with private detail'); },
    hangs: () => new Promise(() => {}),
  };
  const rows = Object.keys(behaviour).map((queue) => ({ ...lag(queue), timeout: '100ms' }));
  const warnings = [];
  const monitors = await startMonitors(
    readMonitors({ 'fixture:lag': rows, criteria: rows.map((r) => above(r.label)) }, dir),
    { directory: dir, signal: new AbortController().signal, permissions: ['fixture:lag'], warning: (m) => warnings.push(m),
      sources: { 'fixture:lag': { create: ({ queue }) => behaviour[queue] } } },
  );
  const failure = await monitors.finish(false);
  assert.equal(failure.exitCode, 3);
  const { checks, collectors } = JSON.parse(await readFile(join(dir, 'monitor-results.json'), 'utf8'));
  const state = Object.fromEntries(checks.map((c) => [c.name.split(' ')[1].split('.')[0], c.triggered || c.unavailable]));
  assert.deepEqual(state, { ok: false, throws: true, hangs: true });
  assert.deepEqual(collectors.map((c) => [c.source, c.failed > 0]).sort(), [['hangs', true], ['ok', false], ['throws', true]]);
  assert.doesNotMatch(warnings.join('\n') + failure.message + JSON.stringify(checks), /private detail/);
});
