// tier: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jmeterApiExport } from '../dist/executors/load/jmeter-api-export.js';

// Offline checks of the generated JMX. A thread keeps its variables between loops,
// so a skipped producer must never leave the previous iteration's binding behind.
const origin = 'https://example.test';
const step = (id, extra = {}) => ({ id, method: 'GET', url: origin + '/' + id, status: 200, assertions: [], ...extra });
const main = steps => jmeterApiExport({ scenario: 'Stock', users: 1, iterations: 2, steps }, 1000)['main.jmx'].replaceAll('&apos;', "'");
const reset = jmx => jmx.match(/testname="Reset iteration state"[\s\S]*?<\/JSR223Sampler>/)?.[0];

test('cleanup plans clear every correlation binding before the first request of an iteration', () => {
  const jmx = main([step('prerequisite'), step('issue', { extract: { ref: ['id'] } }),
    step('cleanup', { method: 'DELETE', cleanup: true, query: { item: 'ref' } })]);
  assert.ok(reset(jmx), 'missing the iteration reset sampler');
  assert.match(reset(jmx), /startsWith\('mp_query_value_'\)/);
  assert.match(reset(jmx), /vars\.remove/);
  assert.ok(jmx.indexOf('Reset iteration state') < jmx.indexOf('testname="prerequisite"'));
});

test('a dependent cleanup request is guarded by the presence of its current binding', () => {
  const jmx = main([step('issue', { extract: { ref: ['id'] } }),
    step('cleanup', { method: 'DELETE', cleanup: true, query: { item: 'ref' } })]);
  assert.match(jmx, /testname="Bindings available for cleanup"/);
  assert.match(jmx, /vars\.get\('mp_query_value_ref'\) != null/);
});

test('a plan without cleanup also clears bindings so a skipped producer cannot feed a stale value', () => {
  const jmx = main([step('issue', { extract: { ref: ['id'] } }),
    step('read', { query: { item: 'ref' } })]);
  assert.ok(reset(jmx), 'missing the iteration reset sampler');
  assert.match(reset(jmx), /startsWith\('mp_query_value_'\)/);
});

test('a plan without correlation keeps the lean sampler list', () => {
  assert.doesNotMatch(main([step('read')]), /Reset iteration state/);
});
