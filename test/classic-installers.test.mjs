// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as tar from 'tar';
import { classicInstalled, classicPin } from '../dist/installers/classic.js';
import { classicBuilds, classicVersions } from '../dist/installers/pins-classic.js';
import { installEngine, selectPin } from '../dist/installers/index.js';
import { ensureClassic } from '../dist/installers/runtimes.js';

const here = new URL('../scripts/build-classic/', import.meta.url);
const sources = JSON.parse(readFileSync(new URL('sources.json', here), 'utf8'));
const release = { base: 'http://127.0.0.1:0', tag: 'tools-test' };

test('versions in the pin table equal the sources that the build scripts fetch', () => {
  for (const [tool, version] of Object.entries(classicVersions)) assert.equal(sources.tools[tool].version, version, tool);
  for (const [name, source] of Object.entries(sources.sources)) {
    assert.match(source.sha256, /^[0-9a-f]{64}$/, name);
    assert.ok(source.url.includes(source.version), `${name} url carries its version`);
  }
});

test('every source file that a build script unpacks is pinned, and every pinned source is used', async () => {
  const names = Object.values(sources.sources).map(s => decodeURIComponent(s.url.split('/').at(-1)));
  const scripts = (await readdir(here)).filter(f => f.endsWith('.sh'));
  const text = (await Promise.all(scripts.map(f => readFile(new URL(f, here), 'utf8')))).join('\n');
  const used = [...text.matchAll(/\$src\/([\w.-]+\.(?:tar\.gz|zip))/g)].map(m => m[1]);
  for (const file of used) assert.ok(names.includes(file) || file === 'siege-4.1.6.tar.gz', `${file} is not in sources.json`);
  for (const [tool, {needs}] of Object.entries(sources.tools)) for (const need of needs) assert.ok(sources.sources[need], `${tool} needs ${need}`);
  for (const file of names) assert.ok(used.includes(file), `${file} is pinned but no script unpacks it`);
});

test('every tool has a build for Linux, macOS and Windows', () => {
  for (const tool of Object.keys(classicVersions)) for (const system of ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64']) {
    assert.match(classicBuilds[`${tool}-${system}`] ?? '', /^[0-9a-f]{64}$/, `${tool}-${system}`);
    const [os, arch] = system.split('-');
    assert.match(classicPin(tool, os, arch).archive.url, /^https:\/\/github\.com\/MaxoPerf\/miniperf\/releases\/download\/tools-\d{4}-\d\d-\d\d\//);
  }
});

test('a system without a build names the container command and the path variable', () => {
  for (const [tool, os, arch] of [['siege', 'win32', 'arm64'], ['tsung', 'freebsd', 'x64'], ['ab', 'linux', 'ppc64']]) {
    assert.throws(() => classicPin(tool, os, arch), error => {
      assert.ok(error.message.startsWith(`${tool} has no MiniPerf build for ${os}/${arch}. `));
      assert.match(error.message, /docker run --rm -it/);
      assert.ok(error.message.includes(`--install-tools ${tool} --tools-dir`));
      assert.ok(error.message.includes(`MINIPERF_${tool.toUpperCase()}_PATH`));
      return true;
    });
  }
});

test('a published build gives the archive name, URL and check file of the contract', () => {
  const builds = { 'tsung-linux-arm64': 'a'.repeat(64), 'siege-win32-x64': 'b'.repeat(64) };
  const pin = classicPin('tsung', 'linux', 'arm64', release, builds);
  assert.equal(pin.archive.file, 'tsung-1.8.0-linux-arm64.tar.gz');
  assert.equal(pin.archive.url, `${release.base}/tools-test/tsung-1.8.0-linux-arm64.tar.gz`);
  assert.equal(pin.archive.sha256, 'a'.repeat(64));
  assert.equal(pin.check, 'bin/tsung');
  assert.equal(classicPin('siege', 'win32', 'x64', release, builds).check, 'bin/siege.exe');
  assert.equal(classicPin('tsung', 'win32', 'x64', release, { 'tsung-win32-x64': 'c'.repeat(64) }).check, 'erlang/bin/erl.exe');
  assert.throws(() => classicPin('tsung', 'linux', 'x64', release, builds), /no MiniPerf build for linux\/x64/);
});

test('the engines ab, siege and tsung are known to --install-tools and refuse a system without a build', () => {
  for (const tool of ['ab', 'siege', 'tsung']) {
    if (Object.keys(classicBuilds).some(k => k.startsWith(`${tool}-${process.platform}-${process.arch}`))) assert.equal(selectPin(tool).pin.version, classicVersions[tool]);
    else assert.throws(() => selectPin(tool), /has no MiniPerf build/);
  }
});

test('an installed tool is found by the executors through MINIPERF_TOOLS_DIR', async t => {
  const work = await mkdtemp(join(tmpdir(), 'miniperf-classic-'));
  t.after(() => rm(work, { recursive: true, force: true, maxRetries: 10 }));
  const archiveDir = join(work, 'a');
  await mkdir(join(archiveDir, 'bin'), { recursive: true });
  const exe = process.platform === 'win32' ? 'ab.exe' : 'ab';
  await writeFile(join(archiveDir, 'bin', exe), '#!/bin/sh\necho ab\n', { mode: 0o755 });
  await writeFile(join(archiveDir, 'LICENSE'), 'x'); // two entries at the top, like the real archives
  const file = join(work, 'ab.tar.gz');
  await tar.c({ file, gzip: true, cwd: archiveDir }, ['bin', 'LICENSE']);
  const bytes = await readFile(file);
  const server = createServer((_, res) => res.end(bytes));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const os = process.platform, arch = process.arch;
  const rel = { base: `http://127.0.0.1:${server.address().port}`, tag: 'tools-test' };
  const table = { ab: [() => classicPin('ab', os, arch, rel, { [`ab-${os}-${arch}`]: createHash('sha256').update(bytes).digest('hex') })] };
  const tools = join(work, 'tools');
  assert.equal(classicInstalled('ab', { MINIPERF_TOOLS_DIR: tools }), undefined);
  const [entry] = await installEngine('ab', { toolsDir: tools }, table);
  assert.equal(entry.version, '2.4.66');
  assert.equal(classicInstalled('ab', { MINIPERF_TOOLS_DIR: tools }), join(tools, 'ab', '2.4.66', 'bin', exe));
  assert.equal(classicInstalled('ab', {}), undefined);
});

test('on the first run a program on PATH wins, and without downloads the message names every way out', async t => {
  const work = await mkdtemp(join(tmpdir(), 'miniperf-classic-first-'));
  t.after(() => rm(work, { recursive: true, force: true, maxRetries: 10 }));
  const program = join(work, process.platform === 'win32' ? 'siege.exe' : 'siege');
  await writeFile(program, '#!/bin/sh\n', { mode: 0o755 });
  assert.deepEqual(await ensureClassic('siege', { env: { PATH: work, XDG_CACHE_HOME: work } }), { binary: program, managed: false });
  const before = process.env.MINIPERF_DISABLE_DOWNLOADS;
  process.env.MINIPERF_DISABLE_DOWNLOADS = '1';
  t.after(() => { if (before === undefined) delete process.env.MINIPERF_DISABLE_DOWNLOADS; else process.env.MINIPERF_DISABLE_DOWNLOADS = before; });
  await assert.rejects(ensureClassic('ab', { env: { PATH: work, XDG_CACHE_HOME: work, MINIPERF_DISABLE_DOWNLOADS: '1' } }),
    /ab is not on PATH and downloads are disabled; install it, set MINIPERF_AB_PATH, or unset MINIPERF_DISABLE_DOWNLOADS/);
});

test('runs that start together install a tool once and all get it', async t => {
  const work = await mkdtemp(join(tmpdir(), 'miniperf-classic-together-'));
  t.after(() => rm(work, { recursive: true, force: true, maxRetries: 10 }));
  await mkdir(join(work, 'a', 'bin'), { recursive: true });
  await writeFile(join(work, 'a', 'bin', 'ab'), 'ab');
  await writeFile(join(work, 'a', 'LICENSE'), 'x');
  await tar.c({ file: join(work, 'ab.tar.gz'), gzip: true, cwd: join(work, 'a') }, ['bin', 'LICENSE']);
  const bytes = await readFile(join(work, 'ab.tar.gz'));
  let served = 0;
  const server = createServer((_, res) => { served++; setTimeout(() => res.end(bytes), 100); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const program = `
    import { installEngine } from ${JSON.stringify(new URL('../dist/installers/index.js', import.meta.url).href)};
    import { classicPin } from ${JSON.stringify(new URL('../dist/installers/classic.js', import.meta.url).href)};
    await installEngine('ab', { toolsDir: ${JSON.stringify(join(work, 'tools'))} }, { ab: [() => classicPin('ab', 'linux', 'x64',
      { base: 'http://127.0.0.1:${server.address().port}', tag: 'x' }, { 'ab-linux-x64': '${createHash('sha256').update(bytes).digest('hex')}' })] });`;
  await Promise.all(Array.from({ length: 4 }, () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', program])));
  assert.equal(served, 1);
  assert.deepEqual((await readdir(join(work, 'tools'))).sort(), ['ab', 'tools.json']);
});
