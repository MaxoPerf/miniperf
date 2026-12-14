import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { CriteriaExit, RunCriteria } from '../dist/run-criteria.js';

const rule = { source: 'orders', metric: 'lag', above: '1s' };
function check(options, stop = assert.fail, warn) {
  const services = [{ module: 'monitoring', criteria: [{ ...rule, ...options }] }];
  return new RunCriteria({ services, reporting: [], executions: [] }, stop, undefined, warn);
}
function point(check, ts, value, unit = 'milliseconds') {
  check.addMonitoring({ source: rule.source, metric: rule.metric, ts, value, unit });
}
function fails(c, pattern, endMs) {
  assert.throws(
    () => c.finish(undefined, endMs),
    (e) => {
      assert.ok(e instanceof CriteriaExit);
      assert.equal(e.exitCode, 3);
      assert.match(e.message, pattern);
      return true;
    },
  );
}

test('rolling checks trim the left boundary, deduplicate cached polls and reduce in source units', () => {
  for (const [reducer, expected] of [
    ['min', 999],
    ['mean', 1000],
    ['max', 1001],
    ['p50', 999],
    ['p95', 1001],
    ['p100', 1001],
  ]) {
    const c = check({ window: '2s', reducer, when: 'end', above: 0 });
    point(c, 1, 2000);
    point(c, 2, 999);
    point(c, 3, 1001);
    point(c, 3, 1001);
    assert.equal(c.reports()[0].triggered, false);
    fails(c, new RegExp(reducer + '.*2s.*observed ' + expected + ' milliseconds at 3'), 3000);
  }
  const exact = check({ window: '2s', reducer: 'mean' });
  point(exact, 2, 0.999, 'seconds');
  point(exact, 3, 1.001, 'seconds');
  exact.finish();
  const decimal = check({ above: '100ms', window: '10s', reducer: 'mean' });
  for (const t of [1, 2, 3]) point(decimal, t, 0.1, 'seconds');
  decimal.finish();
});

test('grace excludes startup readings from both rolling evidence and sustained duration', () => {
  const stops = [];
  const c = check({ grace: '1s', window: '5s', reducer: 'mean', for: '1s', policy: 'stop' }, (e) => stops.push(e));
  point(c, 7, 9000);
  point(c, 8, 999);
  point(c, 9, 1003);
  assert.deepEqual(stops, []);
  point(c, 10, 1001);
  assert.equal(stops.length, 1);
  fails(c, /observed 1001 milliseconds at 10/);
  const short = check({ grace: '1s' });
  point(short, 10, 1001);
  fails(short, /unavailable.*grace/);
});

test('end checks allow recovery, evaluate at recorded run end and reject stale windows', () => {
  const c = check({ when: 'end' });
  point(c, 1, 1001);
  point(c, 2, 1000);
  c.finish();
  const options = { when: 'end', window: '5s', reducer: 'max' };
  const recovered = check(options);
  point(recovered, 1, 1001);
  point(recovered, 2, 999);
  recovered.finish(undefined, 6000);
  const empty = check(options);
  point(empty, 1, 0);
  fails(empty, /unavailable.*window/, 6000);
  const warnings = [];
  const advisory = check({ when: 'end', policy: 'warn' }, assert.fail, (message) => warnings.push(message));
  point(advisory, 2, 1001);
  assert.deepEqual(warnings, []);
  advisory.finish();
  assert.match(warnings[0], /observed 1001/);
});

test('collection gaps interrupt windows and required evidence cannot be recovered silently', () => {
  for (const required of [true, false]) {
    const c = check({ when: 'end', window: '20s', reducer: 'max', required });
    point(c, 1, 1001);
    c.monitoringGap('orders', 'lag');
    point(c, 2, 0);
    if (required) fails(c, /collection gap/);
    else c.finish();
  }
  const invalid = check({ above: 10 });
  point(invalid, 1, 0, 'not-a-unit');
  fails(invalid, /unavailable/);
});

test('overfull windows fail closed instead of silently truncating the evidence', () => {
  const c = check({ window: '10s', reducer: 'min', when: 'end' });
  for (let i = 0; i <= 4096; i++) point(c, i / 1000, 0);
  fails(c, /unavailable.*window/);
});

test('incomplete or incompatible window, grace and final rules fail before load', () => {
  for (const options of [
    { window: '1s' },
    { reducer: 'min' },
    { window: '0ms', reducer: 'mean' },
    { window: '1s', reducer: 'p101' },
    { window: '1s', reducer: 'sum' },
    { grace: 100 },
    { when: 'sometimes' },
    { when: 'end', for: '1s' },
    { when: 'end', policy: 'stop' },
  ])
    assert.throws(() => check(options), /monitor/i);
});

test('a session fails on a final percentile after closing its SDK collector and a successful workload', async (t) => {
  const { runSession } = await import('../dist/session.js');
  const { compilePlan } = await import('../dist/plan.js');
  const dir = await mkdtemp(join(tmpdir(), 'monitor-final-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'input.jtl');
  await writeFile(file, 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,checkout,200,OK,true\n');
  const config = {
    execution: [{ executor: 'external-results-loader', 'data-file': file }],
    services: [
      {
        module: 'monitoring',
        fixture: [{ label: 'orders', metric: 'lag', unit: 'milliseconds' }],
        criteria: [{ ...rule, when: 'end', window: '1m', reducer: 'p95' }],
      },
    ],
  };
  let closed = false;
  await assert.rejects(
    runSession(compilePlan(config), config, {
      projectDir: dir,
      monitorPermissions: ['fixture'],
      monitorSources: {
        fixture: {
          create() {
            const poll = async () => 1001;
            poll.close = async () => {
              closed = true;
            };
            return poll;
          },
        },
      },
    }),
    (e) => {
      assert.equal(closed, true, e.stack);
      assert.ok(e instanceof CriteriaExit);
      assert.equal(e.exitCode, 3);
      assert.match(e.message, /orders.lag > 1s .*p95 over 1m.*at end: observed 1001/);
      return true;
    },
  );
});
