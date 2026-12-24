// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importTsung } from '../dist/executors/import-tsung.js';
import { tsungExecutor } from '../dist/executors/classic/tsung.js';
import { ResultAggregator } from '../dist/results.js';

// Captured Tsung 1.8.0 text protocol output from a local two-request session.
const header = '#date;pid;id;http method;host;URL;HTTP status;size;duration;transaction;match;error;tag\n';
const ok = '1796951198.292277;<0.175.0>;1;get;127.0.0.1;/ok;200;124;8.318;-;;;\n';
const bad = '1796951198.293158;<0.175.0>;1;get;127.0.0.1;/bad;503;141;0.775;-;;;\n';
const dump = header + ok + bad;
const read = (text) => [...importTsung(Buffer.from(text), 'store', 'Shop')];
function row(changes) {
  const values = ok.trimEnd().split(';');
  return Object.assign(values, changes).join(';') + '\n';
}

test('Tsung protocol dump preserves individual request measurements, statuses and labels', () => {
  const events = read(dump);
  assert.deepEqual(events, read(dump.replaceAll('\n', '\r\n')));
  assert.deepEqual(events, read(ok + bad));
  const common = {
    kind: 'observation',
    scenarioId: 'store',
    scenarioRef: 'Shop',
    executor: 'tsung',
    sampleKind: 'request',
    evidenceAvailability: 'unavailable',
  };
  assert.deepEqual(events, [
    {
      ...common,
      label: '127.0.0.1/ok',
      timestamp: 1796951198292,
      timestampMs: 1796951198292,
      elapsedMs: 8.318,
      bytes: 124,
      responseCode: '200',
      outcome: 'passed',
    },
    {
      ...common,
      label: '127.0.0.1/bad',
      timestamp: 1796951198293,
      timestampMs: 1796951198293,
      elapsedMs: 0.775,
      bytes: 141,
      responseCode: '503',
      outcome: 'failed_error_code',
      error: { code: '503', message: 'HTTP 503' },
    },
  ]);
  const agg = new ResultAggregator();
  for (const sample of events) agg.add(sample);
  const stats = agg.snapshot({ sampleKind: 'request' });
  assert.equal(stats.count, 2);
  assert.equal(stats.bytes, 265);
  assert.deepEqual(stats.responseCodes, { 200: 1, 503: 1 });
});

test('fractional times are truncated to milliseconds without rounding the epoch and duplicates remain distinct', () => {
  const line = row({ 0: '1.001', 7: '0', 8: '0' });
  const events = [...importTsung(Buffer.from(line + line), 's')];
  assert.equal(events.length, 2);
  assert.equal(events[0].timestampMs, 1001);
  assert.equal(events[0].elapsedMs, 0);
  assert.equal(events[0].bytes, 0);
  assert.ok(!('scenarioRef' in events[0]));
});

test('match and error markers keep unknown outcomes and omit private text', () => {
  for (const field of [10, 11]) {
    const [event] = read(
      row({ [field]: 'private', 5: '/ok?password=private&other=private#private', 9: 'private', 12: 'private' }),
    );
    assert.equal(event.kind, 'replay-unclassified');
    assert.equal(event.failureObserved, true);
    assert.equal(event.outcomeAvailability, 'unavailable');
    assert.equal(event.outcome, undefined);
    assert.equal(event.responseCode, '200');
    assert.doesNotMatch(JSON.stringify(event), /private/);
  }
  assert.doesNotMatch(JSON.stringify(read(row({ 5: '/token=private' }))), /private/);
});

test('missing samples, wrong formats, truncated or malformed records never manufacture observations or echo inputs', () => {
  for (const text of [
    '',
    header,
    'stats: users 1 1\n',
    header.replace('size', 'bits') + ok,
    bad.trimEnd(),
    ok + bad.trimEnd(),
    ok.replace(';get;', ';get;extra;'),
    Buffer.concat([Buffer.from(ok.slice(0, -1)), Buffer.from([255, 10])]),
    'a'.repeat(65537) + '\n',
    ...[
      { 0: '' },
      { 0: '-1' },
      { 0: '1e2' },
      { 0: '9007199254740992' },
      { 3: '' },
      { 4: '' },
      { 5: '' },
      { 5: '/bad\u0000private' },
      { 6: '' },
      { 6: '599.1' },
      { 6: '600' },
      { 7: '' },
      { 7: '-1' },
      { 7: '1.1' },
      { 7: 'Infinity' },
      { 8: '' },
      { 8: 'NaN' },
      { 8: '0x10' },
      { 8: '-5' },
      { 8: 'private' },
    ].map(row),
  ])
    assert.throws(
      () => read(text),
      (e) => /tsung/i.test(e.message) && !e.message.includes('private'),
    );
});

test(
  'live Tsung drain and offline import agree on one protocol dump with an empty companion',
  { skip: process.platform === 'win32', timeout: 10000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'tsung-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    // Reproduce Tsung's on-disk layout without a target, network or installation.
    const path = join(root, 'fixture.mjs');
    await writeFile(
      path,
      `#!/usr/bin/env node
import {mkdirSync,writeFileSync} from 'node:fs';
mkdirSync('logs/session');
writeFileSync('logs/session/tsung-123456.dump','');
writeFileSync('logs/session/tsung.dump',${JSON.stringify(dump)});
`,
      { mode: 0o700 },
    );
    const events = [];
    const ctx = { signal: t.signal, emit: async (e) => events.push(e), reportFailure: () => {} };
    const task = tsungExecutor.create(
      {
        scenarioId: 'store',
        scenarioName: 'Shop',
        moduleSettings: { path },
        artifactsDir: root,
        concurrency: 1,
        'hold-for': '1s',
        scenario: { requests: ['http://127.0.0.1/ok'] },
      },
      ctx,
    );
    try {
      await task.prepare(ctx);
      await task.startup(ctx);
      while (!(await task.check(ctx))) await new Promise((r) => setTimeout(r, 10));
    } finally {
      await task.shutdown(ctx);
    }
    assert.deepEqual(events, read(dump));
  },
);
