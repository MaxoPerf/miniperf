// tier: unit
import test from 'node:test';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { CriteriaExit, RunCriteria } from '../dist/run-criteria.js';

// The fixture plugins are unsigned and these tests are not about signing. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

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

test('a session takes one reading after the work, so lag that rose during the run fails it', async (t) => {
  const { runSession } = await import('../dist/session.js');
  const { compilePlan } = await import('../dist/plan.js');
  const dir = await mkdtemp(join(tmpdir(), 'monitor-flush-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'input.jtl');
  await writeFile(file, 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,checkout,200,OK,true\n');
  for (const extra of [{}, { when: 'end' }]) {
    const config = {
      execution: [{ executor: 'external-results-loader', 'data-file': file }],
      services: [{
        module: 'monitoring',
        fixture: [{ label: 'orders', metric: 'lag', unit: 'milliseconds', interval: '1h' }],
        criteria: [{ ...rule, ...extra }],
      }],
    };
    let polls = 0;
    await assert.rejects(
      runSession(compilePlan(config), config, {
        projectDir: dir,
        monitorPermissions: ['fixture'],
        monitorSources: { fixture: { create: () => async () => (polls++ ? 5000 : 0) } },
      }),
      (e) => e instanceof CriteriaExit && e.exitCode === 3 && /observed 5000/.test(e.message),
    );
    assert.equal(polls, 2);
    const results = JSON.parse(await readFile(join(dir, 'monitor-results.json'), 'utf8'));
    assert.deepEqual(results.collectors, [{ source: 'orders', metric: 'lag', polls: 2, failed: 0, dropped: 0 }]);
    assert.equal(results.checks[0].triggered, true);
    await rm(join(dir, 'monitor-results.json'));
  }
});

// Two sources; the second one answers its final poll long after the first one did.
async function slowFinalPoll(t, services, config = {}, options = {}) {
  const { runSession } = await import('../dist/session.js');
  const { compilePlan } = await import('../dist/plan.js');
  const dir = options.projectDir ?? (await mkdtemp(join(tmpdir(), 'monitor-slow-')));
  if (!options.projectDir) t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'input.jtl');
  await writeFile(file, 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,checkout,200,OK,true\n');
  const full = { execution: [{ executor: 'external-results-loader', 'data-file': file }], services, ...config };
  const polls = {};
  const source = {
    create: (settings) => async () => {
      const count = (polls[settings.name] = (polls[settings.name] ?? 0) + 1);
      if (settings.name === 'slow' && count === 2) await new Promise((done) => setTimeout(done, 1500));
      return 0;
    },
  };
  await runSession(compilePlan(full), full, {
    projectDir: dir,
    monitorPermissions: ['fixture'],
    monitorSources: { fixture: source },
  });
  return { dir, polls };
}
const signal = (name) => ({ name, label: name, metric: 'lag', unit: 'milliseconds', interval: '1h' });
const healthy = (name, extra) => ({ source: name, metric: 'lag', above: '10ms', 'max-gap': '500ms', ...extra });

test('a slow final poll of one source does not age the others, live or replayed', async (t) => {
  const { evaluateMonitoring } = await import('../dist/monitor-replay.js');
  for (const extra of [{}, { when: 'end' }, { when: 'end', window: '1h', reducer: 'max' }]) {
    // The slow source's own readings are 1.5 s apart, so only its limit allows that.
    const criteria = [healthy('fast', extra), healthy('slow', { ...extra, 'max-gap': '1m' })];
    for (const services of [
      [{ module: 'monitoring', replay: true, fixture: [signal('fast'), signal('slow')], criteria }],
      ['fast', 'slow'].map((name, i) => ({
        module: 'monitoring',
        replay: true,
        fixture: [signal(name)],
        criteria: [criteria[i]],
      })),
    ]) {
      const { dir, polls } = await slowFinalPoll(t, services);
      assert.deepEqual(polls, { fast: 2, slow: 2 });
      const replay = JSON.parse(await readFile(join(dir, 'monitor-replay.json'), 'utf8'));
      assert.equal(evaluateMonitoring(replay).exitCode, 0);
    }
  }
});

// feature: workloadKeys/max-gap
test('a reading already stale when the work ended still fails', () => {
  const c = check({ 'max-gap': '1s' });
  point(c, 1, 0);
  fails(c, /stale final sample/, 2001);
  const later = check({ 'max-gap': '1s', when: 'end' });
  point(later, 5, 0);
  later.finish(undefined, 2000);
});

test('a journey run does not age one source by the final poll of another', async (t) => {
  const { readMonitors, startMonitors } = await import('../dist/journey/monitors.js');
  const dir = await mkdtemp(join(tmpdir(), 'monitor-journey-slow-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let slow = 0;
  const monitors = await startMonitors(
    readMonitors(
      { fixture: [signal('fast'), signal('slow')], criteria: [healthy('fast'), healthy('slow', { 'max-gap': '1m' })] },
      dir,
    ),
    {
      directory: join(dir, 'out'),
      signal: new AbortController().signal,
      permissions: ['fixture'],
      sources: {
        fixture: {
          create: (settings) => async () => {
            if (settings.name === 'slow' && slow++) await new Promise((done) => setTimeout(done, 1500));
            return 0;
          },
        },
      },
    },
  );
  assert.equal(await monitors.finish(false), undefined);
});

test('a plugin provisioner run takes the final reading before its services shut down', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'monitor-provider-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'node_modules', '@maxoperf'), { recursive: true });
  await symlink(resolve('packages/sdk'), join(dir, 'node_modules', '@maxoperf', 'miniperf-sdk'), 'junction');
  await cp(resolve('test/fixtures/lifecycle-plugin'), join(dir, 'node_modules', 'lifecycle-fixture'), {
    recursive: true,
  });
  let polls = 0;
  const cwd = process.cwd();
  process.chdir(dir); // the fixture writes its trace into the working directory
  t.after(() => process.chdir(cwd));
  const config = {
    settings: { plugins: ['lifecycle-fixture'], 'check-interval': '20ms' },
    provisioning: 'fixture:work',
    execution: [],
    services: [{ module: 'monitoring', fixture: [signal('orders')], criteria: [healthy('orders')] }],
  };
  const { runSession } = await import('../dist/session.js');
  const { compilePlan } = await import('../dist/plan.js');
  await assert.rejects(
    runSession(compilePlan(config), config, {
      projectDir: dir,
      monitorPermissions: ['fixture'],
      monitorSources: { fixture: { create: () => async () => (polls++ ? 5000 : 0) } },
    }),
    (e) => e instanceof CriteriaExit && e.exitCode === 3 && /observed 5000/.test(e.message),
  );
  assert.equal(polls, 2);
});
