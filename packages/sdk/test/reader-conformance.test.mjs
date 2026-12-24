// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('reader checks run the published guide plugin against a sample file and reject invalid or empty output', { timeout: 60000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'reader-sdk-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const guide = await readFile(new URL('../../../site/guides/read-your-format.md', import.meta.url), 'utf8');
  const [, code] = /## Read your own format with a plugin\n[\s\S]*?```js\n([\s\S]*?)```/.exec(guide);
  const save = (path, text) => writeFile(join(cwd, path), text);
  await save('package.json', JSON.stringify({ name: 'acme-reader', version: '1.0.0', type: 'module' }));
  await save('package-lock.json', JSON.stringify({ packages: {
    '': { name: 'acme-reader', version: '1.0.0' },
    'node_modules/@maxoperf/miniperf-sdk': { version: '0.1.0' },
  } }));
  await save('index.js', code);
  await save('bad.js', code.replace("outcome});", "outcome: 'maybe'});"));
  await save('good.csv', '1700000000000,Browse,5,passed\n1700000001000,Confirm,7,failed_assertion\n');
  await save('bad.csv', '1700000000000,Browse,5,passed\nNaN,Confirm,7,passed\n');
  await save('empty.csv', '');
  const run = (entry, ...args) => {
    const result = spawnSync(process.execPath, [resolve('dist/cli.js'), 'sdk', 'check', entry, ...args], {
      cwd, env: { HOME: cwd, TMPDIR: cwd }, encoding: 'utf8', timeout: 20000,
    });
    assert.ifError(result.error);
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const id = ['--check-reader', 'acme:csv'];
  const passed = run('index.js', ...id, '--data-file', 'good.csv');
  assert.equal(passed.status, 0, passed.output);
  assert.match(passed.output, /Reader: acme:csv \(2 valid observations\)/);
  assert.match(passed.output, /Conformance passed/);
  for (const [entry, file, pattern] of [['index.js', 'bad.csv', /invalid observation/], ['bad.js', 'good.csv', /invalid observation/],
    ['index.js', 'empty.csv', /no measurements/]]) {
    const failed = run(entry, ...id, '--data-file', file);
    assert.notEqual(failed.status, 0, entry + file);
    assert.match(failed.output, pattern);
  }
  // A readers-only plugin cannot pass without naming one reader and a file.
  assert.match(run('index.js').output, /Check one reader with --check-reader acme:csv/);
  assert.match(run('index.js', '--check-reader', 'acme:csv').output, /with --data-file/);
  assert.match(run('index.js', '--check-reader', 'acme:nope', '--data-file', 'good.csv').output, /Unknown reader/);
});
