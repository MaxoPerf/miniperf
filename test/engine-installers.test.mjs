// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as tar from 'tar';
import { installEngine, pinnedUrls, selectPin } from '../dist/installers/index.js';
import { enginePins, pythonLock } from '../dist/installers/table.js';

const exec = promisify(execFile);
const cli = new URL('../dist/cli.js', import.meta.url).pathname;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const cleanup = {recursive: true, force: true, maxRetries: 10};
const scratch = async t => { const dir = await mkdtemp(join(tmpdir(), 'miniperf-engines-')); t.after(() => rm(dir, cleanup)); return dir; };

/** An archive with one top folder, served from a local port. `payload` can be replaced to model a changed byte. */
async function fixture(t, {entries = {'tool-1.0/bin/tool': '#!/bin/sh\necho tool 1.0\n'}, traversal = false} = {}) {
  const base = await scratch(t), src = join(base, 'a', 'b');
  await mkdir(src, {recursive: true});
  if (traversal) await writeFile(join(base, 'evil'), 'x');
  for (const [name, text] of Object.entries(entries)) { await mkdir(join(src, name, '..'), {recursive: true}); await writeFile(join(src, name), text, {mode: 0o755}); }
  const file = join(src, 'tool.tgz');
  await tar.c({file, gzip: true, cwd: src, preservePaths: traversal}, traversal ? ['../../evil'] : Object.keys(entries));
  const state = {bytes: await readFile(file), requests: 0};
  const server = createServer((req, res) => { state.requests++; res.end(state.bytes); });
  server.listen(0, '127.0.0.1'); server.unref(); await once(server, 'listening');
  t.after(() => server.close());
  const pin = () => ({kind: 'archive', version: '1.0', format: 'tar.gz', check: 'bin/tool',
    archive: {url: `http://127.0.0.1:${server.address().port}/tool.tgz`, sha256: sha(state.bytes), file: 'tool.tgz'}});
  return {state, table: {tool: [pin]}, pin};
}

test('every pinned file has a SHA-256 and the contract versions are present', () => {
  // ab, Siege and Tsung have a pin only on a system with a published build; test/classic-installers.test.mjs covers them.
  const own = Object.entries(enginePins).filter(([name]) => !['ab', 'siege', 'tsung'].includes(name));
  const versions = Object.fromEntries(own.map(([name, pins]) => [name, pins.map(make => make().version)]));
  assert.deepEqual(versions, {k6: ['0.54.0'], vegeta: ['12.13.0'], jmeter: ['5.6.3', '5.5'], gatling: ['3.9.5'], grinder: ['3.11'], mocha: ['11.1.0'],
    playwright: ['1.63.0'], apiritif: ['1.1.3'], selenium: ['4.55.0'], pytest: ['8.3.4'], robot: ['7.2.2'], locust: ['2.47.0'], molotov: ['2.6'],
    cpython: ['3.11.18'], java: ['17.0.21.1'], dotnet: ['8.0.428'],
    chrome: ['159.0.8154.112'], chromedriver: ['159.0.8154.112'], geckodriver: ['0.37.1'],
    java8: ['8u514'], maven: ['3.9.9'], firefox: ['153.9.0esr'], msedgedriver: ['159.0.4402.72'], edge: ['159.0.4402.72'], junit: ['1.14.5'], testng: ['7.10.2']});
  for (const make of own.flatMap(([, pins]) => pins)) {
    const pin = make();
    for (const file of pin.kind === 'archive' ? [pin.archive, ...(pin.extra ?? [])] : []) assert.match(file.sha256, /^[0-9a-f]{64}$/, file.file);
    if (pin.kind === 'npm') for (const [path, entry] of Object.entries(pin.lock.packages)) if (path) assert.match(entry.integrity, /^sha512-/, path);
  }
  for (const row of pythonLock) assert.match(row.sha256, /^[0-9a-f]{64}$/, row.name);
  assert.deepEqual(['apiritif', 'selenium', 'pytest', 'robotframework', 'locust', 'molotov', 'pyyaml'].filter(n => !pythonLock.some(r => r.name === n)), []);
  const jmeter = enginePins.jmeter[1]();
  assert.ok(jmeter.extra.some(f => f.file.startsWith('casutg')), 'the concurrency plugin ships');
  assert.equal(jmeter.extra.filter(f => /cmn/.test(f.file)).length, 1, 'one common plugin library');
});

test('an unknown engine or version stops and names it', async t => {
  assert.throws(() => selectPin('nope'), /Unknown engine "nope"/);
  assert.throws(() => selectPin('jmeter@1.0'), /jmeter 1\.0 is not available; known versions: 5\.6\.3, 5\.5/);
  await assert.rejects(installEngine('k7', {toolsDir: await scratch(t)}), /Unknown engine "k7"/);
});

test('an archive installs into engine/version with tools.json, and a second install fetches nothing', async t => {
  const {state, table} = await fixture(t);
  const toolsDir = join(await scratch(t), 'tools');
  await installEngine('tool', {toolsDir}, table);
  assert.equal(execFileSync(join(toolsDir, 'tool', '1.0', 'bin', 'tool'), {encoding: 'utf8'}).trim(), 'tool 1.0');
  const first = await readFile(join(toolsDir, 'tools.json'), 'utf8');
  const entry = JSON.parse(first).tools[0];
  assert.deepEqual([entry.name, entry.version, entry.files[0].sha256], ['tool', '1.0', sha(state.bytes)]);
  assert.match(entry.files[0].source, /^http:\/\/127\.0\.0\.1:\d+\/tool\.tgz$/);
  assert.deepEqual((await readdir(toolsDir)).sort(), ['tool', 'tools.json'], 'downloads and staging are removed');
  const requests = state.requests;
  await installEngine('tool@1.0', {toolsDir}, table);
  assert.equal(state.requests, requests);
  assert.equal(await readFile(join(toolsDir, 'tools.json'), 'utf8'), first);
});

test('an installed engine is found again with downloads disabled; an empty folder is refused', async t => {
  const {table} = await fixture(t);
  const toolsDir = await scratch(t);
  await assert.rejects(installEngine('tool', {toolsDir, offline: true}, table), /^PrerequisiteError: tool: .*offline cache/);
  await installEngine('tool', {toolsDir}, table);
  await installEngine('tool', {toolsDir, offline: true}, table);
});

test('a changed byte stops the install and leaves nothing behind', async t => {
  const {state, table} = await fixture(t);
  const toolsDir = await scratch(t);
  const good = state.bytes;
  state.bytes = Buffer.from(good); state.bytes[state.bytes.length - 20] ^= 1;
  const pin = table.tool[0];
  const pinned = pin();
  table.tool = [() => ({...pinned, archive: {...pinned.archive, sha256: sha(good)}})];
  await assert.rejects(installEngine('tool', {toolsDir}, table), /tool: .*(SHA-256 mismatch|Could not download and verify)/);
  assert.deepEqual(await readdir(join(toolsDir, 'tool')), [], 'no version folder and no staging folder');
  await assert.rejects(stat(join(toolsDir, 'tools.json')), {code: 'ENOENT'});
});

test('an archive that leaves the folder is refused', async t => {
  const {table} = await fixture(t, {traversal: true});
  const toolsDir = join(await scratch(t), 'a', 'b');
  await assert.rejects(installEngine('tool', {toolsDir}, table), /tool: .*Unsafe or duplicate archive path/);
  await assert.rejects(stat(join(toolsDir, '..', '..', 'evil')), {code: 'ENOENT'});
  assert.deepEqual(await readdir(join(toolsDir, 'tool')), []);
});

test('a download that cannot be removed does not fail an install that worked', async t => {
  const {table, pin} = await fixture(t);
  const toolsDir = await scratch(t);
  let held;
  table.tool = [() => ({...pin(), check: 'tool', unpack: async (file, stage) => {
    held = join(file, '..');
    await writeFile(join(stage, 'tool'), 'x');
    await chmod(held, 0o500);
  }})];
  try {
    assert.equal((await installEngine('tool', {toolsDir}, table))[0].name, 'tool');
    if (process.platform !== 'win32' && process.getuid() !== 0) await stat(held);
  } finally { await chmod(held, 0o700).catch(() => {}); }
  await stat(join(toolsDir, 'tool', '1.0', 'tool'));
  await assert.rejects(stat(join(toolsDir, '.install.lock')), {code: 'ENOENT'});
});

test('a pinned file of Maven Central or Apache has more than one host', () => {
  assert.deepEqual(pinnedUrls('https://repo1.maven.org/maven2/g/a/1/a-1.jar'),
    ['https://repo1.maven.org/maven2/g/a/1/a-1.jar', 'https://maven-central.storage-download.googleapis.com/maven2/g/a/1/a-1.jar']);
  assert.deepEqual(pinnedUrls('https://archive.apache.org/dist/jmeter/binaries/apache-jmeter-5.6.3.tgz'),
    ['https://dlcdn.apache.org/jmeter/binaries/apache-jmeter-5.6.3.tgz', 'https://archive.apache.org/dist/jmeter/binaries/apache-jmeter-5.6.3.tgz',
      'https://repo.huaweicloud.com/apache/jmeter/binaries/apache-jmeter-5.6.3.tgz']);
  // Bug: the pinned Maven is no longer on Apache's CDN, so its archive was the only host.
  const maven = 'https://archive.apache.org/dist/maven/maven-3/3.9.9/binaries/apache-maven-3.9.9-bin.zip';
  assert.deepEqual(pinnedUrls(maven), ['https://repo1.maven.org/maven2/org/apache/maven/apache-maven/3.9.9/apache-maven-3.9.9-bin.zip', maven,
    'https://repo.huaweicloud.com/apache/maven/maven-3/3.9.9/binaries/apache-maven-3.9.9-bin.zip']);
  assert.deepEqual(pinnedUrls('https://example.org/a.tgz'), ['https://example.org/a.tgz']);
});

test('--install-tools with a tools folder reports the failing engine and exits 1', async t => {
  const toolsDir = await scratch(t);
  await assert.rejects(exec(process.execPath, [cli, '--install-tools', '-o', 'modules.install-checker.include=nope', '-o', `modules.install-checker.tools-dir=${toolsDir}`], {cwd: await scratch(t), env: {...process.env, MINIPERF_DISABLE_DOWNLOADS: '1'}}),
    e => e.code === 1 && /Tool checks failed: nope \(Unknown engine "nope"/.test(e.stdout + e.stderr));
});

// Real downloads. k6 always runs; the large engines run when MINIPERF_TEST_ENGINE_INSTALLS=all.
const all = process.env.MINIPERF_TEST_ENGINE_INSTALLS === 'all';
const installAndRunOffline = async (t, engines, check) => {
  const toolsDir = await scratch(t);
  const args = ['--install-tools', '-o', `modules.install-checker.include=${engines}`, '-o', `modules.install-checker.tools-dir=${toolsDir}`];
  // Older JMeter releases are on Apache's archive only, which can take minutes. A failure without the output of the installer says nothing.
  await exec(process.execPath, [cli, ...args], {cwd: await scratch(t), timeout: 300_000})
    .catch(e => assert.fail(`${e.killed ? 'stopped after 300 s' : 'exit ' + e.code}\n${(e.stdout + e.stderr).slice(-3000)}`));
  const before = await readFile(join(toolsDir, 'tools.json'), 'utf8');
  const offline = {...process.env, MINIPERF_DISABLE_DOWNLOADS: '1'};
  await exec(process.execPath, [cli, ...args], {cwd: await scratch(t), env: offline, timeout: 130_000});
  assert.equal(await readFile(join(toolsDir, 'tools.json'), 'utf8'), before, 'second install changes nothing');
  await check(toolsDir, offline);
};

test('k6 and vegeta install from their pinned archives and start offline', async t => {
  await installAndRunOffline(t, 'k6,vegeta', async (dir, env) => {
    assert.match((await exec(join(dir, 'k6', '0.54.0', 'k6'), ['version'], {env})).stdout, /k6 v0\.54\.0/);
    assert.match((await exec(join(dir, 'vegeta', '12.13.0', 'vegeta'), ['-version'], {env})).stdout, /12\.13\.0/);
  });
});

test('mocha and playwright install from their lock files and start offline', {skip: !all && 'set MINIPERF_TEST_ENGINE_INSTALLS=all'}, async t => {
  await installAndRunOffline(t, 'mocha,playwright', async (dir, env) => {
    assert.equal((await exec(process.execPath, [join(dir, 'mocha', '11.1.0', 'node_modules', 'mocha', 'bin', 'mocha.js'), '--version'], {env})).stdout.trim(), '11.1.0');
    assert.match((await exec(process.execPath, [join(dir, 'playwright', '1.63.0', 'node_modules', 'playwright', 'cli.js'), '--version'], {env})).stdout, /1\.63\.0/);
  });
});

test('jmeter 5.5 and 5.6.3, gatling and grinder install with their plugins', {skip: !all && 'set MINIPERF_TEST_ENGINE_INSTALLS=all'}, async t => {
  await installAndRunOffline(t, 'jmeter@5.5,jmeter@5.6.3,gatling,grinder', async dir => {
    for (const version of ['5.5', '5.6.3']) {
      const ext = await readdir(join(dir, 'jmeter', version, 'lib', 'ext'));
      for (const jar of ['casutg-3.1.1.jar', 'jmeter-plugins-functions-2.2.jar', 'jmeter-plugins-json-2.7.jar']) assert.ok(ext.includes(jar), `${version} ${jar}`);
    }
    await stat(join(dir, 'gatling', '3.9.5', 'lib', 'gatling-app-3.9.5.jar'));
    await stat(join(dir, 'grinder', '3.11', 'lib', 'grinder.jar'));
    let java = true;
    try { execFileSync('java', ['-version'], {stdio: 'ignore'}); } catch { java = false; }
    if (java) assert.match(execFileSync('java', ['-jar', join(dir, 'jmeter', '5.5', 'bin', 'ApacheJMeter.jar'), '--version'], {encoding: 'utf8'}), /5\.5/);
    else t.diagnostic('java is not installed here: the JMeter start was not run');
  });
});

test('python packages install into one folder and import offline', {skip: !all && 'set MINIPERF_TEST_ENGINE_INSTALLS=all'}, async t => {
  const python = ['python3.11', 'python3'].find(name => { try { return execFileSync(name, ['-c', 'import sys;print(sys.version_info[:2]==(3,11))'], {encoding: 'utf8'}).trim() === 'True'; } catch { return false; } });
  if (!python) return t.skip('Python 3.11 is not installed here; run this test in a python:3.11 container');
  await installAndRunOffline(t, 'apiritif,selenium,pytest,robot,locust,molotov', async (dir, env) => {
    const out = execFileSync(python, ['-c', 'import locust,apiritif,selenium,pytest,robot,molotov,yaml,lxml;print(selenium.__version__,pytest.__version__,robot.version.VERSION,locust.__version__)'],
      {env: {...env, PYTHONPATH: join(dir, 'python')}, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']});
    assert.equal(out.trim(), '4.55.0 8.3.4 7.2.2 2.47.0');
  });
});
