// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { importDotnet } from '../dist/executors/import-dotnet.js';
import { dotnetCase } from '../dist/executors/functional/dotnet-results.js';
import { caseEvents } from '../dist/executors/functional/readers.js';

const identity = { scenarioId: 'suite', scenarioRef: 'Register', executor: 'external-results-loader' };
const encode = (rows) => Buffer.from(rows.map((row) => JSON.stringify(row) + '\n').join(''));
const read = (data) => [...importDotnet(data, identity.scenarioId, identity.scenarioRef)];
const worker = { workerId: 'worker_2', workerAdmittedAtMs: 1796997536913, iteration: 2 };
const current = {
  ...worker,
  timestampMs: 1796997537091,
  startTimeMs: 1796997537026,
  label: 'Fixture::Failure',
  elapsedMs: 55.769,
  status: 'failed',
  failureKind: 'assertion',
  message: 'Expected 2',
};

test('current .NET report projection matches the live normalized cases and transactions', () => {
  const callbacks = [
    [
      'nunit',
      {
        result: 'Passed',
        name: 'Witness',
        classname: 'Fixture',
        duration: '0.1314',
        start: '2026-12-11T13:58:57.026Z',
      },
    ],
    [
      'nunit',
      {
        result: 'Failed',
        name: 'Failure',
        classname: 'Fixture',
        duration: '0.055769',
        message: 'Expected 2',
        stacktrace: 'at Fixture.Failure()',
      },
    ],
    ['xunit', { result: 'Skipped', name: 'Suite.Skip', classname: 'Suite', message: 'intentional' }],
    [
      'xunit',
      {
        result: 'Failed',
        name: 'Suite.Bad',
        classname: 'Suite',
        exception: 'System.Exception',
        message: 'Unexpected error',
        duration: 0,
      },
    ],
    [
      'xunit',
      {
        result: 'Failed',
        name: 'Suite.Check',
        classname: 'Suite',
        exception: 'Xunit.Sdk.EqualException',
        message: 'Values differ',
        duration: 0.023,
      },
    ],
    ['nunit', { result: 'Inconclusive', name: 'Maybe', classname: 'Fixture' }],
  ];
  const rows = callbacks.map(([executor, callback], i) =>
    dotnetCase({ ...worker, callback, timestampMs: current.timestampMs + i }, executor),
  );
  const events = read(encode(rows));
  assert.deepEqual(
    events,
    rows.flatMap((row) =>
      caseEvents([row], identity).map((event) => ({
        ...event,
        ...worker,
        ...(row.startTimeMs !== null && { startTimeMs: row.startTimeMs }),
        timestampSource: 'case',
        evidenceAvailability: 'unavailable',
      })),
    ),
  );
  assert.deepEqual(
    events.filter((e) => e.kind === 'functional-case').map((e) => e.status),
    ['passed', 'failed', 'skipped', 'failed', 'failed', 'unknown'],
  );
  assert.deepEqual(
    events.filter((e) => e.sampleKind === 'transaction').map((e) => e.outcome),
    ['passed', 'failed_assertion', 'unclassified', 'failed_assertion', 'unclassified'],
  );
  assert.deepEqual(
    events.filter((e) => e.kind === 'replay-unclassified').map((e) => e.failureObserved),
    [true, undefined],
  );
});

// Saved, older MiniPerf case-events.ndjson rows. NUnit reported a start,
// xUnit did not. The later scheduler added worker admission before iteration.
test('legacy .NET rows preserve measured times, null durations and absent worker metadata', () => {
  const rows = [
    {
      workerId: 'worker_1',
      label: 'Fixture::Witness',
      status: 'passed',
      elapsedMs: 131.853,
      startTimeMs: 1796996077852,
      timestampMs: 1796996077985,
      failureKind: null,
      message: null,
      stacktrace: null,
    },
    {
      workerId: 'worker_1',
      label: 'Fixture::Fixture.Skips',
      status: 'skipped',
      elapsedMs: null,
      startTimeMs: null,
      timestampMs: 1796996086065,
      failureKind: null,
      message: 'intentional',
      stacktrace: null,
    },
    {
      workerId: 'worker_1',
      workerAdmittedAtMs: 1796997536913,
      timestampMs: 1796997537216,
      startTimeMs: 1796997537084,
      label: 'Fixture::Witness',
      elapsedMs: 131.39999999999998,
      status: 'passed',
    },
  ];
  const data = Buffer.from(encode(rows).toString().replaceAll('\n', '\r\n'));
  const events = [...importDotnet(data, 'test')];
  assert.equal(events.length, 5);
  assert.ok(events.every((e) => !('iteration' in e) && !('scenarioRef' in e)));
  assert.equal(events[0].timestamp, rows[0].timestampMs);
  assert.equal(events[1].startTimeMs, rows[0].startTimeMs);
  assert.equal(events[2].elapsedMs, null);
  assert.ok(!('startTimeMs' in events[2]) && !('workerAdmittedAtMs' in events[2]));
  assert.equal(events[4].workerAdmittedAtMs, rows[2].workerAdmittedAtMs);
});

test('.NET duplicate cases remain distinct, and sensitive fields are sanitized before projection', () => {
  const row = {
    ...current,
    label: 'Fixture::Case(password=PRIVATE)',
    message: '\x1b[31mBearer PRIVATE\x1b[0m',
    stacktrace: 'at https://user:PRIVATE@example.test/path/PRIVATE?ticket=PRIVATE\n  token=PRIVATE',
  };
  const events = read(encode([row, row]));
  assert.equal(events.length, 4);
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE|\\u001b/);
  assert.ok(events[1].error.message);
  assert.deepEqual(events[0], events[2]);
});

test('.NET imports reject missing times, inconsistent outcomes and malformed records without echoing inputs', () => {
  const line = encode([current]).toString();
  for (const data of [
    Buffer.alloc(0),
    Buffer.from('\n'),
    Buffer.from('PRIVATE\n'),
    Buffer.from(line.trim()),
    Buffer.from([255, 10]),
    Buffer.from(line.replace('"status":', '"sta\\u0074us":"passed","status":')),
    ...[
      { workerId: 'worker_0' },
      { workerId: 'worker_2147483648' },
      { workerAdmittedAtMs: undefined },
      { timestampMs: Number.MAX_SAFE_INTEGER },
      { workerId: 'PRIVATE' },
      { workerAdmittedAtMs: -1 },
      { iteration: 0 },
      { iteration: 1.5 },
      { timestampMs: undefined },
      { timestampMs: null },
      { timestampMs: -1 },
      { timestampMs: '1234' },
      { timestampMs: 1.25 },
      { startTimeMs: current.timestampMs + 1 },
      { workerAdmittedAtMs: current.timestampMs + 1 },
      { elapsedMs: '12' },
      { elapsedMs: -1 },
      { elapsedMs: {} },
      { status: 'passed' },
      { status: 'skipped' },
      { status: 'unexpected' },
      { failureKind: 'error-code' },
      { label: '' },
      { label: '  ' },
      { message: { PRIVATE: true } },
      { stacktrace: 3 },
      { callback: { result: 'Passed' } },
      { extra: 'PRIVATE' },
    ].map((change) => encode([{ ...current, ...change }])),
  ])
    assert.throws(
      () => read(data),
      (error) => /\.NET/.test(error.message) && !error.message.includes('PRIVATE'),
    );
});
