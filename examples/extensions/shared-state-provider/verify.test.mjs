// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import plugin, { namespaces } from './index.mjs';

const context = (signal = new AbortController().signal) => { const events = []; return { events, signal, emit: async event => { events.push(event); } }; };

test('two instances share one counter and the namespace is removed after the last shutdown', async () => {
  const [a, b] = ['a', 'b'].map(() => plugin.contributions.services.counter.create({ namespace: 'orders' }));
  const ctx = context();
  a.prepare(ctx); b.prepare(ctx);
  await a.check(ctx); await b.check(ctx); await a.check(ctx);
  assert.deepEqual(ctx.events.map(e => e.count), [1, 2, 3]);
  a.shutdown(ctx); assert.equal(namespaces(), 1);
  b.shutdown(ctx); assert.equal(namespaces(), 0);
});

test('cancellation stops a check without counting', async () => {
  const abort = new AbortController();
  const instance = plugin.contributions.services.counter.create({ namespace: 'cancelled' });
  const ctx = context(abort.signal);
  instance.prepare(ctx); abort.abort();
  await assert.rejects(instance.check(ctx));
  instance.shutdown(ctx);
  assert.equal(namespaces(), 0);
});
