// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const python = spawnSync('python3', ['-m', 'pytest', '--version'], { encoding: 'utf8' });
const available = python.status === 0;

test('the example suite passes under plain pytest and the failure switch fails it', { skip: available ? false : 'pytest is not installed; CI installs it' }, () => {
  const ok = spawnSync('python3', ['-m', 'pytest', '-q', join(here, 'suite')], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const bad = spawnSync('python3', ['-m', 'pytest', '-q', join(here, 'suite')], { encoding: 'utf8', env: { ...process.env, MINIPERF_EXAMPLE_FAIL: '1' } });
  assert.equal(bad.status, 1, 'the negative control must fail:\n' + bad.stdout);
  assert.match(bad.stdout, /1 failed, 1 passed/);
});

const pytestPath = process.env.MINIPERF_PYTEST_PATH;
test('miniperf runs the suite: 2 transactions pass, and the failure switch exits 1 with one failed', { skip: pytestPath ? false : 'set MINIPERF_PYTEST_PATH to a pytest with pytest-xdist' }, () => {
  const cli = join(here, '..', '..', '..', 'dist', 'cli.js');
  const work = mkdtempSync(join(tmpdir(), 'mp-pytest-example-'));
  for (const name of ['run.yaml', 'suite']) cpSync(join(here, name), join(work, name), { recursive: true });
  const run = fail => spawnSync(process.execPath, [cli, '-n', 'run.yaml'], {
    encoding: 'utf8', cwd: work, env: { ...process.env, ...(fail ? { MINIPERF_EXAMPLE_FAIL: '1' } : {}) } });
  const ok = run(false);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /2 transactions .* 0 failed/);
  const bad = run(true);
  assert.equal(bad.status, 1, bad.stdout);
  assert.match(bad.stdout, /2 transactions .* 1 failed \(50%\)/);
  rmSync(work, { recursive: true, force: true });
});
