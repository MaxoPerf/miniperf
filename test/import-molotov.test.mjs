// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importMolotov } from '../dist/executors/import-molotov.js';

// Recorded by MiniPerf's Molotov 2.6 hook against a loopback HTTP server.
// The scenario started first, but its result was written last.
const ok = {
  workerId: '2802938',
  kind: 'request',
  label: 'http://127.0.0.1:43347/ok',
  timestampMs: 1797204353513,
  elapsedMs: 4.846828989684582,
  outcome: 'passed',
  code: '200',
  message: 'OK',
};
const unavailable = {
  workerId: '2802938',
  kind: 'request',
  label: 'http://127.0.0.1:43347/error',
  timestampMs: 1797204353518,
  elapsedMs: 1.77678931504488,
  outcome: 'failed_error_code',
  code: '503',
  message: 'Service Unavailable',
};
const assertion = {
  workerId: '2802938',
  kind: 'transaction',
  label: 'journey',
  timestampMs: 1797204353512,
  elapsedMs: 8.93457792699337,
  outcome: 'failed_assertion',
  code: 'AssertionError',
  message: 'missing',
};
const exchange = {
  kind: 'exchange',
  label: unavailable.label,
  timestampMs: unavailable.timestampMs,
  elapsedMs: unavailable.elapsedMs,
  code: '503',
  message: unavailable.message,
  method: 'GET',
  url: unavailable.label,
  status: 503,
  requestHeaders: { authorization: 'Bearer private' },
  responseHeaders: {},
  requestBody: null,
  responseBody: { prefix: 'cHJpdmF0ZQ==', length: 7 },
};
const encode = (...rows) => Buffer.from(rows.map((row) => JSON.stringify(row)).join('\r\n'));
const read = (data) => [...importMolotov(data, 's', 'shop')];

// feature: executors/molotov
test('Molotov preserves real timestamps, worker identity, fractional timings and both outcomes at EOF', () => {
  const results = read(encode(ok, unavailable, exchange, assertion));
  assert.equal(results.length, 3);
  const base = {
    kind: 'observation',
    scenarioId: 's',
    scenarioRef: 'shop',
    executor: 'molotov',
    workerId: '2802938',
    evidenceAvailability: 'unavailable',
  };
  assert.deepEqual(results, [
    {
      ...base,
      timestamp: ok.timestampMs,
      timestampMs: ok.timestampMs,
      label: 'http://127.0.0.1:43347/********',
      sampleKind: 'request',
      outcome: 'passed',
      elapsedMs: ok.elapsedMs,
      responseCode: '200',
    },
    {
      ...base,
      timestamp: unavailable.timestampMs,
      timestampMs: unavailable.timestampMs,
      label: 'http://127.0.0.1:43347/********',
      sampleKind: 'request',
      outcome: 'failed_error_code',
      elapsedMs: unavailable.elapsedMs,
      responseCode: '503',
      error: { code: '503', message: 'Service Unavailable' },
    },
    {
      ...base,
      timestamp: assertion.timestampMs,
      timestampMs: assertion.timestampMs,
      label: 'journey',
      sampleKind: 'transaction',
      outcome: 'failed_assertion',
      elapsedMs: assertion.elapsedMs,
      error: { code: 'AssertionError', message: 'missing' },
    },
  ]);
});

test('scenario-only observations need no fabricated HTTP status or request', () => {
  const results = [
    ...importMolotov(
      encode(
        { ...assertion, workerId: '1', outcome: 'passed', code: '', message: '', elapsedMs: 0 },
        { ...assertion, workerId: '2', outcome: 'failed_error_code', code: 'TimeoutError', message: '' },
      ),
      's',
    ),
  ];
  assert.deepEqual(
    results.map((r) => r.workerId),
    ['1', '2'],
  );
  for (const sample of results) {
    assert.equal(sample.sampleKind, 'transaction');
    assert.ok(!('responseCode' in sample || 'scenarioRef' in sample || 'concurrency' in sample));
  }
  assert.equal(results[0].elapsedMs, 0);
  assert.equal(results[1].error.code, 'TimeoutError');
});

test('Molotov worker readings apply across processes without counting gauge rows as scenarios', () => {
  const gauges = workers => ({ kind: 'workers', workers });
  const results = read(encode(gauges(3), ok, assertion, gauges(0), { ...assertion, workerId: '2' }));
  assert.deepEqual(results.map(r => r.concurrency), [3, 3, 0]);
  assert.ok(results[0].partitionId);
  assert.equal(new Set(results.map(r => r.partitionId)).size, 1);
  assert.notEqual(read(encode(gauges(3), assertion))[0].partitionId, results[0].partitionId);
  for (const workers of [-1, 0.1, null, '1']) assert.throws(() => read(encode(gauges(workers), ok)), /Molotov/);
  assert.throws(() => read(encode(gauges(1))), /No Molotov observations/);
});

test('private labels, messages and captured exchanges stay out of imported samples', () => {
  const rows = read(
    encode(
      {
        ...unavailable,
        label: 'https://user:private@example.test/private?token=private#private',
        message: 'Bearer private\nCookie: abc=private\n\x1b[31mred',
      },
      exchange,
      { ...assertion, message: 'email=private\nAuthorization: private' },
    ),
  );
  assert.equal(rows.length, 2);
  assert.doesNotMatch(JSON.stringify(rows), /private|cHJpdmF0ZQ==|requestHeaders|responseBody/);
  assert.doesNotMatch(rows[0].error.message, /[\x00-\x1f]/);
});

test('malformed, incomplete and contradictory Molotov rows fail without reflecting raw data', () => {
  for (const data of [
    Buffer.alloc(0),
    Buffer.from(' \n'),
    Buffer.from([255]),
    encode(exchange),
    Buffer.from('{"private":'),
    Buffer.from(JSON.stringify(ok) + '\n{"private":'),
    Buffer.from(JSON.stringify(ok).replace('"200"', '"503","code":"200"')),
    Buffer.alloc(8 * 1024 * 1024 + 1, 32),
    ...[
      { kind: 'private' },
      { label: '' },
      { label: 'not-a-url' },
      { label: 'file:///private' },
      { timestampMs: null },
      { timestampMs: -1 },
      { timestampMs: 1.5 },
      { elapsedMs: '1' },
      { elapsedMs: -1 },
      { workerId: 'private' },
      { message: 42 },
      { outcome: 'failed_assertion' },
      { code: '000' },
      { code: '503' },
      { code: 'private' },
      { outcome: 'failed_error_code' },
    ].map((edit) => encode({ ...ok, ...edit })),
    encode({ ...assertion, outcome: 'passed' }),
    encode({ ...assertion, outcome: 'failed_error_code' }),
    encode({ ...assertion, code: 'private: hidden' }),
    encode({ ...assertion, code: '' }),
    encode(ok, { ...exchange, method: null }),
    encode(ok, { ...exchange, status: 200 }),
  ])
    assert.throws(
      () => read(data),
      (error) => /Molotov/.test(error.message) && !error.message.includes('private'),
    );
});

if (process.env.MINIPERF_MOLOTOV_PATH)
  test(
    'real Molotov replay matches request and scenario results after the target stops',
    { timeout: 30000 },
    async (t) => {
      const { loadExecutors } = await import('../dist/executors/load.js');
      const { runSchedule } = await import('../dist/scheduler.js');
      const dir = await mkdtemp(join(tmpdir(), 'molotov-import-'));
      t.after(() => rm(dir, { recursive: true, force: true }));
      const server = createServer((req, res) => {
        res.writeHead(req.url === '/error' ? 503 : 200);
        res.end('books');
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const root = 'http://127.0.0.1:' + server.address().port;
      const script = join(dir, 'scenario.py');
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
        await writeFile(
          script,
          `from molotov import scenario
@scenario()
async def journey(session):
    async with session.get("${root}/ok") as result:
        assert result.status == 200
    async with session.get("${root}/error") as result:
        assert result.status == 200, "missing"
`,
        );
        const module = await loadExecutors.molotov.create(
          {
            scenarioId: 's',
            scenarioName: 'shop',
            artifactsDir: dir,
            projectDir: dir,
            iterations: 1,
            concurrency: 1,
            captureErrorBodies: true,
            scenario: { script },
          },
          context,
        );
        await runSchedule([{ modules: [module] }], { context, signal: context.signal, checkIntervalMs: 25 });
      } finally {
        server.closeAllConnections();
        server.close();
        await once(server, 'close');
      }
      const out = (await readdir(dir)).find((name) => name.startsWith('molotov-'));
      const saved = await readFile(join(dir, out, 'samples.jsonl'));
      assert.match(saved.toString(), /"kind":\s*"exchange"/);
      const replay = read(saved);
      assert.deepEqual(
        live.map((e) => e.outcome),
        ['passed', 'failed_error_code', 'failed_assertion'],
      );
      assert.deepEqual(live.map(e => e.responseCode), ['200', '503', undefined]);
      // Each independent replay has its own gauge partition.
      const withoutPartition = ({ partitionId, ...event }) => event;
      assert.deepEqual(
        replay.map(withoutPartition),
        live.map(withoutPartition).map((e) => ({
          ...e,
          evidenceAvailability: 'unavailable',
          ...(e.sampleKind === 'request' && {
            label: root + '/********',
          }),
        })),
      );
    },
  );
