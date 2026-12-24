// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

// The compatibility baseline checked a mocked child. Observe the actual process
// boundary here, including MiniPerf's own flags and the caller's trailing flags.
test('k6 CLI passes the archived three-user schedule vectors and propagates child exit 17', {
  timeout: 60000, skip: process.platform === 'win32' && 'Requires a shebang executable',
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'compat-k6-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const recorder = join(cwd, 'capture.cjs');
  const record = join(cwd, 'argv.jsonl');
  const script = 'book search.js';
  await writeFile(join(cwd, script), 'export default function () {}\n');
  await writeFile(recorder, `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === 'version') {
  console.log('k6 v0.54.0 (argv recorder)');
} else {
  require('node:fs').appendFileSync(${JSON.stringify(record)}, JSON.stringify(args) + '\\n');
  process.exitCode = 17;
}
`, { mode: 0o700 });

  async function launch(name, timing) {
    const out = join(cwd, name);
    await writeFile(record, '');
    await writeFile(join(cwd, 'load.yaml'), stringify({
      settings: { artifactsDir: out },
      modules: { k6: { path: recorder, downloadsDisabled: true, cmdline: '--env MARKER=private-flag-value' } },
      execution: [{ executor: 'k6', scenario: 'books', concurrency: 3, iterations: 4, ...timing }],
      scenarios: { books: { script } },
    }));
    const result = await promisify(execFile)(process.execPath, [cli, '-n', 'load.yaml'], {
      cwd, env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd }, signal: t.signal, timeout: 12000,
    }).then(() => assert.fail('Expected a nonzero CLI exit'), error => error);
    const output = result.stdout + result.stderr;
    assert.equal(result.code, 1, output);
    const calls = (await readFile(record, 'utf8')).split('\n').filter(Boolean).map(JSON.parse);
    return { out, output, calls };
  }

  for (const [name, timing, args, warning] of [
    ['stages', { 'ramp-up': '2s', 'hold-for': '5s' }, ['--stage', '2s:3', '--stage', '3s:3'], /Ignoring iterations.*ramp-up/],
    ['fixed', {}, ['--vus', '3', '--iterations', '12'], null],
    ['duration', { holdFor: '5s' }, ['--vus', '3', '--duration', '5s'], /Ignoring iterations.*hold-for/],
  ]) {
    const { out, output, calls } = await launch(name, timing);
    assert.match(output, /k6 exited 17/);
    const dirs = (await readdir(out)).filter(dir => dir.startsWith('k6-'));
    assert.equal(dirs.length, 1);
    assert.deepEqual(calls, [[
      'run', '--quiet', '--out', 'json=' + join(out, dirs[0], 'samples.jsonl'),
      '--no-usage-report', ...args, '--env', 'MARKER=private-flag-value', join(cwd, script),
    ]], name);
    const log = await readFile(join(out, 'miniperf.log'), 'utf8');
    assert.ok(log.includes('Native k6 schedule ' + args.join(' ')), name);
    assert.doesNotMatch(log, /private-flag-value/);
    if (warning) assert.match(log, warning);
    else assert.doesNotMatch(log, /Ignoring iterations/);
  }

  // The upstream adapter emitted a negative second stage. Reject it before run.
  const invalid = await launch('invalid', { rampUp: '2s', holdFor: '1s' });
  assert.match(invalid.output, /hold-for includes ramp-up/);
  assert.deepEqual(invalid.calls, []);
});
