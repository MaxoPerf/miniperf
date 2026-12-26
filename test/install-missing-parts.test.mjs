// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {browserPin, unpackDeb, untar} from '../dist/installers/browsers.js';
import {jvmPin, junitConsoleJar, testngJar} from '../dist/installers/pins-jvm.js';
import {installEngine} from '../dist/installers/index.js';
import {k6BrowserEnvironment} from '../dist/executors/load/k6-browser-chrome.js';
import {ensureJunitJar, ensureTestngClasspath} from '../dist/installers/runtimes.js';

const exec = promisify(execFile);
const scratch = async t => { const dir = await mkdtemp(join(tmpdir(), 'miniperf-parts-')); t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 10})); return dir; };
const real = process.env.MINIPERF_TEST_ENGINE_INSTALLS === 'all';

/** A Debian package: the `ar` archive of a debian-binary file, a control file and the data archive. */
async function deb(dir, dataArchive) {
  const member = (name, data) => Buffer.concat([Buffer.from(name.padEnd(16) + '0'.padEnd(12) + '0'.padEnd(6) + '0'.padEnd(6) + '100644'.padEnd(8) + String(data.length).padEnd(10) + '`\n', 'latin1'), data, data.length % 2 ? Buffer.from('\n') : Buffer.alloc(0)]);
  const out = join(dir, 'x.deb');
  await writeFile(out, Buffer.concat([Buffer.from('!<arch>\n'), member('debian-binary/', Buffer.from('2.0\n')), member('control.tar.gz/', Buffer.from('abc')), member('data.tar.xz/', await readFile(dataArchive))]));
  return out;
}

test('JUnit, TestNG and Edge are pinned with an HTTPS URL and a SHA-256, and Edge has the major version of msedgedriver', () => {
  for (const pin of [jvmPin('junit'), jvmPin('testng'), browserPin('edge', 'linux', 'x64'), browserPin('edge', 'darwin', 'arm64')]) {
    for (const file of [pin.archive, ...(pin.extra ?? [])]) { assert.match(file.url, /^https:\/\/(?:repo1\.maven\.org|packages\.microsoft\.com|msedge\.sf\.dl\.delivery\.mp\.microsoft\.com)\//); assert.match(file.sha256, /^[0-9a-f]{64}$/); }
  }
  assert.equal(jvmPin('testng').extra.length, 3);
  assert.equal(browserPin('edge', 'linux', 'x64').version.split('.')[0], browserPin('msedgedriver', 'linux', 'x64').version.split('.')[0]);
  assert.match(browserPin('edge', 'linux', 'x64').archive.url, /microsoft-edge-stable_159\.0\.4402\.72-1_amd64\.deb$/);
  assert.match(browserPin('edge', 'darwin', 'x64').archive.url, /MicrosoftEdge-159\.0\.4402\.72\.pkg$/);
});

test('Windows and Linux arm64 have no Edge to install and say what to do', () => {
  assert.throws(() => browserPin('edge', 'win32', 'x64'), /Windows ships Edge.*https:\/\/www\.microsoft\.com\/edge/);
  assert.throws(() => browserPin('edge', 'linux', 'arm64'), /Microsoft publishes no Edge for linux-arm64/);
});

test('a Debian package unpacks without root, with xz and without it (Python reads the .tar.xz)', async t => {
  if (process.platform === 'win32') return t.skip('Linux tools');
  const dir = await scratch(t), src = join(dir, 'src');
  await mkdir(join(src, 'opt', 'microsoft', 'msedge'), {recursive: true});
  await writeFile(join(src, 'opt', 'microsoft', 'msedge', 'msedge'), '#!/bin/sh\n');
  await symlink('/opt/microsoft/msedge/msedge', join(src, 'opt', 'link'));
  await exec('tar', ['-cJf', join(dir, 'data.tar.xz'), '-C', src, '.']);
  const file = await deb(dir, join(dir, 'data.tar.xz'));
  const stage = join(dir, 'stage'); await mkdir(stage);
  await unpackDeb(file, stage, 'Edge');
  assert.equal(await readFile(join(stage, 'opt', 'microsoft', 'msedge', 'msedge'), 'utf8'), '#!/bin/sh\n');
  await assert.rejects(stat(join(stage, '.data.tar.xz')), 'the data archive is removed');
  // A PATH with tar and Python but no xz.
  const bin = join(dir, 'bin'); await mkdir(bin);
  for (const name of ['tar', 'python3']) await symlink((await exec('sh', ['-c', `command -v ${name}`])).stdout.trim(), join(bin, name));
  const stage2 = join(dir, 'stage2'); await mkdir(stage2);
  const path = process.env.PATH; process.env.PATH = bin;
  try { await unpackDeb(file, stage2, 'Edge'); } finally { process.env.PATH = path; }
  assert.equal(await readFile(join(stage2, 'opt', 'microsoft', 'msedge', 'msedge'), 'utf8'), '#!/bin/sh\n');
  await assert.rejects(unpackDeb(join(dir, 'data.tar.xz'), stage, 'Edge'), /not a Debian package/);
  await assert.rejects(untar(join(src, 'opt', 'microsoft', 'msedge', 'msedge'), stage, 'Edge'), /could not unpack Edge/);
});

test('a k6 script that opens a browser gets Chrome from the cache unless the user or the machine has one', async t => {
  if (process.platform !== 'linux' || existsSync('/opt/google/chrome/chrome')) return t.skip('a Linux machine without a Chrome in k6\'s own search list');
  const dir = await scratch(t), cache = join(dir, 'cache'), env = {...process.env, XDG_CACHE_HOME: cache, MINIPERF_DISABLE_DOWNLOADS: '1', PATH: join(dir, 'empty'), K6_BROWSER_EXECUTABLE_PATH: ''};
  await mkdir(join(dir, 'empty'));
  const browser = join(dir, 'b.js'), http = join(dir, 'h.js');
  await writeFile(browser, "import { browser } from 'k6/browser';\nexport default async function () {}\n");
  await writeFile(http, "import http from 'k6/http';\nexport default function () {}\n");
  assert.deepEqual(await k6BrowserEnvironment(http, env), {}, 'no browser in the script');
  assert.deepEqual(await k6BrowserEnvironment(browser, {...env, K6_BROWSER_EXECUTABLE_PATH: '/mine/chrome'}), {}, 'the user names one');
  // Nothing on the machine and nothing cached, downloads off: nothing to add; k6 reports it.
  assert.deepEqual(await k6BrowserEnvironment(browser, env), {});
  // The pinned Chrome in the cache is handed over.
  const chrome = join(cache, 'miniperf', 'tools', 'runtimes', 'chrome', browserPin('chrome').version, 'chrome');
  await mkdir(join(chrome, '..'), {recursive: true}); await writeFile(chrome, '#!/bin/sh\n'); await chmod(chrome, 0o755);
  assert.deepEqual(await k6BrowserEnvironment(browser, env), {K6_BROWSER_EXECUTABLE_PATH: chrome});
  // A Chrome that k6 finds on PATH wins.
  await writeFile(join(dir, 'empty', 'chromium'), '#!/bin/sh\n'); await chmod(join(dir, 'empty', 'chromium'), 0o755);
  assert.deepEqual(await k6BrowserEnvironment(browser, env), {});
});

test('JUnit and TestNG stop with the setting to use when downloads are off and the cache is empty', async t => {
  const dir = await scratch(t), env = {...process.env, XDG_CACHE_HOME: dir, MINIPERF_DISABLE_DOWNLOADS: '1'};
  await assert.rejects(ensureJunitJar({env}), /JUnit is not in the MiniPerf cache and downloads are disabled; set moduleSettings\.consoleJar/);
  await assert.rejects(ensureTestngClasspath({env}), /TestNG is not in the MiniPerf cache and downloads are disabled; set moduleSettings\.testngClasspath/);
});

test('the real JUnit console jar and TestNG with its libraries install, and install again offline', {skip: !real && 'MINIPERF_TEST_ENGINE_INSTALLS=all'}, async t => {
  const dir = await scratch(t);
  await installEngine('junit', {toolsDir: dir}); await installEngine('testng', {toolsDir: dir});
  assert.ok((await stat(join(dir, 'junit', jvmPin('junit').version, junitConsoleJar))).size > 1e6);
  const root = join(dir, 'testng', jvmPin('testng').version);
  assert.ok((await stat(join(root, testngJar))).size > 1e5);
  for (const jar of ['jcommander-1.82.jar', 'slf4j-api-1.7.36.jar', 'jquery-3.7.1.jar']) assert.ok((await stat(join(root, 'lib', 'ext', jar))).size > 1e4, jar);
  await installEngine('junit', {toolsDir: dir, offline: true}); await installEngine('testng', {toolsDir: dir, offline: true});
  if (process.platform === 'linux' && process.arch === 'x64') {
    await installEngine('edge', {toolsDir: dir});
    assert.ok((await stat(join(dir, 'edge', browserPin('edge').version, 'opt', 'microsoft', 'msedge', 'msedge'))).size > 1e6);
    await installEngine('edge', {toolsDir: dir, offline: true});
  }
});
