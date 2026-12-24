// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { importNewman } from '../dist/executors/import-newman.js';
import { caseEvents, readNewmanCase } from '../dist/executors/functional/readers.js';

// Newman 6.2.1 JSON reporter, loopback collection. Omit scripts, resolved
// requests, bodies and unrelated counters. Cursor IDs shortened for readability.
const fixture = {
  run: {
    error: null,
    timings: { started: 1797204305980, completed: 1797204306160 },
    stats: { requests: { total: 6, pending: 0, failed: 1 }, assertions: { total: 3, pending: 0, failed: 2 } },
    failures: [
      { at: 'assertion:0 in test-script', cursor: { httpRequestId: 'b' }, error: { name: 'AssertionError' } },
      { at: 'assertion:0 in test-script', cursor: { httpRequestId: 'c' }, error: { name: 'TypeError' } },
      { at: 'test-script', cursor: { httpRequestId: 'd' }, error: { name: 'TypeError' } },
      { at: 'request', cursor: { httpRequestId: 'f' }, error: { name: 'Error' } },
    ],
    executions: [
      {
        item: { name: 'pass' },
        cursor: { httpRequestId: 'a' },
        response: { code: 200, responseTime: 27, responseSize: 18 },
        assertions: [{ assertion: 'status', skipped: false }],
      },
      {
        item: { name: 'assertion' },
        cursor: { httpRequestId: 'b' },
        response: { code: 200, responseTime: 3, responseSize: 18 },
        assertions: [
          {
            assertion: 'status',
            skipped: false,
            error: {
              name: 'AssertionError',
              index: 0,
              test: 'status',
              message: 'expected response to have status code 201 but got 200',
              stack:
                'AssertionError: expected response to have status code 201 but got 200\n   at Object.eval sandbox-script.js:1:2)',
            },
          },
        ],
      },
      {
        item: { name: 'error' },
        cursor: { httpRequestId: 'c' },
        response: { code: 200, responseTime: 3, responseSize: 18 },
        assertions: [
          { assertion: 'runtime', skipped: false, error: { name: 'TypeError', message: 'fixture exception' } },
        ],
      },
      {
        item: { name: 'script' },
        cursor: { httpRequestId: 'd' },
        response: { code: 200, responseTime: 7, responseSize: 18 },
        testScript: [{ error: { name: 'TypeError', message: 'uncaught', timestamp: 1797204306118, stacktrace: [] } }],
      },
      {
        item: { name: 'noassert' },
        cursor: { httpRequestId: 'e' },
        response: { code: 404, responseTime: 6, responseSize: 18 },
      },
      { item: { name: 'closed' }, cursor: { httpRequestId: 'f' }, requestError: { code: 'ECONNRESET' } },
    ],
  },
};
const identity = { scenarioId: 'api', scenarioRef: 'books', executor: 'newman' };
const read = (value) => [...importNewman(Buffer.from(JSON.stringify(value)), 'api', 'books')];

test('Newman imports each execution once with the live functional verdict and observed response size', () => {
  const { executions, timings } = fixture.run;
  const events = read(fixture);
  const live = executions.map((item) => readNewmanCase(item, timings.started));
  assert.deepEqual(
    events.map(({ timestampSource, evidenceAvailability, bytes, ...rest }) => rest),
    caseEvents(live, identity),
  );
  assert.ok(
    events.every(
      (e) => e.timestampSource === 'run' && e.timestamp === timings.started && e.evidenceAvailability === 'unavailable',
    ),
  );
  const samples = events.filter((e) => e.sampleKind === 'transaction');
  assert.deepEqual(
    samples.map((e) => e.outcome),
    ['passed', 'failed_assertion', 'unclassified', 'unclassified', 'passed', 'unclassified'],
  );
  assert.deepEqual(
    samples.map((e) => e.bytes),
    [18, 18, 18, 18, 18, undefined],
  );
  assert.deepEqual(
    samples.map((e) => e.responseCode),
    ['200', '200', '200', '200', '404', undefined],
  );
  assert.deepEqual(
    samples.map((e) => e.elapsedMs),
    [27, 3, 3, 7, 6, null],
  );
  assert.equal(samples[5].failureObserved, true);
});

test('matching MiniPerf request receipts retain the actual clock and zero differs from unavailable', () => {
  const report = structuredClone(fixture);
  const [first, second] = report.run.executions;
  const timestamp = report.run.timings.started + 10;
  first.miniperfRequest = { id: 'a', timestamp };
  first.response.responseTime = 0;
  first.response.responseSize = 0;
  second.item.name = 'pass';
  delete second.response.responseTime;
  delete second.response.responseSize;
  const rows = [...importNewman(Buffer.from(JSON.stringify(report)), 'api')];
  assert.ok(rows.every((e) => !Object.hasOwn(e, 'scenarioRef')));
  assert.equal(rows[1].timestampSource, 'request');
  assert.equal(rows[1].timestampMs, timestamp);
  assert.equal(rows[1].bytes, 0);
  assert.equal(rows[1].elapsedMs, 0);
  assert.equal(rows[3].timestampSource, 'run');
  assert.equal(rows[3].label, 'pass');
  assert.equal(rows[3].elapsedMs, null);
  assert.equal(Object.hasOwn(rows[3], 'bytes'), false);
});

test('Newman import excludes request and response data, scripts, attachment paths and credentials', () => {
  const report = structuredClone(fixture);
  const [first, second] = report.run.executions;
  first.item.name = 'book password=private-label';
  first.item.event = [{ script: { exec: ['throw Error("private-script")'] } }];
  first.request = { url: 'https://example.org/private-url', header: [{ key: 'Cookie', value: 'private-cookie' }] };
  first.response.stream = { data: 'private-stream' };
  first.miniperfRequest = { id: 'a', timestamp: report.run.timings.completed, url: 'private-receipt' };
  second.assertions[0].error.message = 'AssertionError Authorization: Bearer private-message';
  second.assertions[0].error.stack = '\u001b[31massert token=private-stack\u001b[0m';
  assert.doesNotMatch(JSON.stringify(read(report)), /private-|\\u001b/);
});

test('malformed or incomplete Newman reports fail without emitting partial success or raw input', () => {
  const invalid = (data) =>
    assert.throws(
      () => importNewman(data, 'api').next(),
      (e) => /Newman/.test(e.message) && !e.message.includes('private-'),
    );
  for (const data of [
    Buffer.from(''),
    Buffer.from('{"private-detail"'),
    Buffer.from([255]),
    Buffer.from('{}'),
    Buffer.alloc(16 * 1024 * 1024 + 1),
  ])
    invalid(data);
  for (const mutate of [
    (r) => delete r.timings.started,
    (r) => delete r.timings.completed,
    (r) => (r.timings.completed = 1),
    (r) => (r.error = { message: 'private-failure' }),
    (r) => (r.executions = []),
    (r) => r.executions.pop(),
    (r) => (r.stats.requests.pending = 1),
    (r) => (r.stats.assertions.failed = 0),
    (r) => (r.failures = []),
    (r) => (r.failures[0].cursor.httpRequestId = 'a'),
    (r) => (r.executions[5].cursor.httpRequestId = 'a'),
    (r) => delete r.executions[5].requestError,
    (r) => (r.executions[5].item.name = ''),
    (r) => (r.executions[0].response = {}),
    (r) => (r.executions[4].response.code = '200'),
    (r) => (r.executions[4].response.responseTime = -1),
    (r) => (r.executions[4].response.responseSize = 0.1),
    (r) => (r.executions[1].assertions[0].error = 'private-error'),
    (r) => (r.executions[4].miniperfRequest = { id: 'e', timestamp: r.timings.completed + 1 }),
    (r) => (r.executions[4].miniperfRequest = { id: 'a', timestamp: r.timings.started }),
  ]) {
    const value = structuredClone(fixture);
    mutate(value.run);
    invalid(Buffer.from(JSON.stringify(value)));
  }
});

test('pre-request failures link by ref, while repeated labels still produce independent executions', () => {
  const report = structuredClone(fixture);
  const { executions, failures, stats } = report.run;
  executions.push({
    item: { name: 'pass' },
    cursor: { ref: 'setup', httpRequestId: 'g' },
    response: { code: 200, responseTime: 9 },
    prerequestScript: [{ error: { name: 'TypeError', message: 'setup failed' } }],
  });
  stats.requests.total++;
  failures.push({ at: 'prerequest-script', cursor: { ref: 'setup' }, error: { name: 'TypeError' } });
  assert.deepEqual(
    read(report)
      .filter((e) => e.label === 'pass' && e.kind === 'functional-case')
      .map((e) => e.status),
    ['passed', 'broken'],
  );
  failures[0].cursor.ref = 'setup';
  assert.throws(() => read(report), /Newman/);
});

test('Newman imports an item once when its scripts send their own requests', () => {
  // Stock JSON report shape: one row per request, each repeating the item and its assertions.
  const row = { item: { name: 'status' }, cursor: { ref: 'first', httpRequestId: 'z' }, response: { code: 200, responseTime: 5 },
    assertions: [{ assertion: 'status', error: { name: 'AssertionError', message: 'differs' } }] };
  const report = { collection: fixture.collection, run: { timings: fixture.run.timings,
    stats: { requests: { total: 4, failed: 0 }, assertions: { total: 2, failed: 2 } },
    error: null, failures: [{ cursor: row.cursor, error: {} }, { cursor: { ref: 'second', httpRequestId: 'y' }, error: {} }], executions: [row, row, row, { ...row, cursor: { ref: 'second', httpRequestId: 'y' } }] } };
  assert.equal(read(report).filter(event => event.kind === 'observation').length, 2);
});
