// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// An existing file that names a load tool by its implementation class under a custom module name must
// reach that tool. Each row ends in a refusal only that engine produces, so no engine has to be installed.
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const rows = [
  ['ab.ApacheBenchmarkExecutor', { zzz: 1 }, /Unsupported ab execution options: zzz/],
  ['siege.SiegeExecutor', { zzz: 1 }, /Unsupported siege execution fields: zzz/],
  ['tsung.TsungExecutor', { zzz: 1 }, /Unsupported tsung load options: iterations, zzz/],
  ['gatling.GatlingExecutor', { zzz: 1 }, /Unsupported native Gatling load options: zzz/],
  ['_molotov.MolotovExecutor', {}, /molotov requires a native scenario script/],
  ['jmeter.JMeterExecutor', {}, /inline JMeter alias requires protocol-handlers\.http/],
  ['_locustio.LocustIOExecutor', {}, /Could not verify the locust executable/],
  ['k6.K6Executor', {}, /Configured k6 executable failed version verification/],
];
for (const [name, fields, refusal] of rows) test('vendor.modules.' + name + ' under another module name runs that engine', { timeout: 60000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'miniperf-binding-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'plan.json'), JSON.stringify({
    settings: { 'artifacts-dir': join(directory, 'results') },
    modules: { load: { class: 'vendor.modules.' + name } },
    execution: [{ executor: 'load', iterations: 1, scenario: 's', ...fields }],
    scenarios: { s: { requests: ['http://127.0.0.1:1/'] } },
  }));
  const missing = Object.fromEntries(['K6', 'JMETER', 'LOCUST', 'MOLOTOV'].map(id => ['MINIPERF_' + id + '_PATH', join(directory, 'absent')]));
  await assert.rejects(
    promisify(execFile)(process.execPath, [cli, '-n', 'plan.json'], { cwd: directory, env: { ...process.env, ...missing, HOME: directory }, timeout: 50000 }),
    error => { assert.match(error.stdout + error.stderr, refusal); return true; });
});
