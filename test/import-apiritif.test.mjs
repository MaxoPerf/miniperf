// tier: integration
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { apiritifCases, prepareApiritif } from '../dist/executors/functional/apiritif-iterations.js';
import { caseEvents } from '../dist/executors/functional/readers.js';
import { readNativeReport } from '../dist/executors/import-snapshot.js';
import { importApiritif } from '../dist/executors/import-apiritif.js';

// Captured from generated iterations.ldjson, Apiritif 1.1.3 and pytest 8.3.4.
const fixture = `{"test_case": "test_requests", "status": "PASSED", "start_time": 1797204352.8001566, "duration": 0.08321142196655273, "error_msg": null}
{"test_case": "test_requests", "status": "FAILED", "start_time": 1797204352.8859694, "duration": 0.003598451614379883, "error_msg": "Regex '^ready' didn't find anything in text 'no'"}
`;
const sample = JSON.parse(fixture.split('\n')[0]);
const encode = value => JSON.stringify({ ...sample, ...value }) + '\n';

test('replays generated Apiritif iterations with native labels, timing, outcome and no inferred HTTP fields', () => {
  const events = [...importApiritif(Buffer.from(fixture), 'one', 'checkout')];
  assert.deepEqual(events.map(event => [event.kind, event.timestampMs, event.elapsedMs, event.status ?? event.outcome]), [
    ['functional-case', 1797204352800, sample.duration * 1000, 'passed'],
    ['observation', 1797204352800, sample.duration * 1000, 'passed'],
    ['functional-case', 1797204352886, 0.003598451614379883 * 1000, 'failed'],
    ['observation', 1797204352886, 0.003598451614379883 * 1000, 'failed_assertion'],
  ]);
  assert.equal(events[2].caseName, 'test_generated.test_requests');
  assert.match(events[3].error.message, /Regex .* in text \[REDACTED\]/);
  for (const event of events) {
    assert.equal(event.scenarioId, 'one');
    assert.equal(event.scenarioRef, 'checkout');
    assert.equal(event.label, 'test_generated::test_requests');
    assert.equal(event.executor, 'external-results-loader');
    assert.equal(event.evidenceAvailability, 'unavailable');
    assert.equal(event.timestampSource, 'case');
    for (const name of ['responseCode', 'workerId', 'iteration', 'latencyMs', 'bytes']) {
      assert.ok(!Object.hasOwn(event, name));
    }
  }
});

test('preserves skipped and broken iterations, including true zero timing, without leaking diagnostics', () => {
  const rows = [
    encode({ status: 'SKIPPED', start_time: 0, duration: 0 }),
    encode({ status: 'BROKEN', error_msg: 'Authorization: Bearer private-token' }),
    encode({ status: 'FAILED', error_msg: 'bad https://host.test/private-path?q=private-query password=private-marker' }),
  ];
  const events = [...importApiritif(Buffer.from(rows.join('').replaceAll('\n', '\r\n')), 'one')];
  assert.equal(events.length, 5);
  assert.equal(events[0].status, 'skipped');
  assert.equal(events[0].timestamp, 0);
  assert.equal(events[0].elapsedMs, 0);
  assert.equal(events[1].status, 'broken');
  assert.equal(events[2].kind, 'replay-unclassified');
  assert.equal(events[2].failureObserved, true);
  assert.equal(events[4].outcome, 'failed_assertion');
  assert.ok(!JSON.stringify(events).includes('private-'));
  assert.ok(events.every(e => !Object.hasOwn(e, 'scenarioRef')));
});

test('rejects malformed, truncated or mixed-format iteration records without printing their contents', () => {
  for (const text of [
    '', '\n', fixture.trimEnd(), fixture + '{"private-marker"\n', encode({ test_case: 'different' }),
    encode({ test_suite: 'raw Apiritif report' }), encode({ status: 'UNKNOWN' }), encode({ start_time: -1 }),
    encode({ duration: -0.5 }), encode({ duration: Number.MAX_VALUE }), encode({ start_time: Number.MAX_VALUE }),
    encode({ start_time: null }), encode({ duration: undefined }), encode({ error_msg: undefined }),
    encode({}).replace('{', '{"statu\\u0073":"FAILED",'), encode({ error_msg: 'x'.repeat(1024 * 1024) }),
    encode({ error_msg: 1 }), 'null\n', Buffer.from([0xff, 10]), Buffer.alloc(16 * 1024 * 1024 + 1, 10),
  ]) {
    assert.throws(() => [...importApiritif(Buffer.from(text), 'one')], error =>
      /Apiritif/.test(error.message) && !error.message.includes('private-marker'));
  }
});

const pytest = process.env.MINIPERF_TEST_APIRITIF_PYTEST;
test('imports real Apiritif iteration output after shutting down the target', {
  timeout: 60000, skip: !pytest && 'Requires pytest with Apiritif',
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'apiritif-import-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  let visits = 0;
  const server = createServer((_req, res) => res.end(++visits === 1 ? 'ready' : 'private-body'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  let generated;
  try {
    generated = await prepareApiritif(cwd, { requests: [{ url, assert: ['^ready'] }] }, 1, 2);
    const { script } = generated;
    await promisify(execFile)(pytest, [script, '-q'], {
      cwd, timeout: 30000, signal: t.signal,
      env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd },
    });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  assert.equal(visits, 2);
  const { report, count } = generated;
  const bytes = await readFile(report);
  const nativeCases = await apiritifCases(report, count);
  assert.deepEqual(nativeCases.map(row => row.status), ['passed', 'failed']);
  assert.ok(bytes.includes('private-body'));
  const imported = [...readNativeReport('apiritif-ldjson', bytes, 'one')];
  assert.ok(!JSON.stringify(imported).includes('private-body'));
  const native = caseEvents(nativeCases, { executor: 'apiritif', scenarioId: 'one' });
  const comparable = ({ kind, timestamp, label, status, elapsedMs, outcome }) =>
    ({ kind, timestamp, label, status, elapsedMs, outcome });
  assert.deepEqual(imported.map(comparable), native.map(comparable));
  await assert.rejects(apiritifCases(report, count + 1), /recorded 2 of 3/);
});
