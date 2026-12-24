// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { bundleJourney } from '../dist/journey/bundle.js';
import { readMonitors, resolveMonitors, startMonitors } from '../dist/journey/monitors.js';

// feature: commands/monitor cliFlags/allow-monitor projectKeys/monitors
const exec = promisify(execFile);
const options = { timeout: 60000, skip: process.platform === 'win32' };

async function serve(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((done) => (server.closeAllConnections(), server.close(done))));
  return 'http://127.0.0.1:' + server.address().port;
}
async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ml-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('HTTP 429 with Retry-After delays the next poll of every query transport and is counted', options, async (t) => {
  const calls = { prometheus: [], elasticsearch: [], datadog: [] };
  const origin = await serve(t, (request, response) => {
    const kind = request.url.startsWith('/api/v1/query?query=lag')
      ? 'prometheus'
      : request.url.startsWith('/queues/')
        ? 'elasticsearch'
        : 'datadog';
    calls[kind].push(Date.now());
    response.writeHead(429, { 'retry-after': '1' });
    response.end('slow down');
  });
  process.env.ML_KEY = 'key';
  t.after(() => delete process.env.ML_KEY);
  const dir = await scratch(t);
  const common = { metric: 'lag', unit: 'count', interval: '20ms' };
  const warnings = [];
  const monitors = await startMonitors(
    readMonitors(
      {
        prometheus: [{ ...common, label: 'p', endpoint: origin, query: 'lag' }],
        elasticsearch: [{ ...common, label: 'e', endpoint: origin, index: 'queues', field: 'lag', aggregation: 'max' }],
        datadog: [{ ...common, label: 'd', endpoint: origin, query: 'max:lag{*}', apiKeyEnv: 'ML_KEY', queryKeyEnv: 'ML_KEY' }],
      },
      dir,
    ),
    {
      directory: dir,
      signal: new AbortController().signal,
      permissions: ['datadog'],
      warning: (text) => warnings.push(text),
    },
  );
  await delay(600);
  assert.deepEqual(Object.values(calls).map((times) => times.length), [1, 1, 1]);
  await delay(900);
  for (const [kind, times] of Object.entries(calls)) {
    assert.equal(times.length, 2, kind);
    assert.ok(times[1] - times[0] >= 990, kind + ' waited ' + (times[1] - times[0]));
  }
  // The final poll after the work honours the wait too.
  await monitors.finish(false);
  assert.deepEqual(Object.values(calls).map((times) => times.length), [2, 2, 2]);
  const report = JSON.parse(await readFile(join(dir, 'monitor-results.json'), 'utf8'));
  assert.deepEqual(
    report.collectors.map((row) => [row.polls, row.failed, row.rateLimited]),
    [[2, 2, 2], [2, 2, 2], [2, 2, 2]],
  );
  assert.ok(!JSON.stringify([report, warnings]).includes('slow down'));
});

test('one dash and two dashes grant a monitor alike, and monitor latency stays out of request latency', options, async (t) => {
  const origin = await serve(t, (request, response) => {
    if (!request.url.startsWith('/api/v1/')) return response.end('ok');
    setTimeout(
      () => response.end(JSON.stringify({ status: 'success', data: { resultType: 'vector', result: [{ metric: {}, value: [Date.now() / 1000, '1'] }] } })),
      1500,
    );
  });
  const dir = await scratch(t);
  const file = join(dir, 'shop.yaml');
  await writeFile(
    file,
    stringify({
      execution: [{ scenario: 'shop', executor: 'http' }],
      scenarios: { shop: { steps: [{ request: { url: origin + '/orders' } }] } },
      monitors: {
        prometheus: [{ label: 'queue', metric: 'lag', endpoint: origin, query: 'lag' }],
        command: [{ label: 'queue', metric: 'depth', unit: 'count', command: ['/usr/bin/printf', '1'] }],
        criteria: [{ source: 'queue', metric: 'lag', above: 5 }],
      },
    }),
  );
  for (const [index, flag] of [['-allow-monitor', 'command'], ['--allow-monitor=command'], ['-allow-monitor=command']].entries()) {
    const out = join(dir, 'out-' + index);
    await exec(process.execPath, ['dist/cli.js', 'run', file, '--frozen', '--output', out, ...flag], { timeout: 30000 });
    const report = JSON.parse(await readFile(join(out, 'monitor-results.json'), 'utf8'));
    assert.ok(report.collectors.every((row) => row.polls >= 1 && row.failed === 0));
    const summary = JSON.parse((await exec(process.execPath, ['dist/cli.js', 'inspect', out], { timeout: 30000 })).stdout);
    // The monitor took 1.5 s to answer. The one request is measured without it.
    assert.equal(summary.summary.count, 1);
    assert.ok(summary.summary.maxRtMs < 1500, 'request latency ' + summary.summary.maxRtMs);
  }
});

test('include pins cover the file only; a resolved secret reaches no config, pin or bundle', options, async (t) => {
  const secret = 'sentinel-s3cr3t';
  const dir = await scratch(t);
  const source = stringify({
    monitorVersion: 1,
    parameters: { queue: { type: 'identifier' } },
    connections: { store: { endpoint: 'http://127.0.0.1:9090', tokenEnv: 'STORE_TOKEN' } },
    services: [
      {
        module: 'monitoring',
        prometheus: [{ connection: 'store', label: 'queue', metric: 'lag', unit: 'milliseconds', query: 'lag{q="{{queue}}"}', interval: '2s' }],
        criteria: [{ source: 'queue', metric: 'lag', above: '1s' }],
      },
    ],
  });
  const sha256 = createHash('sha256').update(source).digest('hex');
  await writeFile(join(dir, 'lag.yaml'), source);
  const monitors = { include: [{ path: 'lag.yaml', as: 'shop', sha256, with: { queue: { env: 'QUEUE' } } }] };
  const file = join(dir, 'shop.yaml');
  await writeFile(
    file,
    stringify({
      execution: [{ scenario: 'shop', executor: 'http' }],
      scenarios: { shop: { steps: [{ request: { url: 'http://127.0.0.1:1/' } }] } },
      monitors,
    }),
  );
  Object.assign(process.env, { STORE_TOKEN: secret, QUEUE: 'orders' });
  t.after(() => (delete process.env.STORE_TOKEN, delete process.env.QUEUE));
  const read = readMonitors(monitors, dir);
  assert.deepEqual([...read.files], [['lag.yaml', sha256]]);
  const service = resolveMonitors(read, process.env);
  assert.equal(service.prometheus[0].query, 'lag{q="orders"}');
  assert.equal(service.prometheus[0].interval, '2s');
  assert.ok(!JSON.stringify(service).includes(secret));
  const bundle = bundleJourney(file);
  assert.deepEqual(Object.keys(bundle.files).sort(), ['lag.yaml', 'shop.yaml']);
  const exported = Object.values(bundle.files).map((content) => Buffer.from(content, 'base64').toString('utf8')).join();
  assert.ok(!JSON.stringify(bundle).includes(secret) && !exported.includes(secret));
});
