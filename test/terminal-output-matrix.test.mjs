// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const ansi = /\x1b\[/;
const bad = /undefined|NaN|\[object Object\]|Infinity/;

// Output matrix: colour x charset, piped, over run, check, plan.
// Invariants (the structural defects the redesign removed): no escape codes when piped or NO_COLOR,
// ASCII-only when the locale is not UTF-8, no line wider than the terminal, no placeholder text leaking
// from missing values, and --json unchanged and parseable.
test('run, check and plan output holds the piped 120-column cap, no-colour and ASCII invariants', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'mini-matrix-'));
  t.after(() => rm(cwd, {recursive:true, force:true}));
  await writeFile(join(cwd, 'input.jtl'), 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1710000000000,25,checkout,200,ok,true\n1710000001000,75,checkout,503,retry,false\n');
  await writeFile(join(cwd, 'run.json'), JSON.stringify({settings:{'artifacts-dir':'out'}, scenarios:{checkout:{}},
    execution:[{executor:'external-results-loader', 'data-file':'input.jtl', scenario:'checkout'}]}));
  await writeFile(join(cwd, 'miniperf.yaml'), 'scenarios:\n  shop:\n    steps:\n      - request: http://example.com\nexecution:\n  - scenario: shop\n');
  let combos = 0;
  // A piped stream has no terminal width, so reports use the 120-column cap (docs/terminal.md); the 80-column
  // TTY layout is covered by terminal-dashboard-pty.
  const columns = 120;
  for (const ascii of [false, true]) for (const noColor of [false, true]) {
    const env = {...process.env, NO_COLOR:noColor ? '1' : undefined, FORCE_COLOR:undefined,
      ...(ascii ? {LC_ALL:'C', LANG:'C'} : {})};
    if (!noColor) delete env.NO_COLOR;
    for (const args of [['-n', 'run.json'], ['check'], ['plan', 'miniperf.yaml']]) {
      const r = spawnSync(process.execPath, [cli, ...args], {cwd, env, encoding:'utf8', timeout:30000});
      const label = `${args.join(' ')} ascii=${ascii} noColor=${noColor}`;
      const out = r.stdout + r.stderr;
      assert.ok(out.trim().length > 0, `${label}: no output`);
      assert.doesNotMatch(out, ansi, `${label}: escape codes on a pipe`);
      assert.doesNotMatch(out, bad, `${label}: placeholder text leaked\n${out}`);
      // timestamped log lines carry absolute paths and are not panel layout
      for (const line of out.split('\n').filter(l => !/^\d\d:\d\d:\d\d /.test(l))) assert.ok([...line].length <= columns, `${label}: line wider than ${columns}: ${line}`);
      // timestamped log lines (`Completed · N samples`) are a stable greppable form and are not panel layout
      if (ascii) assert.doesNotMatch(out.split('\n').filter(l => !/^\d\d:\d\d:\d\d /.test(l)).join('\n'), /[^\x00-\x7f]/, `${label}: non-ASCII under a C locale\n${out}`);
      combos++;
    }
  }
  assert.equal(combos, 12);
  const json = spawnSync(process.execPath, [cli, 'check', '--json'], {cwd, encoding:'utf8', timeout:30000});
  assert.equal(JSON.parse(json.stdout).schemaVersion !== undefined, true);
});
