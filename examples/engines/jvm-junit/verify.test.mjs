// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const jar = process.env.MINIPERF_TEST_JUNIT_JAR;
const java = process.env.MINIPERF_TEST_JAVA;
const live = { skip: !jar || !java ? 'set MINIPERF_TEST_JAVA (JDK java binary) and MINIPERF_TEST_JUNIT_JAR (console jar)' : false };

test('miniperf compiles the example and counts one failure only when the switch is set', live, () => {
  const cli = join(here, '..', '..', '..', 'dist', 'cli.js');
  const work = mkdtempSync(join(tmpdir(), 'mp-junit-example-'));
  cpSync(join(here, 'run.yaml'), join(work, 'run.yaml'));
  cpSync(join(here, 'src'), join(work, 'src'), { recursive: true });
  cpSync(jar, join(work, 'console.jar'));
  const env = { ...process.env, PATH: dirname(java) + ':' + process.env.PATH };
  const run = fail => spawnSync(process.execPath, [cli, '-n', 'run.yaml'], { encoding: 'utf8', cwd: work, env: fail
    ? { ...env, JAVA_TOOL_OPTIONS: '-Dminiperf.example.fail=true' } : env });
  const ok = run(false);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /0 failed/);
  const bad = run(true);
  assert.equal(bad.status, 1, bad.stdout);
  assert.match(bad.stdout, /[1-9]\d* failed/);
  rmSync(work, { recursive: true, force: true });
});
