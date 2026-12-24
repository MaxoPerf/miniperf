// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

test('help, mistyped commands, missing options and invalid steps explain themselves', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'mini-usage-'));
  t.after(() => rm(cwd, {recursive:true, force:true}));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], {cwd, encoding:'utf8', timeout:20000});
  await writeFile(join(cwd, 'miniperf.yaml'), 'scenarios:\n  shop:\n    steps:\n      - reqest: http://example.com\nexecution:\n  - scenario: shop\n');

  const inspect = run('inspect', '--help');
  assert.equal(inspect.status, 0); assert.match(inspect.stdout, /^Usage: miniperf inspect/);
  assert.match(run('ai', '--help').stdout, /ai discover[\s\S]*ai probe/);
  assert.match(run('plna', 'miniperf.yaml').stderr, /Unknown command "plna"\. Did you mean "plan"\?/);
  assert.match(run('project', 'unpack', 'bundle.zip').stderr, /needs --output NEW_DIRECTORY and --revision SHA256/);
  assert.deepEqual(Object.keys(JSON.parse(run('run', 'missing.yaml', '--json').stdout)), ['schemaVersion', 'error']);

  const check = run('check');
  assert.equal(check.status, 1);
  assert.match(check.stdout, /needs one of: .*request/);
  assert.match(check.stdout, /Unknown key reqest.*needs one of: .*request/);
  assert.equal(check.stdout.match(/\^{6}/g)?.length, 1, 'one source excerpt per typo');
  assert.match(check.stdout, /reqest[^\n]*\n[^\n]*\^{6}\n[^\n]*did you mean "request"\?/);
  assert.doesNotMatch(check.stdout, /must have required property/);
  assert.ok(JSON.parse(run('check', '--json').stdout).diagnostics.length > 3, 'JSON keeps every diagnostic');

  // Browser actions come last among the step alternatives; a cap on messages used to drop them.
  await writeFile(join(cwd, 'miniperf.yaml'), 'scenarios:\n  shop:\n    steps:\n      - assertTxt: {css: h1, expected: Ready}\nexecution:\n  - scenario: shop\n');
  const action = run('check').stdout;
  assert.match(action, /needs one of: .*\bgo\b.*\bassertText\b/);
  assert.match(action, /did you mean "assertText"\?/);
});

test('a piped run prints measured rows and a sectioned summary without escapes', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'mini-piped-'));
  t.after(() => rm(cwd, {recursive:true, force:true}));
  await writeFile(join(cwd, 'input.jtl'), 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1710000000000,25,checkout,200,ok,true\n1710000001000,75,checkout,503,retry,false\n');
  await writeFile(join(cwd, 'run.json'), JSON.stringify({settings:{'artifacts-dir':'out'}, scenarios:{checkout:{}},
    execution:[{executor:'external-results-loader', 'data-file':'input.jtl', scenario:'checkout'}]}));
  const result = spawnSync(process.execPath, [cli, '-n', 'run.json'], {cwd, encoding:'utf8', timeout:20000});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /\x1b/);
  for (const part of [/time +VUs +tx\/s/, /── Result /, /2 transactions in 00:02 .*1 failed \(50%\)/, /── Over the run /, /── Transactions /,
    /── Errors /, /503 +checkout/, /Report: miniperf inspect out --html report-[0-9a-f]{8}\.html/]) assert.match(result.stdout, part);
});

test('defect map: a piped run lists each request once and one bad step stays short', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'mini-defmap-'));
  t.after(() => rm(cwd, {recursive:true, force:true}));
  await writeFile(join(cwd, 'input.jtl'), 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1710000000000,25,checkout,200,ok,true\n1710000001000,75,checkout,503,retry,false\n');
  await writeFile(join(cwd, 'run.json'), JSON.stringify({settings:{'artifacts-dir':'out'}, scenarios:{checkout:{}},
    execution:[{executor:'external-results-loader', 'data-file':'input.jtl', scenario:'checkout'}]}));
  const run = spawnSync(process.execPath, [cli, '-n', 'run.json'], {cwd, encoding:'utf8', timeout:20000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  // the failing request appears once in the errors table and once per summary, never twice per request
  assert.equal(run.stdout.split('\n').filter(l => /^\s*\d+\s+503\s+checkout/.test(l)).length, 1, run.stdout);
  await writeFile(join(cwd, 'miniperf.yaml'), 'scenarios:\n  shop:\n    steps:\n      - reqest: http://example.com\nexecution:\n  - scenario: shop\n');
  const check = spawnSync(process.execPath, [cli, 'check'], {cwd, encoding:'utf8', timeout:20000});
  assert.ok(check.stdout.trim().split('\n').length <= 12, 'one bad step prints a short, pointed report:\n' + check.stdout);
});
