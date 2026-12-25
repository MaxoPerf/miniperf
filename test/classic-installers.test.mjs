// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tar from 'tar';
import { classicInstalled, classicPin } from '../dist/installers/classic.js';
import { classicBuilds, classicGaps, classicVersions } from '../dist/installers/pins-classic.js';
import { installEngine, selectPin } from '../dist/installers/index.js';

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

test('a system without a build says why and names the container command and the path variable', () => {
  for (const [tool, os] of [['siege', 'win32'], ['tsung', 'win32'], ['ab', 'win32'], ['ab', 'linux']]) {
    assert.throws(() => classicPin(tool, os, 'x64'), error => {
      assert.match(error.message, new RegExp(`^${tool} has no MiniPerf build for ${os}/x64: `));
      assert.match(error.message, /docker run --rm -it/);
      assert.ok(error.message.includes(`--install-tools ${tool} --tools-dir`));
      assert.ok(error.message.includes(`MINIPERF_${tool.toUpperCase()}_PATH`));
      return true;
    });
  }
  assert.ok(classicGaps['siege-win32'].includes('POSIX'));
  assert.ok(classicGaps['tsung-win32'].includes('no Windows release'));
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
  assert.throws(() => classicPin('tsung', 'linux', 'x64', release, builds), /no build for linux\/x64 has been published/);
  assert.throws(() => classicPin('tsung', 'linux', 'arm64', { ...release, tag: '' }, builds), /no build has been published yet/);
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
