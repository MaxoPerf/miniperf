// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importLocust } from '../dist/executors/import-locust.js';

const row = {
  kind: 'request',
  label: 'Browse',
  timestampMs: 1711000000000,
  elapsedMs: 6.25,
  outcome: 'passed',
  code: '200',
  message: '',
  size: 0,
  users: 2,
  status: 200,
};
const encode = (...rows) => Buffer.from(rows.map((value) => JSON.stringify(value)).join('\r\n'));
const read = (data) => [...importLocust(data, 's', 'shop')];

test('Locust request import retains native timing, zero metrics and failure classification', () => {
  const [ok, assertion, network] = read(
    encode(
      row,
      { ...row, elapsedMs: 0, outcome: 'failed_assertion', code: '500', message: 'Missing title' },
      {
        ...row,
        status: 0,
        size: null,
        users: null,
        outcome: 'failed_error_code',
        code: '500',
        message: 'Connection refused',
      },
    ),
  );
  assert.deepEqual(ok, {
    kind: 'observation',
    timestamp: row.timestampMs,
    timestampMs: row.timestampMs,
    label: 'Browse',
    scenarioId: 's',
    scenarioRef: 'shop',
    sampleKind: 'request',
    executor: 'locust',
    elapsedMs: 6.25,
    bytes: 0,
    concurrency: 2,
    partitionId: ok.partitionId,
    responseCode: '200',
    outcome: 'passed',
    evidenceAvailability: 'unavailable',
  });
  assert.ok(ok.partitionId);
  assert.deepEqual(assertion, {
    ...ok,
    elapsedMs: 0,
    outcome: 'failed_assertion',
    error: { code: '500', message: 'Missing title' },
  });
  for (const key of ['responseCode', 'bytes', 'partitionId', 'concurrency']) assert.ok(!(key in network));
  assert.equal(network.outcome, 'failed_error_code');
  assert.deepEqual(network.error, { code: '500', message: 'Connection refused' });
});

test('labels and errors are redacted and captured bodies never become samples', () => {
  const request = {
    ...row,
    label: '/shop?token=hidden',
    outcome: 'failed_error_code',
    status: 503,
    code: '503',
    message: 'Bearer hidden\nCookie: abc=hidden\n\x1b[31mred',
  };
  const exchange = {
    kind: 'exchange',
    label: request.label,
    timestampMs: request.timestampMs,
    elapsedMs: request.elapsedMs,
    code: '503',
    status: 503,
    message: request.message,
    method: 'GET',
    url: 'http://localhost/?secret=hidden',
    requestHeaders: { authorization: 'hidden' },
    responseHeaders: {},
    requestBody: null,
    responseBody: { prefix: 'aGlkZGVu', length: 6 },
  };
  const samples = [...importLocust(encode(request, exchange), 's')];
  assert.equal(samples.length, 1);
  assert.equal(samples[0].scenarioRef, undefined);
  assert.equal(samples[0].evidenceAvailability, 'unavailable');
  assert.doesNotMatch(JSON.stringify(samples), /hidden|aGlkZGVu/);
  assert.match(samples[0].label, /\*{8}/);
  assert.doesNotMatch(samples[0].error.message, /[\x00-\x1f]/);
  assert.match(samples[0].error.message, /REDACTED/);
});

test('bad Locust inputs fail without disclosing invalid records or inventing samples', () => {
  const invalid = (e) => /Locust/.test(e.message) && !e.message.includes('hidden');
  for (const data of [
    Buffer.alloc(0),
    Buffer.from(' \n'),
    Buffer.from('{"hidden":'),
    Buffer.from([255]),
    encode(null),
    encode({ kind: 'worker', stats: [] }),
    encode({ kind: 'exchange' }),
    encode(row, { ...row, kind: 'exchange' }),
    encode({ num_requests: 3 }),
    ...[
      { kind: 'transaction' },
      { label: '' },
      { timestampMs: undefined },
      { timestampMs: -1 },
      { elapsedMs: null },
      { elapsedMs: -1 },
      { elapsedMs: '12' },
      { users: 0.1 },
      { size: -1 },
      { status: 999 },
      { outcome: 'hidden' },
      { message: {} },
      { code: 'hidden' },
    ].map((change) => encode(row, { ...row, ...change })),
  ])
    assert.throws(() => read(data), invalid);
});

if (process.env.MINIPERF_LOCUST_PATH)
  test('offline import matches a real MiniPerf Locust run after the server stops', { timeout: 30000 }, async (t) => {
    const { loadExecutors } = await import('../dist/executors/load.js');
    const { runSchedule } = await import('../dist/scheduler.js');
    const dir = await mkdtemp(join(tmpdir(), 'locust-import-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const server = createServer((req, res) => {
      res.writeHead(req.url === '/error' ? 503 : 200);
      res.end('books');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const live = [];
    const controller = new AbortController();
    const context = {
      signal: AbortSignal.any([controller.signal, t.signal]),
      reportFailure: (e) => controller.abort(e),
      emit: async (event) => {
        if (event.kind === 'observation') live.push(event);
      },
    };
    try {
      const module = await loadExecutors.locust.create(
        {
          scenarioId: 's',
          scenarioName: 'shop',
          artifactsDir: dir,
          projectDir: dir,
          iterations: 3,
          captureErrorBodies: true,
          scenario: {
            'default-address': 'http://127.0.0.1:' + server.address().port,
            requests: ['/ok', { url: '/check', assert: ['missing'] }, '/error'],
          },
        },
        context,
      );
      await assert.rejects(
        runSchedule([{ modules: [module] }], { context, signal: context.signal, checkIntervalMs: 25 }),
        /locust exited 1/,
      );
    } finally {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    }
    const out = (await readdir(dir)).find((name) => name.startsWith('locust-'));
    const saved = await readFile(join(dir, out, 'samples.jsonl'));
    assert.match(saved.toString(), /"kind":\s*"exchange"/);
    const replay = read(saved);
    assert.deepEqual(
      live.map((e) => e.outcome),
      ['passed', 'failed_assertion', 'failed_error_code'],
    );
    assert.deepEqual(
      replay,
      live.map((e) => ({
        ...e,
        partitionId: replay[0].partitionId,
        executor: 'locust',
        evidenceAvailability: 'unavailable',
      })),
    );
  });
