// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from './index.mjs';

const context = () => { const events = []; return { events, signal: new AbortController().signal, emit: async event => { events.push(event); }, reportFailure() {} }; };

test('the secret is used but never emitted', async () => {
  process.env.EXAMPLE_TOKEN = 's3cr3t-value';
  const ctx = context();
  const instance = await plugin.contributions.provisioners.vault.create({ env: 'EXAMPLE_TOKEN' }, ctx);
  await instance.prepare(ctx); await instance.startup(ctx);
  assert.equal(await instance.check(ctx), true);
  await instance.shutdown(ctx);
  assert.deepEqual(ctx.events.map(e => [e.name, e.length]), [['EXAMPLE_TOKEN', 12]]);
  assert.doesNotMatch(JSON.stringify(ctx.events), /s3cr3t/);
});

test('a missing secret fails before the run starts', async () => {
  delete process.env.EXAMPLE_MISSING;
  const ctx = context();
  const instance = await plugin.contributions.provisioners.vault.create({ env: 'EXAMPLE_MISSING' }, ctx);
  await assert.rejects(instance.prepare(ctx), /EXAMPLE_MISSING is not set/);
});

test('the Workload provisioner reads its own module settings', async () => {
  const ctx = context();
  process.env.DEMO_TOKEN = 'fixture';
  try {
    const config = { modules: { 'example-secret:vault': { env: 'DEMO_TOKEN' } } };
    const instance = plugin.contributions.provisioners.vault.create({ plan: {}, config });
    await instance.prepare(ctx);
    await instance.startup(ctx);
    await instance.shutdown(ctx);
    assert.deepEqual(ctx.events.map(e => [e.name, e.length]), [['DEMO_TOKEN', 7]]);
  } finally {
    delete process.env.DEMO_TOKEN;
  }
});
