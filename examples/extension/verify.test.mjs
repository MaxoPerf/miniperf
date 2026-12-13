import { test } from 'node:test';
import assert from 'node:assert/strict';
import plugin, { quantity } from './plugin/index.mjs';

const config = { scenarioId: 'books', params: { sku: 'atlas', reads: 3 } };
const service = plugin.contributions.services.guard;

test('one observation per check, three checks, no unawaited samples', async () => {
  const events = [];
  const ctx = {
    signal: new AbortController().signal,
    async emit(event) {
      await new Promise(resolve => setImmediate(resolve));
      events.push(event);
    },
  };
  const lookup = plugin.contributions.executors.lookup.create(config);
  await lookup.prepare(ctx);
  await lookup.startup(ctx);
  try {
    for (let i = 1; i <= 3; i++) {
      assert.equal(await lookup.check(ctx), i === 3);
      assert.equal(events.length, i);
    }
    for (const event of events) {
      assert.equal(event.scenarioId, 'books');
      assert.equal(event.sampleKind, 'transaction');
      assert.equal(event.outcome, 'passed');
      assert.ok(event.elapsedMs >= 0);
    }
  } finally {
    await lookup.shutdown(ctx);
    await lookup.postProcess(ctx);
  }
});

test('rejects a stale catalog before starting the workload', async () => {
  const guard = service.create({ params: { digest: '0'.repeat(64) } });
  await assert.rejects(guard.startup({ signal: new AbortController().signal }), /Catalog changed/);
});

test('the loop hook returns stock and honors cancellation', async () => {
  const hook = { scope: 'loop', event: 'beforeEach' };
  const args = { sku: 'atlas' };
  const ctx = { hook, signal: new AbortController().signal };
  assert.equal(await quantity(args, ctx), 7);
  await assert.rejects(quantity({ sku: 'unknown' }, ctx), /Unknown SKU/);
  await assert.rejects(quantity(args, { hook, signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('the command fingerprint matches the reviewed service input', async (t) => {
  const { readFile } = await import('node:fs/promises');
  const overlay = await readFile(new URL('./guard.yaml', import.meta.url), 'utf8');
  const expected = /digest: ([0-9a-f]{64})/.exec(overlay)?.[1];
  assert.ok(expected);
  const output = t.mock.method(console, 'log', () => {});
  const ctx = { signal: new AbortController().signal };
  const tool = plugin.contributions.tools.fingerprint;
  assert.equal(await tool.run(['unexpected'], ctx), 2);
  assert.equal(await tool.run([], ctx), 0);
  assert.deepEqual(output.mock.calls.map(call => call.arguments), [[expected]]);
  const guard = service.create({ params: { digest: expected } });
  await guard.startup(ctx);
  assert.equal(guard.check(), false);
});
