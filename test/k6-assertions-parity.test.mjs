// tier: integration
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { k6ApiLaunch } from '../dist/executors/load/k6-api-launch.js';
import { runNativeApi } from '../dist/journey/api-native-run.js';

const binary = process.env.MINIPERF_NATIVE_K6_BINARY ?? process.env.MINIPERF_K6_PATH;

test('native k6 preserves a failed extraction with telemetry and stops only the affected visit', {
  timeout: 30000, skip: !binary && 'Requires native k6',
}, async (t) => {
  const prior = process.env.MINIPERF_K6_PATH;
  process.env.MINIPERF_K6_PATH = binary;
  t.after(() => {
    if (prior === undefined) delete process.env.MINIPERF_K6_PATH;
    else process.env.MINIPERF_K6_PATH = prior;
  });
  const calls = [];
  let issued = 0;
  const server = createServer((req, res) => {
    calls.push([req.method, req.url]);
    if (req.url === '/orders') {
      issued++;
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(issued === 2 ? {} : { id: 'private-' + issued }));
    } else res.end('received');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const yaml = `version: 1
execution: [{executor: http, scenario: books, iterations: 3}]
scenarios:
  books:
    steps:
      - id: create
        request:
          method: POST
          url: ${base}/orders
          status: 201
          extract: {receipt: '$.id'}
      - id: fetch
        request:
          url: ${base}/item
          status: 200
          query: {order: '\${receipt}'}
`;
  const samples = [];
  const result = await runNativeApi(yaml, 'k6', { signal: t.signal, allowGenerated: true, sample: row => samples.push(row) });
  assert.equal(result.ok, false);
  assert.deepEqual(result.observed, { requests: 5, failed: 1 });
  const post = ['POST', '/orders'];
  assert.deepEqual(calls, [post, ['GET', '/item?order=private-1'], post, post, ['GET', '/item?order=private-3']]);
  assert.deepEqual(samples.map(({ label, passed, responseCode }) => [label, passed, responseCode]), [
    ['create', true, '201'], ['fetch', true, '200'], ['create', false, '201'],
    ['create', true, '201'], ['fetch', true, '200'],
  ]);
  assert.doesNotMatch(JSON.stringify({ samples, result }), /private-/);
});

test('k6 correlation checks need an outstanding matching extraction and cannot replace a status check', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'k6-correlation-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const point = (metric, value, tags, marker = 'extract:0:create') => ({
    type: 'Point', metric, data: { time: '2026-03-19T13:00:00Z', value, tags, metadata: { miniperf_portable_v1: marker } },
  });
  const duration = point('http_req_duration', 1, { name: 'create', status: '201', expected_response: 'true' });
  const status = point('checks', 1, { check: 'create HTTP 201' });
  const correlation = { check: 'MiniPerf correlation' };
  const failed = point('checks', 0, correlation);
  const verdict = point('miniperf_extract', 0, { name: 'create' });
  async function launch(points) {
    const cwd = await mkdtemp(join(dir, 'run-'));
    return k6ApiLaunch({
      cwd, signal: t.signal, requestIds: ['create'], sample() {},
      summary: { users: 1, iterations: 1, requests: 1, runtimeCalls: 0 },
      async run() {
        await writeFile(join(cwd, 'k6-results.json'), points.map(row => JSON.stringify(row)).join('\n'));
        return 99;
      },
    });
  }
  assert.deepEqual(await launch([duration, status, failed, verdict]), { requests: 1, failed: 1 });
  for (const points of [
    [duration, failed, verdict],
    [duration, status, failed, failed, verdict],
    [duration, status, point('checks', 0, correlation, 'extract:1:create'), verdict],
    [duration, status, point('checks', 1, correlation), verdict],
    [duration, status, failed, point('miniperf_extract', 1, { name: 'create' })],
    [duration, status, point('checks', 0, { check: 'unrelated' }), verdict],
  ]) await assert.rejects(launch(points), /Invalid k6 result stream/);
});
