// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { bundleJourney } from '../dist/journey/bundle.js';
import { startMonitors, readMonitors } from '../dist/journey/monitors.js';
import { evaluateMonitoring } from '../dist/monitor-replay.js';
import { loadInspection } from '../dist/inspect.js';

const exec = promisify(execFile);
const options = { timeout: 60000, skip: process.platform === 'win32' };

// A queue that lags only once the application has been exercised.
async function fake(t, lag = () => ({ orders: 1001 })) {
  const state = { hits: 0, polls: 0 };
  const server = createServer((request, response) => {
    if (!request.url.startsWith('/api/v1/query')) {
      state.hits++;
      return response.end('ok');
    }
    state.polls++;
    const result = Object.entries(state.hits ? lag(state) : { orders: 1 }).map(([queue, value]) => ({
      metric: { __name__: 'lag', queue },
      value: [Date.now() / 1000 - 0.01, String(value)],
    }));
    response.end(JSON.stringify({ status: 'success', data: { resultType: 'vector', result } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((done) => server.close(done)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  return { state, origin };
}

async function project(t, origin, monitors) {
  const dir = await mkdtemp(join(tmpdir(), 'jm-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'shop.yaml');
  await writeFile(
    file,
    stringify({
      execution: [{ scenario: 'shop', executor: 'http' }],
      scenarios: { shop: { steps: [{ request: { url: origin + '/orders' } }] } },
      monitors,
    }),
  );
  return { dir, file };
}

const template = (origin) =>
  stringify({
    monitorVersion: 1,
    parameters: { limit: { type: 'duration', default: '1s' } },
    services: [
      {
        module: 'monitoring',
        prometheus: [
          { label: 'queue', metric: 'lag', unit: 'milliseconds', endpoint: origin, query: 'lag', reducer: 'each' },
        ],
        criteria: [{ source: 'queue', metric: 'lag', above: '{{limit}}' }],
      },
    ],
  });

async function run(dir, file, ...flags) {
  const out = join(dir, 'out-' + flags.length);
  const result = await exec(process.execPath, ['dist/cli.js', 'run', file, '--frozen', '--output', out, ...flags], {
    timeout: 30000,
  }).then(
    (done) => ({ code: 0, ...done }),
    (error) => error,
  );
  return { ...result, out };
}

test('an included queue check fails only the lagging series with exit 3, after a final poll', options, async (t) => {
  const { origin } = await fake(t, () => ({ orders: 1001, billing: 1000 }));
  const { dir, file } = await project(t, origin, { include: [{ path: 'lag.yaml', as: 'shop' }], replay: true });
  await writeFile(join(dir, 'lag.yaml'), template(origin));
  const result = await run(dir, file);
  assert.equal(result.code, 3, result.stderr);
  const report = JSON.parse(await readFile(join(result.out, 'monitor-results.json'), 'utf8'));
  assert.deepEqual(
    report.checks.map((check) => [check.name.includes('{queue=orders}'), check.triggered]),
    [
      [true, true],
      [false, false],
    ],
  );
  assert.equal(report.collectors[0].failed, 0);
  assert.match(result.stderr, /queue=orders.*observed 1001 milliseconds/);
  const replay = JSON.parse(await readFile(join(result.out, 'monitor-replay.json'), 'utf8'));
  assert.equal(evaluateMonitoring(replay).exitCode, 3);
  const { runVerdict } = await loadInspection(result.out);
  assert.deepEqual(runVerdict, { status: 'failed', exit_code: 3, reason: 'criterion_failed', criterion: { rule: 1 } });
  assert.deepEqual(Object.keys(bundleJourney(file).files).sort(), ['lag.yaml', 'shop.yaml']);
});

test('a passing limit exits 0 and a series that stops reporting fails the run', options, async (t) => {
  const { origin } = await fake(t, () => ({ orders: 1000, billing: 5 }));
  const include = [{ path: 'lag.yaml', as: 'shop' }];
  const passing = await project(t, origin, { include });
  await writeFile(join(passing.dir, 'lag.yaml'), template(origin));
  const ok = await run(passing.dir, passing.file);
  assert.equal(ok.code, 0, ok.stderr);

  let first = true;
  const gone = await fake(t, () => (first ? ((first = false), { orders: 1, billing: 1 }) : { orders: 1 }));
  const vanished = await project(t, gone.origin, { include });
  // The baseline poll already sees both series.
  gone.state.hits = 1;
  await writeFile(join(vanished.dir, 'lag.yaml'), template(gone.origin));
  const result = await run(vanished.dir, vanished.file);
  assert.equal(result.code, 3, result.stderr);
  assert.match(result.stderr, /billing.*evidence unavailable/);
});

// feature: projectKeys/monitors cliFlags/allow-monitor
test('command monitors need a grant and a stop policy ends the run before load', options, async (t) => {
  const { origin, state } = await fake(t);
  const monitors = {
    command: [
      {
        label: 'queue',
        metric: 'depth',
        unit: 'count',
        reducer: 'each',
        command: ['/usr/bin/printf', '%s', '{"orders":7,"billing":1}'],
      },
    ],
    criteria: [{ source: 'queue', metric: 'depth', above: 5, policy: 'stop' }],
  };
  const { dir, file } = await project(t, origin, monitors);
  const denied = await run(dir, file);
  assert.equal(denied.code, 1);
  assert.match(denied.stderr, /--allow-monitor command/);
  const stopped = await run(dir, file, '--allow-monitor', 'command');
  assert.equal(stopped.code, 3, stopped.stderr);
  assert.match(stopped.stderr, /\{orders\}.*observed 7 count/);
  const verdict = (await loadInspection(stopped.out)).runVerdict;
  assert.deepEqual([verdict.status, verdict.exit_code, verdict.reason], ['failed', 3, 'criterion_failed']);
  const reused = await run(dir, file, '--allow-monitor', 'command');
  assert.equal(reused.code, 1);
  assert.match(reused.stderr, /new results directory/);
  assert.equal(state.hits, 0);
});

test('only partition 0 polls, misspelled criteria fail before polling and outages raise alerts', options, async (t) => {
  const { origin, state } = await fake(t);
  const dir = await mkdtemp(join(tmpdir(), 'jm-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = { label: 'queue', metric: 'lag', endpoint: origin, query: 'lag', interval: '20ms' };
  const read = (extra, row = source) => readMonitors({ prometheus: [row], ...extra }, dir);
  const base = { directory: dir, signal: new AbortController().signal };
  assert.equal(await startMonitors(read(), { ...base, partition: { index: 1, count: 2 } }), undefined);
  await assert.rejects(
    startMonitors(read({ criteria: [{ source: 'queue', metric: 'lagg', above: 1 }] }), base),
    /no matching source/,
  );
  assert.equal(state.polls, 0);
  const warnings = [];
  const monitors = await startMonitors(
    read({}, { ...source, endpoint: 'http://127.0.0.1:1' }),
    { ...base, partition: { index: 0, count: 2 }, warning: (text) => warnings.push(text) },
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(await monitors.finish(false), undefined);
  assert.equal(warnings.filter((text) => text.startsWith('Collector alert:')).length, 1);
  const report = JSON.parse(await readFile(join(dir, 'monitor-results.json'), 'utf8'));
  assert.ok(report.collectors[0].failed >= 3);
});

for (const [name, setup, pattern] of [
  ['a failing plugin cleanup', async () => ({ close: () => { throw Error('private'); } }), /close failed/],
  ['a recording that cannot be saved', async (dir) => ({ after: () => writeFile(join(dir, 'monitor-replay.json'), 'x') }), /EEXIST/],
]) {
  test(name + ' still leaves monitor-results.json and then fails loudly', options, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'jm-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const kind = 'orders:lag';
    const row = { label: 'queue', metric: 'lag', unit: 'milliseconds', interval: '20ms', timeout: '1s' };
    const extra = await setup(dir);
    const sources = { [kind]: { create: () => Object.assign(async () => 1, extra.close ? { close: extra.close } : {}) } };
    const monitors = await startMonitors(
      readMonitors({ [kind]: [row], replay: true, criteria: [{ source: 'queue', metric: 'lag', above: 5 }] }, dir),
      { directory: dir, signal: new AbortController().signal, permissions: [kind], sources },
    );
    await extra.after?.();
    await assert.rejects(monitors.finish(false), pattern);
    const report = JSON.parse(await readFile(join(dir, 'monitor-results.json'), 'utf8'));
    assert.equal(report.version, 1);
    assert.equal(report.checks.length, 1);
  });
}

test('a passing journey run leaves a completed verdict that inspect reads, and a failed one exits 3', options, async (t) => {
  const { origin } = await fake(t, () => ({ orders: 1 }));
  const monitors = {
    command: [{ label: 'queue', metric: 'depth', unit: 'count', reducer: 'each', command: ['/usr/bin/printf', '%s', '{"orders":1}'] }],
    criteria: [{ source: 'queue', metric: 'depth', above: 5, policy: 'stop' }],
  };
  const { dir, file } = await project(t, origin, monitors);
  const passed = await run(dir, file, '--allow-monitor', 'command');
  assert.equal(passed.code, 0, passed.stderr);
  const inspected = JSON.parse((await exec(process.execPath, ['dist/cli.js', 'inspect', passed.out], { timeout: 30000 })).stdout);
  assert.deepEqual(inspected.run_verdict, { status: 'completed', exit_code: 0, reason: 'completed' });
  const failing = await project(t, origin, { ...monitors, criteria: [{ source: 'queue', metric: 'depth', above: 0, policy: 'stop' }] });
  const failed = await run(failing.dir, failing.file, '--allow-monitor', 'command');
  assert.equal(failed.code, 3, failed.stderr);
  const verdict = JSON.parse((await exec(process.execPath, ['dist/cli.js', 'inspect', failed.out], { timeout: 30000 })).stdout).run_verdict;
  assert.deepEqual([verdict.status, verdict.exit_code], ['failed', 3]);
});
