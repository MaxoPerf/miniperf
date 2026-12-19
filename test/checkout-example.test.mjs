import { execFile } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const project = fileURLToPath(new URL('../examples/performance/checkout/run.yml', import.meta.url));

test('bundled native checkout recording replays from another directory and keeps its failure criterion', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'miniperf-example-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const out = join(cwd, 'results');
  await assert.rejects(exec(process.execPath, [cli, '-n', '-o', 'settings.artifacts-dir=' + out, project], { cwd }),
    error => {
      assert.equal(error.code, 3);
      assert.match(error.stdout + error.stderr, /Failed: fail>0 for 1 sec/);
      return true;
    });
  const inspect = async filter => (await exec(process.execPath, [cli, 'inspect', out, '--plain', '--filter=' + filter], { cwd })).stdout;
  assert.match(await inspect('passed'), /passed transactions 19, known failures 0, p95 44 ms/);
  assert.match(await inspect('failed_assertion'), /failed_assertion transactions 1, known failures 1, p95 186 ms/);
});
