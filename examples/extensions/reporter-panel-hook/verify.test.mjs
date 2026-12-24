// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import plugin from './index.mjs';

const { reporters, panels, hooks } = plugin.contributions;
const selection = { schemaVersion: '1.0.0', sampleKind: 'transaction', outcome: 'all', window: 'run', count: 3, knownFailures: 1, p95Ms: 12.34, p99Ms: null };

async function captured(run) {
  const lines = [];
  const original = console.log;
  console.log = line => lines.push(line);
  try { await run(); } finally { console.log = original; }
  return lines;
}

test('the reporter counts outcomes per session and flushes once', async () => {
  const first = reporters.outcomes.create({});
  const second = reporters.outcomes.create({});
  for (const outcome of ['passed', 'passed', 'failed_assertion']) first.onSample({ outcome });
  second.onSample({ outcome: 'passed' });
  assert.deepEqual(await captured(async () => { await first.flush(); await first.flush(); }), ['Outcomes failed_assertion=1 passed=2']);
  assert.deepEqual(await captured(() => second.flush()), ['Outcomes passed=1']);
});

test('the panel never prints an unmeasured figure as zero and stops on abort', () => {
  assert.equal(panels.slow.renderView(selection, new AbortController().signal), 'Slow check: 3 samples, p95 12.3 ms, p99 unavailable');
  assert.throws(() => panels.slow.renderView(selection, AbortSignal.abort()), { name: 'AbortError' });
});

test('the hook runs on cleanup after cancellation and refuses a non-cleanup teardown', async () => {
  const cancelled = AbortSignal.abort();
  assert.deepEqual(await captured(() => hooks.marker.run({ event: 'teardown', draining: true, signal: cancelled })), ['Hook teardown']);
  assert.throws(() => hooks.marker.run({ event: 'teardown', draining: false, signal: new AbortController().signal }), /cleanup event/);
  assert.throws(() => hooks.marker.run({ event: 'afterRun', draining: false, signal: cancelled }), { name: 'AbortError' });
});
