// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { MonitorCriteria } from '../dist/monitor-criteria.js';
import { commandSource } from '../dist/services/command-source.js';

function check(rule) {
  return new MonitorCriteria(
    [{ module: 'monitoring', criteria: [{ source: 'q', metric: 'lag', above: 10, ...rule }] }],
    0,
    assert.fail,
  );
}
const sample = (metric, ts, value) => ({ source: 'q', metric, ts, value, unit: 'count' });

test('sustained breaches are tracked per series, never by mixing them', () => {
  const rule = check({ for: '2s' });
  // Alternating spikes would look sustained if the series shared state.
  for (const [ts, a, b] of [[1, 11, 1], [2, 1, 11], [3, 11, 1], [4, 1, 11]]) {
    rule.add(sample('lag{a}', ts, a), 0);
    rule.add(sample('lag{b}', ts, b), 0);
  }
  assert.equal(rule.finish(), undefined);
  assert.deepEqual(
    rule.reports().map((r) => r.triggered),
    [false, false],
  );
});

test('a failed poll makes every series unavailable and no series means no evidence', () => {
  const rule = check({});
  rule.add(sample('lag{a}', 1, 1), 0);
  rule.add(sample('lag{b}', 1, 1), 0);
  rule.gap('q', 'lag', 0);
  assert.deepEqual(
    rule.reports().map((r) => r.unavailable),
    [true, true],
  );
  assert.match(check({}).finish().message, /no samples/);
});

test('command series reject anything but a bounded map of finite numbers', { skip: process.platform === 'win32' }, async () => {
  const read = (text) =>
    commandSource('command', { command: ['/usr/bin/printf', '%s', text], reducer: 'each' })(AbortSignal.timeout(5000));
  assert.deepEqual(await read('{"a":1,"b c":2}'), [
    { series: 'a', value: 1 },
    { series: 'b_c', value: 2 },
  ]);
  for (const text of ['1', '{}', '[1]', '{"a":"1"}', '{"a b":1,"a_b":2}'])
    await assert.rejects(read(text), /finite numeric|series/);
  assert.throws(() => commandSource('command', { command: ['/usr/bin/true'], reducer: 'sum' }), /reducer each/);
});
