// tier: integration
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const reporter = new URL('../scripts/ci/require-all-tests.mjs', import.meta.url).href;

test('qualification preserves TAP and rejects skipped, todo and failed workloads', async t => {
  const root = await mkdtemp(join(tmpdir(), 'miniperf-qualification-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  delete env.MINIPERF_TEST_REPORT;
  for (const [body, expectedCode, expectedLine] of [
    ["test('workload', () => {})", 0, '# pass 1'],
    ["test('outer', async t => { await t.test('missing engine', {skip:true}, () => {}) })", 1, '# Qualification incomplete: 1 skipped or todo.'],
    ["test.todo('pending workload')", 1, '# Qualification incomplete: 1 skipped or todo.'],
    ["test('wrong result', () => { throw Error('mismatch') })", 1, '# fail 1'],
  ]) {
    await writeFile(join(root, 'case.mjs'), "import test from 'node:test';\n" + body);
    const child = spawnSync(process.execPath, ['--test', '--test-reporter=' + reporter, 'case.mjs'], {
      cwd:root, env, encoding:'utf8', timeout:15_000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, expectedCode, child.stdout + child.stderr);
    assert.ok(child.stdout.split('\n').includes(expectedLine), child.stdout);
  }
});
