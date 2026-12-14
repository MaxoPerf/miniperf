import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGatling395 } from '../dist/executors/classic/gatling-legacy.js';
import { createReplayReader, countsUnmeasuredReplayConnect } from '../dist/executors/replay.js';

const log = [
  'RUN\torders.Check\tcheck\t900\t\t3.9.5',
  'USER\torders\tSTART\t900',
  'REQUEST\tshop,cart\topen\t1000\t1014\tOK',
  'REQUEST\tshop,cart\tpay\t1020\t1028\tKO\tstatus found 503',
  'GROUP\tshop,cart\t1000\t1028\t22\tKO',
  'GROUP\tshop\t1000\t1028\t22\tKO',
  'REQUEST\t\topen\t1030\t1040\tOK',
  'USER\torders\tEND\t1040',
].join('\n');

test('auto-detected Gatling text counts every native request once and ignores group summaries', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gatling-text-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'simulation.log');
  await writeFile(file, log);
  const events = [];
  const reader = createReplayReader({ scenarioId: 'orders', 'data-file': file }, true);
  await reader.poll({ signal: t.signal, emit: async row => events.push(row) }, true);
  const native = parseGatling395(Buffer.from(log));
  assert.equal(events.length, 3);
  assert.deepEqual(events.map(({ label, groups, timestampMs, elapsedMs, outcome }) =>
    ({ label, groups, timestampMs, elapsedMs, passed: outcome === 'passed' })),
  native.map(({ message, ...row }) => row));
  assert.ok(events.every(e => e.sampleKind === 'transaction' && countsUnmeasuredReplayConnect(e)));
  assert.equal(events[1].failureObserved, true);
  assert.equal(events[1].responseCode, '503');
  assert.equal(events[1].kind, 'replay-unclassified');
});

test('completed Gatling text preserves the pre-3.4 user column offset and redacts group names', async t => {
  const events = [];
  const reader = createReplayReader({ scenarioId: 'orders', 'data-file': 'simulation.log', 'data-format': 'gatling-text' });
  const legacy = 'RUN\tfixture\t3.3.1\nREQUEST\t4\tshop,token=private-value\topen\t1000\t1014\tOK';
  await reader.completed(Buffer.from(legacy), { signal: t.signal, emit: async row => events.push(row) });
  assert.equal(events.length, 1);
  assert.equal(events[0].label, 'open');
  assert.equal(events[0].groups[0], 'shop');
  assert.equal(events[0].groups.length, 2);
  assert.doesNotMatch(JSON.stringify(events), /private-value/);
});

test('malformed grouped requests cannot vanish during completed replay', async t => {
  for (const bad of ['cart\topen\t1000\t999\tOK', 'cart\topen\t1000\t1001\t?']) {
    const reader = createReplayReader({ scenarioId: 'orders', 'data-file': 'simulation.log' });
    await assert.rejects(reader.completed(Buffer.from('RUN\tfixture\t3.9.5\nREQUEST\t' + bad),
      { signal: t.signal, emit: async () => assert.fail('Unexpected sample') }), /Gatling/);
  }
});
