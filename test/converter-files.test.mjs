// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, chownSync, closeSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const converter = name => fileURLToPath(new URL(`../dist/converters/${name}.js`, import.meta.url));
const names = ['jmx2yaml', 'soapui2yaml', 'swagger2yaml'];
const swagger = JSON.stringify({ swagger: '2.0', host: 'example.test', paths: { '/a': { get: { responses: {} } } } });
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'convert-files-'));
  t.after(() => { chmodSync(dir, 0o700); rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
const skip = process.platform === 'win32' || process.getuid?.() === 0;

test('an unreadable source and an unwritable destination fail with a message and no output', { skip }, t => {
  const dir = temp(t), input = join(dir, 'in');
  writeFileSync(input, swagger, { mode: 0o000 });
  for (const name of names) {
    const denied = spawnSync(process.execPath, [converter(name), input], { encoding: 'utf8' });
    assert.equal(denied.status, 1);
    assert.match(denied.stdout, /^Error: EACCES/);
  }
  chmodSync(input, 0o600);
  const output = join(dir, 'out.yaml');
  writeFileSync(output, 'kept\n');
  chmodSync(dir, 0o500);
  const readOnly = spawnSync(process.execPath, [converter('swagger2yaml'), input, '-o', output], { encoding: 'utf8' });
  assert.equal(readOnly.status, 1);
  assert.match(readOnly.stdout, /^Error: EACCES/);
  assert.equal(readFileSync(output, 'utf8'), 'kept\n');
  assert.deepEqual(readdirSync(dir).sort(), ['in', 'out.yaml']);
});

test('an interrupt while reading ends the converter and keeps the earlier output', { skip: process.platform === 'win32' }, async t => {
  for (const [name, signal] of names.flatMap(name => ['SIGINT', 'SIGTERM'].map(signal => [name, signal]))) {
    const dir = temp(t), input = join(dir, 'fifo'), output = join(dir, 'out.yaml'), log = join(dir, 'log');
    execFileSync('mkfifo', [input]);
    writeFileSync(output, 'kept\n');
    const child = spawn(process.execPath, [converter(name), input, '-o', output, '-l', log, '-v'], { stdio: ['ignore', 'pipe', 'ignore'] });
    // The verbose line precedes the blocking read of a pipe nothing writes to.
    await new Promise(resolve => child.stdout.once('data', resolve));
    const ended = new Promise(resolve => child.once('exit', (code, signal) => resolve(signal)));
    child.kill(signal);
    assert.equal(await ended, signal);
    assert.equal(readFileSync(output, 'utf8'), 'kept\n');
    assert.equal(existsSync(log), true);
  }
});

const windows = process.platform === 'win32';
function workspace(t) {
  const dir = temp(t);
  writeFileSync(join(dir, 'in'), swagger);
  return dir;
}
const run = (dir, output, name = 'swagger2yaml', ...options) =>
  spawnSync(process.execPath, [converter(name), 'in', '-o', output, ...options], { cwd: dir, encoding: 'utf8' });
const written = text => assert.match(text, /example\.test/);

test('every converter writes through a linked output and leaves the link', { skip: windows }, t => {
  const sources = {
    jmx2yaml: '<jmeterTestPlan><hashTree><ThreadGroup/><hashTree/></hashTree></jmeterTestPlan>',
    soapui2yaml: '<soapui-project><testSuite><testCase name="c"><testStep type="httprequest" name="s"><config method="GET"><endpoint>http://example.test</endpoint></config></testStep></testCase></testSuite></soapui-project>',
    swagger2yaml: swagger,
  };
  for (const name of names) {
    const dir = temp(t);
    writeFileSync(join(dir, 'in'), sources[name]);
    mkdirSync(join(dir, 'other'));
    writeFileSync(join(dir, 'other', 'real.yaml'), 'old\n');
    symlinkSync('other/real.yaml', join(dir, 'link.yaml'));
    const result = run(dir, 'link.yaml', name);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(lstatSync(join(dir, 'link.yaml')).isSymbolicLink());
    assert.match(readFileSync(join(dir, 'other', 'real.yaml'), 'utf8'), /scenarios/);
    assert.deepEqual(readdirSync(join(dir, 'other')), ['real.yaml']);
  }
});

test('a link to a missing file and a hard link stay connected', { skip: windows }, t => {
  const dir = workspace(t);
  symlinkSync('later.yaml', join(dir, 'dangling.yaml'));
  assert.equal(run(dir, 'dangling.yaml').status, 0);
  assert.ok(lstatSync(join(dir, 'dangling.yaml')).isSymbolicLink());
  written(readFileSync(join(dir, 'later.yaml'), 'utf8'));
  writeFileSync(join(dir, 'one.yaml'), 'old\n');
  linkSync(join(dir, 'one.yaml'), join(dir, 'two.yaml'));
  assert.equal(run(dir, 'one.yaml').status, 0);
  written(readFileSync(join(dir, 'two.yaml'), 'utf8'));
});

test('a replaced output keeps its mode and group', { skip: windows }, t => {
  const dir = workspace(t), output = join(dir, 'out.yaml');
  writeFileSync(output, 'old\n');
  const group = process.getgroups().find(id => id !== process.getgid()) ?? process.getgid();
  chownSync(output, process.getuid(), group);
  for (const mode of [0o664, 0o640, 0o600]) {
    chmodSync(output, mode);
    assert.equal(run(dir, 'out.yaml').status, 0);
    assert.equal(statSync(output).mode & 0o7777, mode);
    assert.equal(statSync(output).gid, group);
  }
});

test('a write protected output is refused and kept', { skip }, t => {
  const dir = workspace(t), output = join(dir, 'out.yaml');
  writeFileSync(output, 'kept\n', { mode: 0o400 });
  const result = run(dir, 'out.yaml');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^Error: EACCES/);
  assert.equal(readFileSync(output, 'utf8'), 'kept\n');
});

test('stream outputs are written in place, directly or through a link', { skip: process.platform !== 'linux' }, t => {
  const dir = workspace(t);
  symlinkSync('/dev/stdout', join(dir, 'stream'));
  for (const output of ['/dev/stdout', '/dev/fd/1', '/proc/self/fd/1', 'stream']) {
    // A shell pipe: the socket Node would attach cannot be reopened by path.
    const piped = spawnSync('bash', ['-c', 'set -o pipefail; "$0" "$@" | cat', process.execPath, converter('swagger2yaml'), 'in', '-q', '-o', output], { cwd: dir, encoding: 'utf8' });
    assert.equal(piped.status, 0, piped.stdout + piped.stderr);
    written(piped.stdout);
    const fd = openSync(join(dir, 'redirected.yaml'), 'w');
    const inode = statSync(join(dir, 'redirected.yaml')).ino;
    const redirected = spawnSync(process.execPath, [converter('swagger2yaml'), 'in', '-q', '-o', output], { cwd: dir, encoding: 'utf8', stdio: ['ignore', fd, 'pipe'] });
    closeSync(fd);
    assert.equal(redirected.status, 0, redirected.stderr);
    assert.equal(statSync(join(dir, 'redirected.yaml')).ino, inode);
    written(readFileSync(join(dir, 'redirected.yaml'), 'utf8'));
  }
});
