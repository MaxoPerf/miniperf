// tier: e2e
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

test('the documented guard overlay loads through the CLI', async (t) => {
  // The host removes `module` before schema validation, so only a real run proves the overlay is accepted.
  const { mkdtemp, cp, mkdir, rm, symlink } = await import('node:fs/promises');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const here = fileURLToPath(new URL('.', import.meta.url));
  // Resolve the package in this project, including after copying the example into stock-lab.
  const root = fileURLToPath(new URL('../', import.meta.resolve('@maxoperf/miniperf')));
  const work = await mkdtemp(join(tmpdir(), 'miniperf-guard-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  for (const name of ['run.yaml', 'guard.yaml']) await cp(join(here, name), join(work, name));
  await mkdir(join(work, 'node_modules', '@maxoperf'), { recursive: true });
  await cp(join(here, 'plugin'), join(work, 'node_modules', 'local-stock-probe'), { recursive: true });
  await symlink(root, join(work, 'node_modules', '@maxoperf', 'miniperf'));
  const { stdout } = await promisify(execFile)(process.execPath,
    [join(root, 'dist', 'cli.js'), '-n', '--allow-unsigned-plugin', 'run.yaml', 'guard.yaml'], { cwd: work, timeout: 60000 });
  assert.match(stdout, /Catalog verified/);
  assert.match(stdout, /Completed 3 of 3 reads/);
});
