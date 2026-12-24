// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MonitorCriteria, monitorTimeline } from '../dist/monitor-criteria.js';
import { evaluateMonitoring } from '../dist/monitor-replay.js';

const sample = (ts, value, metric = 'lag', unit = 'milliseconds') => ({ source: 'queue', metric, ts, value, unit });
function run(rule, samples, end) {
  const stops = [], warnings = [];
  const criteria = new MonitorCriteria(
    [{ module: 'monitoring', criteria: [{ source: 'queue', metric: 'lag', ...rule }] }],
    0,
    (verdict) => stops.push(verdict),
    (message) => warnings.push(message),
  );
  for (const s of samples) criteria.add(s, 0);
  const verdict = criteria.finish(end ?? Math.round(samples.at(-1)?.ts * 1000));
  const checks = criteria.reports();
  return { verdict, stops, warnings, checks, timeline: monitorTimeline(checks) };
}

test('a strict second boundary reports value, limit, unit, time and source', () => {
  for (const [unit, values, limit] of [['milliseconds', [999, 1000, 1001], 1000], ['seconds', [0.999, 1, 1.001], 1]]) {
    const samples = values.map((value, i) => sample(10 + i, value, 'lag', unit));
    assert.deepEqual(run({ above: '1s' }, samples.slice(0, 2)).timeline, []);
    const { verdict, checks, timeline } = run({ above: '1s' }, samples);
    assert.ok(verdict);
    assert.equal(checks[0].source, 'queue');
    assert.deepEqual(timeline, [{
      name: 'Monitor queue.lag > 1s', policy: 'fail', source: 'queue', metric: 'lag', comparison: '>', threshold: limit,
      reason: 'threshold', detail: `observed ${values[2]} ${unit} at 12`, unit, ts: 12, observed: values[2], since: 12,
    }]);
  }
});

test('a transient spike recovers, a sustained breach records when it began, grace skips the start', () => {
  const spike = [sample(1, 5000), sample(2, 10), sample(3, 5000), sample(4, 10)];
  assert.equal(run({ above: 1000, for: '2s' }, spike).verdict, undefined);
  const held = [sample(1, 10), sample(2, 5000), sample(3, 5000), sample(4, 5000)];
  const [breach] = run({ above: 1000, for: '2s' }, held).timeline;
  assert.equal(breach.since, 2);
  assert.equal(breach.ts, 4);
  assert.equal(run({ above: 1000, grace: '5s' }, [sample(1, 9000), sample(7, 10)]).verdict, undefined);
});

test('percentiles and each series are judged separately with their own scope', () => {
  const window = [sample(1, 10), sample(2, 10), sample(3, 5000)];
  assert.equal(run({ above: 1000, window: '10s', reducer: 'p50' }, window).verdict, undefined);
  assert.equal(run({ above: 1000, window: '10s', reducer: 'p99' }, window).timeline[0].observed, 5000);
  const { timeline } = run({ above: 1000 }, [sample(1, 10, 'lag{q=a}'), sample(1, 2000, 'lag{q=b}')]);
  assert.deepEqual(timeline.map((b) => b.metric), ['lag{q=b}']);
});

test('warn records the breach without failing, stop asks the run to stop', () => {
  const warn = run({ above: 1, policy: 'warn' }, [sample(1, 2)]);
  assert.equal(warn.verdict, undefined);
  assert.equal(warn.warnings.length, 1);
  assert.equal(warn.timeline[0].policy, 'warn');
  const stop = run({ above: 1, policy: 'stop' }, [sample(1, 2)]);
  assert.equal(stop.stops.length, 1);
  assert.equal(stop.timeline[0].policy, 'stop');
});

test('missing evidence is its own reason and sorts last without a sample', () => {
  const criteria = new MonitorCriteria(
    [{ module: 'monitoring', criteria: [{ source: 'queue', metric: 'none', above: '1s' }, { source: 'queue', metric: 'lag', above: 1 }] }],
    0,
    () => {},
  );
  criteria.add(sample(5, 2), 0);
  criteria.finish(5000);
  const timeline = monitorTimeline(criteria.reports());
  assert.deepEqual(timeline.map((b) => [b.metric, b.reason, b.ts, b.threshold]), [['lag', 'threshold', 5, 1], ['none', 'unavailable', undefined, 1000]]);
});

test('replay returns the same timeline and the CLI prints it', async (t) => {
  const recording = {
    version: 1,
    endMs: 2000,
    services: [{ module: 'monitoring', criteria: [{ source: 'queue', metric: 'lag', above: '1s' }] }],
    events: [{ service: 0, sample: sample(2, 1001) }],
  };
  assert.equal(evaluateMonitoring(recording).timeline[0].observed, 1001);
  const dir = await mkdtemp(join(tmpdir(), 'breach-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'monitor-replay.json');
  await writeFile(file, JSON.stringify(recording));
  const cli = new URL('../dist/cli.js', import.meta.url).pathname;
  const { code, stdout } = await new Promise((resolve) =>
    execFile(process.execPath, [cli, 'monitor', 'replay', file, '--timeline'], (error, stdout) => resolve({ code: error?.code ?? 0, stdout })),
  );
  assert.equal(code, 3);
  assert.equal(stdout, '1970-01-01T00:00:02.000Z [fail] queue.lag observed 1001 milliseconds (limit > 1000) observed 1001 milliseconds at 2\n');
});
