// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as tar from 'tar';
import { runtimePin, runtimeProgram, runtimeVersions } from '../dist/installers/pins-runtimes.js';
import { pythonRows, enginePins } from '../dist/installers/table.js';
import { ensureRuntime } from '../dist/installers/runtimes.js';
import { installEngine } from '../dist/installers/index.js';
import { extractArchive } from '../dist/tools.js';
import { nativeToolManifests } from '../dist/native-tools.js';

const exec = promisify(execFile);
const systems = [['linux', 'x64'], ['linux', 'arm64'], ['darwin', 'x64'], ['darwin', 'arm64'], ['win32', 'x64']];
const scratch = async t => { const dir = await mkdtemp(join(tmpdir(), 'miniperf-runtimes-')); t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 10})); return dir; };

test('each runtime has a pinned archive for every system, chosen by platform and processor', () => {
  const urls = new Set();
  for (const name of Object.keys(runtimeVersions)) for (const [platform, arch] of systems) {
    const pin = runtimePin(name, platform, arch);
    assert.match(pin.archive.sha256, /^[0-9a-f]{64}$/, `${name} ${platform}-${arch}`);
    assert.match(pin.archive.url, /^https:\/\//);
    assert.equal(pin.format, (platform === 'win32' && name !== 'cpython') || name === 'maven' ? 'zip' : 'tar.gz', `${name} ${platform}`);
    assert.equal(pin.version, runtimeVersions[name]);
    urls.add(pin.archive.url);
  }
  assert.equal(urls.size, 21, 'no two systems share a file (Maven is one ZIP for all)');
  assert.match(runtimePin('cpython', 'darwin', 'arm64').archive.url, /aarch64-apple-darwin-install_only\.tar\.gz$/);
  assert.match(runtimePin('cpython', 'win32', 'x64').archive.url, /x86_64-pc-windows-msvc-install_only\.tar\.gz$/);
  assert.match(runtimePin('java', 'linux', 'arm64').archive.url, /jdk_aarch64_linux_hotspot/);
  assert.match(runtimePin('java', 'win32', 'x64').archive.url, /jdk_x64_windows_hotspot.*\.zip$/);
  assert.match(runtimePin('dotnet', 'darwin', 'x64').archive.url, /dotnet-sdk-8\.0\.428-osx-x64\.tar\.gz$/);
  assert.match(runtimePin('dotnet', 'win32', 'x64').archive.url, /dotnet-sdk-8\.0\.428-win-x64\.zip$/);
});

test('the program inside each runtime depends on the system', () => {
  assert.equal(runtimePin('java', 'darwin', 'arm64').check, 'Contents/Home/bin/java');
  assert.equal(runtimePin('java', 'win32', 'x64').check, 'bin/java.exe');
  assert.equal(runtimePin('java', 'linux', 'x64').check, 'bin/java');
  assert.equal(runtimePin('cpython', 'win32', 'x64').check, 'python.exe');
  assert.equal(runtimePin('cpython', 'linux', 'x64').check, 'bin/python3');
  assert.equal(runtimePin('dotnet', 'win32', 'x64').check, 'dotnet.exe');
  assert.equal(runtimeProgram('java', 'R', 'darwin'), 'R/Contents/Home/bin/java');
  assert.equal(runtimeProgram('dotnet', 'R', 'linux'), 'R/dotnet');
});

test('a system without a build stops with its name before any download', () => {
  assert.throws(() => runtimePin('java', 'win32', 'arm64'), /java has no build for windows-arm64\. Use the container image/);
  assert.throws(() => runtimePin('dotnet', 'linux', 'ia32'), /dotnet has no build for linux-ia32/);
});

test('the JDK for Java engines and the engine table agree', () => {
  assert.equal(enginePins.java[0]().version, runtimeVersions.java);
  for (const [platform, arch] of systems) {
    const manifest = nativeToolManifests[`java:${platform}:${arch}`];
    assert.equal(manifest.sha256, runtimePin('java', platform, arch).archive.sha256);
    assert.ok(manifest.executable.startsWith('jdk-17.0.21.1+2/'), manifest.executable);
    assert.equal(manifest.links, true);
  }
});

test('python packages are locked for each system and processor with one version of each package', () => {
  const linux = pythonRows('linux', 'x64');
  const names = new Set(linux.map(r => r.name));
  for (const [platform, arch] of systems) {
    const rows = pythonRows(platform, arch);
    assert.equal(new Set(rows.map(r => r.name)).size, rows.length, `${platform}-${arch} lists a package twice`);
    for (const name of names) assert.ok(rows.some(r => r.name === name), `${platform}-${arch} lacks ${name}`);
    for (const r of rows.filter(row => row.arch !== 'any' && !row.sdist)) {
      const wheel = r.url.split('/').at(-1);
      if (wheel.endsWith('-none-any.whl')) continue; // a pure package that only this system's resolution needs
      const tag = {linux: /manylinux/, darwin: /macosx/, win32: /win_amd64/}[platform];
      assert.match(wheel, tag, `${platform}-${arch} ${r.name}`);
      if (platform === 'linux') assert.match(wheel, arch === 'x64' ? /x86_64/ : /aarch64/);
      if (platform === 'darwin') assert.match(wheel, arch === 'x64' ? /x86_64|universal2/ : /arm64|universal2/);
      assert.match(wheel, /cp311|abi3|py3|cp3/, 'built for CPython 3.11');
    }
  }
  const windows = pythonRows('win32', 'x64').map(r => r.name);
  assert.ok(windows.includes('colorama'), 'pytest needs colorama on Windows');
  assert.ok(!pythonRows('linux', 'x64').some(r => r.name === 'colorama'));
  // macOS has no wheel for the newest gevent: one older, consistent set is locked.
  assert.equal(pythonRows('darwin', 'arm64').find(r => r.name === 'gevent').version, '25.5.1');
  assert.equal(pythonRows('linux', 'x64').find(r => r.name === 'gevent').version, '26.9.0');
  // The row of a system replaces the general row of the same package.
  assert.equal(pythonRows('darwin', 'x64').find(r => r.name === 'pyopenssl').version, '26.2.0');
  assert.equal(pythonRows('darwin', 'arm64').find(r => r.name === 'pyopenssl').version, '26.5.1');
});

test('a runtime on PATH wins and nothing is installed', async t => {
  const dir = await scratch(t);
  for (const name of ['java', 'javac', 'dotnet']) await writeFile(join(dir, name), '#!/bin/sh\n', {mode: 0o755});
  const env = {PATH: dir, MINIPERF_DISABLE_DOWNLOADS: '1'};
  assert.equal(await ensureRuntime('java', {env}), undefined);
  assert.equal(await ensureRuntime('dotnet', {env}), undefined);
  assert.equal(env.JAVA_HOME, undefined);
});

test('a JDK without javac is not enough for JUnit; with downloads off the missing program is named', async t => {
  const dir = await scratch(t);
  await writeFile(join(dir, 'java'), '#!/bin/sh\n', {mode: 0o755});
  await assert.rejects(ensureRuntime('java', {env: {PATH: dir, XDG_CACHE_HOME: dir, MINIPERF_DISABLE_DOWNLOADS: '1'}}), /java \(javac\) is not on PATH and downloads are disabled/);
  await assert.rejects(ensureRuntime('dotnet', {env: {PATH: dir, XDG_CACHE_HOME: dir, MINIPERF_DISABLE_DOWNLOADS: '1'}}), /dotnet \(dotnet\) is not on PATH/);
});

test('archive links stay inside the archive, and only when the caller allows links', async t => {
  const dir = await scratch(t), src = join(dir, 'src');
  await mkdir(join(src, 'tool', 'bin'), {recursive: true});
  await writeFile(join(src, 'tool', 'bin', 'real'), 'x', {mode: 0o755});
  await symlink('real', join(src, 'tool', 'bin', 'alias'));
  const good = join(dir, 'good.tgz');
  await tar.c({file: good, gzip: true, cwd: src}, ['tool']);
  await assert.rejects(extractArchive(good, join(dir, 'a'), 'tar.gz'), /Unsafe archive link/);
  await extractArchive(good, join(dir, 'b'), 'tar.gz', undefined, undefined, undefined, true);
  assert.equal(await readFile(join(dir, 'b', 'tool', 'bin', 'alias'), 'utf8'), 'x');
  for (const [name, target] of [['up', '../../../etc/passwd'], ['abs', '/etc/passwd'], ['win', 'C:\\Windows']]) {
    const bad = join(dir, name), badSrc = join(dir, name + '-src');
    await mkdir(join(badSrc, 'tool'), {recursive: true});
    await symlink(target, join(badSrc, 'tool', 'evil'));
    await tar.c({file: bad + '.tgz', gzip: true, cwd: badSrc}, ['tool']);
    await assert.rejects(extractArchive(bad + '.tgz', join(dir, name + '-out'), 'tar.gz', undefined, undefined, undefined, true), /Unsafe archive link/, name);
  }
});

// Real downloads of the three runtimes (about 450 MB). Linux only here; macOS and Windows run in the matrix.
const all = process.env.MINIPERF_TEST_ENGINE_INSTALLS === 'all';
test('cpython, java and dotnet install, start offline, and a private CPython carries the python packages', {skip: !all && 'set MINIPERF_TEST_ENGINE_INSTALLS=all', timeout: 900_000}, async t => {
  const tools = await scratch(t);
  for (const name of ['cpython', 'java', 'dotnet']) await installEngine(name, {toolsDir: tools});
  const run = (name, args) => exec(runtimeProgram(name, join(tools, name, runtimeVersions[name])), args, {env: {...process.env, MINIPERF_DISABLE_DOWNLOADS: '1'}});
  assert.match((await run('cpython', ['-I', '-c', 'import sys,ssl,venv;print(sys.version_info[:2])'])).stdout, /\(3, 11\)/);
  assert.match((await run('java', ['-version'])).stderr, /17\.0\.21\.1/);
  assert.match((await run('dotnet', ['--version'])).stdout, /8\.0\.428/);
  await exec(runtimeProgram('java', join(tools, 'java', runtimeVersions.java)).replace(/java$/, 'javac'), ['-version']);
  // A second install fetches nothing: downloads off.
  process.env.MINIPERF_DISABLE_DOWNLOADS = '1';
  t.after(() => { delete process.env.MINIPERF_DISABLE_DOWNLOADS; });
  await installEngine('java', {toolsDir: tools, offline: true});
});

test('Chrome and ChromeDriver are one pair, and each system has its own file and program', async () => {
  const {browserPin, browserVersions} = await import('../dist/installers/browsers.js');
  assert.equal(browserVersions.chrome, browserVersions.chromedriver);
  const files = new Set();
  for (const [platform, arch] of systems) for (const name of Object.keys(browserVersions)) {
    // Microsoft has no msedgedriver (and no Edge) for Linux on arm64.
    if (name === 'msedgedriver' && platform === 'linux' && arch === 'arm64') { assert.throws(() => browserPin(name, platform, arch), /msedgedriver has no build for linux-arm64/); continue; }
    // Windows ships Edge, and Microsoft has no Edge for Linux on arm64.
    if (name === 'edge' && (platform === 'win32' || arch === 'arm64' && platform === 'linux')) { assert.throws(() => browserPin(name, platform, arch), /Edge/); continue; }
    const pin = browserPin(name, platform, arch);
    assert.match(pin.archive.sha256, /^[0-9a-f]{64}$/);
    assert.match(pin.archive.url, /^https:\/\//);
    files.add(pin.archive.sha256);
  }
  assert.equal(files.size, 24, 'the two Mac builds of geckodriver, Firefox and Edge are one universal file each');
  assert.equal(browserPin('chrome', 'darwin', 'arm64').check, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
  assert.equal(browserPin('chrome', 'win32', 'x64').check, 'chrome.exe');
  assert.equal(browserPin('chromedriver', 'win32', 'x64').check, 'chromedriver.exe');
  assert.equal(browserPin('chromedriver', 'linux', 'arm64').check, 'chromedriver');
  assert.match(browserPin('chromedriver', 'darwin', 'x64').archive.url, /\/mac-x64\/chromedriver-mac-x64\.zip$/);
  assert.match(browserPin('geckodriver', 'win32', 'x64').archive.url, /geckodriver-v0\.37\.1-win64\.zip$/);
  assert.throws(() => browserPin('chrome', 'win32', 'arm64'), /chrome has no build for windows-arm64/);
});

test('a ZIP link (macOS frameworks) is accepted only when allowed and only inside the archive', async t => {
  const dir = await scratch(t);
  const zip = async (name, target) => {
    const file = join(dir, name + '.zip');
    await exec('python3', ['-I', '-c', `import zipfile,sys
z=zipfile.ZipFile(sys.argv[1],'w')
z.writestr('app/real','x')
i=zipfile.ZipInfo('app/alias');i.create_system=3;i.external_attr=0o120777<<16
z.writestr(i,sys.argv[2]);z.close()`, file, target]);
    return file;
  };
  const ok = await zip('ok', 'real');
  await assert.rejects(extractArchive(ok, join(dir, 'a'), 'zip'), /Unsafe archive link/);
  await extractArchive(ok, join(dir, 'b'), 'zip', undefined, undefined, undefined, true);
  assert.equal(await readFile(join(dir, 'b', 'app', 'alias'), 'utf8'), 'x');
  for (const target of ['../../outside', '/etc/passwd']) await assert.rejects(extractArchive(await zip('bad' + target.length, target), join(dir, 'c' + target.length), 'zip', undefined, undefined, undefined, true), /Unsafe archive link/, target);
});
