// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { browserPin, driverTool } from '../dist/installers/browsers.js';
import { blockedSandbox, browserVersion, ensureBrowser, findEdge } from '../dist/installers/runtimes.js';
import { playwrightBrowsers, seleniumBrowsers, withPathFirst } from '../dist/executors/functional/browser-names.js';
import { installWdioBrowsers } from '../dist/executors/functional/wdio.js';

const exec = promisify(execFile);
const scratch = async t => { const dir = await mkdtemp(join(tmpdir(), 'miniperf-browsers-')); t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 10})); return dir; };

test('the driver is chosen by the version of the browser, and a version without a pinned driver says which one exists', () => {
  assert.equal(driverTool('chrome', '159.0.8154.112'), 'chromedriver');
  assert.equal(driverTool('edge', '159.0.4402.1'), 'msedgedriver');
  assert.equal(driverTool('firefox', '128.0'), 'geckodriver');
  assert.throws(() => driverTool('chrome', '140.0.1.2'), /No chromedriver is known for chrome 140\.0\.1\.2: MiniPerf has chromedriver 159 only/);
  assert.throws(() => driverTool('edge', undefined), /No msedgedriver is known for edge \(unknown version\)/);
});

test('Firefox is pinned with the publisher digest for each system and unpacks without administrator rights', () => {
  const linux = browserPin('firefox', 'linux', 'x64'), windows = browserPin('firefox', 'win32', 'x64');
  assert.match(linux.archive.url, /^https:\/\/archive\.mozilla\.org\/pub\/firefox\/releases\/153\.9\.0esr\/linux-x86_64\/en-US\/firefox-153\.9\.0esr\.tar\.xz$/);
  assert.equal(linux.archive.sha256, '59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99');
  assert.equal(windows.check, 'firefox.exe');
  assert.equal(windows.archive.file, 'Firefox Setup 153.9.0esr.exe');
  assert.equal(browserPin('firefox', 'darwin', 'arm64').check, 'Contents/MacOS/firefox');
  assert.equal(typeof linux.unpack, 'function');
});

test('msedgedriver has a build for Windows, macOS and Linux x64 and none for Linux arm64', () => {
  assert.match(browserPin('msedgedriver', 'win32', 'x64').archive.url, /\/159\.0\.4402\.72\/edgedriver_win64\.zip$/);
  assert.match(browserPin('msedgedriver', 'darwin', 'arm64').archive.url, /\/edgedriver_mac64_m1\.zip$/);
  assert.equal(browserPin('msedgedriver', 'win32', 'x64').check, 'msedgedriver.exe');
  assert.throws(() => browserPin('msedgedriver', 'linux', 'arm64'), /msedgedriver has no build for linux-arm64/);
});

test('the Firefox tarball unpacks into a stage folder through the system tar', async t => {
  if (process.platform !== 'linux') return t.skip('linux unpack step');
  const {unpackFirefox} = await import('../dist/installers/browsers.js');
  const dir = await scratch(t), src = join(dir, 'src');
  await mkdir(join(src, 'firefox'), {recursive: true});
  await writeFile(join(src, 'firefox', 'firefox'), '#!/bin/sh\n');
  await exec('tar', ['-cJf', join(dir, 'f.tar.xz'), '-C', src, 'firefox']);
  await mkdir(join(dir, 'stage'));
  await unpackFirefox('linux', join(dir, 'f.tar.xz'), join(dir, 'stage'));
  assert.equal(await readFile(join(dir, 'stage', 'firefox', 'firefox'), 'utf8'), '#!/bin/sh\n');
  await assert.rejects(unpackFirefox('linux', join(dir, 'src', 'firefox', 'firefox'), join(dir, 'stage')), /tar could not unpack Firefox/);
});

test('on Windows the Firefox setup program installs silently into the stage folder: it has no option to only extract', async t => {
  if (process.platform === 'win32') return t.skip('shell script setup program');
  const {unpackFirefox} = await import('../dist/installers/browsers.js');
  const dir = await scratch(t), stage = join(dir, 'stage dir'), setup = join(dir, 'Firefox Setup.exe');
  // A stand-in for the setup program: it records its arguments and puts firefox.exe into the install folder it was given.
  await writeFile(setup, '#!/bin/sh\nprintf "%s\\n" "$@" > "$0.args"\nfor a in "$@"; do case "$a" in /InstallDirectoryPath=*) d="${a#/InstallDirectoryPath=}"; d="${d#\\"}"; d="${d%\\"}";; esac; done\nmkdir -p "$d" && : > "$d/firefox.exe"\n');
  await chmod(setup, 0o755);
  await mkdir(stage);
  await unpackFirefox('win32', setup, stage);
  assert.deepEqual(await readdir(stage), ['firefox']);
  assert.ok(existsSync(join(stage, 'firefox', 'firefox.exe')));
  const args = (await readFile(`${setup}.args`, 'utf8')).trim().split('\n');
  for (const arg of ['/S', '/TaskbarShortcut=false', '/DesktopShortcut=false', '/StartMenuShortcut=false', '/MaintenanceService=false', '/RegisterDefaultAgent=false']) assert.ok(args.includes(arg), arg);
  assert.ok(args.some(arg => arg.startsWith('/InstallDirectoryPath=') && arg.includes('stage dir')), args.join(' '));
  await writeFile(setup, '#!/bin/sh\nexit 0\n');
  await assert.rejects(unpackFirefox('win32', setup, join(dir, 'other')), /did not install firefox\.exe/);
});

test('on Windows the version comes from the folder of the version beside the program, without starting a program', async t => {
  const dir = await scratch(t);
  await mkdir(join(dir, '159.0.4402.72')); await mkdir(join(dir, 'Installer'));
  assert.equal(await browserVersion(join(dir, 'msedge.exe'), 'win32'), '159.0.4402.72');
});

test('a version is read from the program, and a named browser without a pinned driver only stops without downloads', async t => {
  if (process.platform === 'win32') return t.skip('shell script program');
  const dir = await scratch(t), chrome = join(dir, 'chrome');
  await writeFile(chrome, '#!/bin/sh\necho "Google Chrome 140.0.7000.1"\n'); await chmod(chrome, 0o755);
  assert.equal(await browserVersion(chrome), '140.0.7000.1');
  await assert.rejects(ensureBrowser('chrome', {binary: chrome, env: {...process.env, XDG_CACHE_HOME: dir, MINIPERF_DISABLE_DOWNLOADS: '1'}}), /No chromedriver is known for chrome 140\.0\.7000\.1/);
  // With downloads, Selenium and WebdriverIO fetch the driver that fits, so a browser that updated itself still works.
  assert.deepEqual(await ensureBrowser('chrome', {binary: chrome, env: {...process.env, XDG_CACHE_HOME: dir, MINIPERF_DISABLE_DOWNLOADS: ''}}), {binary: chrome});
  // A driver that the test names is used as it is.
  assert.deepEqual(await ensureBrowser('chrome', {binary: chrome, driver: '/x/chromedriver'}), {binary: chrome, driver: '/x/chromedriver'});
});

test('Edge: the installed one wins; without one, downloads off stop with the way out, and the other browsers leave the system in charge', async t => {
  const dir = await scratch(t), env = {...process.env, XDG_CACHE_HOME: dir, MINIPERF_DISABLE_DOWNLOADS: '1'};
  const pinned = process.platform === 'darwin' || process.platform === 'linux' && process.arch === 'x64';
  if (!findEdge(env)) await assert.rejects(ensureBrowser('edge', {env}), pinned ? /Microsoft Edge is not installed and downloads are disabled/ : /Edge/);
  assert.deepEqual(await ensureBrowser('chrome', {env}), {});
  assert.deepEqual(await ensureBrowser('firefox', {env}), {});
});

test('the browsers that Python tests and Playwright configs name are found', async t => {
  const dir = await scratch(t);
  await writeFile(join(dir, 'test_a.py'), 'from selenium import webdriver\nd = webdriver.Chrome()\n');
  await mkdir(join(dir, 'sub')); await writeFile(join(dir, 'sub', 'test_b.py'), 'o = FirefoxOptions()\nEdgeOptions()\n');
  assert.deepEqual((await seleniumBrowsers(dir)).sort(), ['chrome', 'edge', 'firefox']);
  assert.deepEqual(await seleniumBrowsers(join(dir, 'test_a.py')), ['chrome']);
  assert.deepEqual(await playwrightBrowsers(dir), ['chromium']);
  await writeFile(join(dir, 'playwright.config.ts'), "projects:[{use:{...devices['Desktop Firefox']}},{use:{...devices['iPhone 13']}},{use:{channel:'msedge'}}]");
  assert.deepEqual((await playwrightBrowsers(dir)).sort(), ['firefox', 'msedge', 'webkit']);
  assert.deepEqual(withPathFirst({Path: 'C:\\x'}, ['D:\\d']), {Path: 'D:\\d' + (process.platform === 'win32' ? ';' : ':') + 'C:\\x'});
  assert.deepEqual(withPathFirst({PATH: '/x'}, []), {});
});

test('WebdriverIO capabilities get the cached browser and driver; a grid or a driver already named is left alone', async t => {
  const dir = await scratch(t), chrome = join(dir, 'chrome');
  if (process.platform === 'win32') return t.skip('shell script program');
  await writeFile(chrome, '#!/bin/sh\necho "Chromium 159.0.1.1"\n'); await chmod(chrome, 0o755);
  const caps = [{browserName: 'chrome', 'goog:chromeOptions': {binary: chrome}}, {browserName: 'chrome', 'wdio:chromedriverOptions': {binary: '/mine'}}, {browserName: 'safari'}];
  const saved = process.env.XDG_CACHE_HOME; process.env.XDG_CACHE_HOME = dir; process.env.MINIPERF_DISABLE_DOWNLOADS = '1';
  t.after(() => { if (saved === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = saved; delete process.env.MINIPERF_DISABLE_DOWNLOADS; });
  const out = await installWdioBrowsers({capabilities: caps});
  // With downloads off and nothing cached there is no driver to add; the named ones stay as they are.
  assert.deepEqual(out.capabilities[1], caps[1]);
  assert.deepEqual(out.capabilities[2], caps[2]);
  assert.equal(out.capabilities[0]['goog:chromeOptions'].binary, chrome);
  const remote = {hostname: 'grid', capabilities: caps};
  assert.equal(await installWdioBrowsers(remote), remote);
});

test('a blocked browser sandbox is named with its fix, only where it can be the cause', () => {
  assert.match(blockedSandbox({platform: 'linux', uid: 1000, restricted: '1\n'}), /once as root: https:\/\/miniperf\.io\/library\/docs-native-tools\.html#a-browser-that-ubuntu-does-not-start$/);
  assert.equal(blockedSandbox({platform: 'linux', uid: 1000, restricted: '0\n'}), undefined);
  assert.equal(blockedSandbox({platform: 'linux', uid: 0, restricted: '1'}), undefined);
  assert.equal(blockedSandbox({platform: 'darwin', uid: 501}), undefined);
});

test('a newer Ubuntu uses the Playwright builds for 24.04, and other systems keep the choice of Playwright', async () => {
  const {playwrightPlatform} = await import('../dist/installers/playwright-platform.js');
  assert.equal(playwrightPlatform('NAME="Ubuntu"\nVERSION_ID="26.04"\nID=ubuntu\nID_LIKE=debian\n', 'x64'), 'ubuntu24.04-x64');
  assert.equal(playwrightPlatform('ID=pop\nVERSION_ID="26.04"\n', 'arm64'), 'ubuntu24.04-arm64');
  for (const [release, arch] of [['ID=ubuntu\nVERSION_ID="24.04"\n', 'x64'], ['ID=debian\nVERSION_ID="13"\n', 'x64'], ['ID=fedora\nVERSION_ID=44\n', 'x64'],
    ['ID=ubuntu\nVERSION_ID="26.04"\n', 'riscv64'], ['', 'x64']]) assert.equal(playwrightPlatform(release, arch), undefined, release);
});

test('a refused browser download is reported with the words of the server, not with a call stack', async t => {
  if (process.platform === 'win32') return t.skip('shell script program');
  const {installPlaywrightBrowsers} = await import('../dist/executors/functional/browser-names.js');
  const dir = await scratch(t), command = join(dir, 'playwright');
  await writeFile(command, '#!/bin/sh\nprintf "Error: Download failed: server returned code 403\\n    at first (x.js:1:1)\\nError: Download failed: server returned code 451\\n    at IncomingMessage.emit (node:events:531:35)\\n" >&2\nexit 1\n');
  await chmod(command, 0o755);
  // As root, Playwright also gets its system packages; the message is the same.
  await assert.rejects(installPlaywrightBrowsers(command, dir, {...process.env, MINIPERF_DISABLE_DOWNLOADS: ''}),
    error => error.message.endsWith('chromium: Error: Download failed: server returned code 451'));
});

test('Chrome on Windows is prepared for its sandbox by its own setup program, whose exit code decides nothing', async t => {
  if (process.platform === 'win32') return t.skip('shell script setup program');
  const {browserPin, unpackWindowsChrome} = await import('../dist/installers/browsers.js');
  assert.equal(browserPin('chrome', 'win32', 'x64').unpack, unpackWindowsChrome);
  assert.equal(browserPin('chrome', 'linux', 'x64').unpack, undefined);
  const dir = await scratch(t), zip = join(dir, 'chrome.zip'), stage = join(dir, 'stage');
  await mkdir(stage);
  execFileSync('python3', ['-I', '-c', `import zipfile, sys
z = zipfile.ZipFile(sys.argv[1], 'w')
i = zipfile.ZipInfo('chrome-win64/setup.exe'); i.create_system = 3; i.external_attr = 0o100755 << 16
z.writestr(i, '#!/bin/sh\\nprintf %s "$1" > "$0.args"\\nexit 1\\n'); z.writestr('chrome-win64/chrome.exe', ''); z.close()`, zip]);
  await unpackWindowsChrome(zip, stage);
  assert.equal(await readFile(join(stage, 'chrome-win64', 'setup.exe.args'), 'utf8'), `--configure-browser-in-directory=${join(stage, 'chrome-win64')}`);
});

// A cached browser whose `ldd` reports a missing library. The stand-in for Node records the install instead of running it.
async function lackingLibrary(t, uid, install = 'exit 0') {
  const dir = await scratch(t), tools = join(dir, 'miniperf', 'tools', 'runtimes'), bin = join(dir, 'bin'), calls = join(dir, 'calls');
  const script = async (name, body) => { await writeFile(join(bin, name), `#!/bin/sh\n${body}\n`); await chmod(join(bin, name), 0o755); };
  await mkdir(bin);
  await script('ldd', "printf '\\tlibnss3.so => not found\\n'");
  await script('node', `printf '%s\\n' "$@" >> "${calls}"\n${install}`);
  for (const name of ['chrome', 'firefox']) {
    const pin = browserPin(name), program = join(tools, name, pin.version, pin.check);
    await mkdir(dirname(program), {recursive: true});
    await writeFile(program, '');
  }
  const {PATH} = process.env, {execPath, getuid} = process;
  t.after(() => Object.assign(process, {execPath, getuid}).env.PATH = PATH);
  process.env.PATH = bin + delimiter + PATH;
  process.execPath = join(bin, 'node');
  process.getuid = () => uid;
  return {
    ensure: name => ensureBrowser(name, {env: {XDG_CACHE_HOME: dir, MINIPERF_DISABLE_DOWNLOADS: '1'}, driver: false, sandbox: false}),
    calls: async () => existsSync(calls) ? (await readFile(calls, 'utf8')).trim().split('\n') : [],
  };
}
const linuxOnly = {skip: process.platform !== 'linux'};
const require = createRequire(import.meta.url);
const playwright = require('playwright-core/package.json').version;
const playwrightCli = join(dirname(require.resolve('playwright-core/package.json')), 'cli.js');

test('without root a missing browser library stops with the one command that installs it, and nothing is started', linuxOnly, async t => {
  const machine = await lackingLibrary(t, 1000);
  for (const [name, kind] of [['chrome', 'chromium'], ['firefox', 'firefox']])
    await assert.rejects(machine.ensure(name), error => {
      assert.match(error.message, /needs system libraries that are missing \(libnss3\.so\)/);
      assert.deepEqual(error.message.match(/npx .*/g), [`npx playwright-core@${playwright} install-deps ${kind}`]);
      return true;
    });
  assert.deepEqual(await machine.calls(), []);
});

test('as root a missing browser library is installed by one run of Playwright, and the browser is returned', linuxOnly, async t => {
  const machine = await lackingLibrary(t, 0);
  assert.ok((await machine.ensure('chrome')).binary.endsWith(join('chrome', browserPin('chrome').version, browserPin('chrome').check)));
  assert.deepEqual(await machine.calls(), [playwrightCli, 'install-deps', 'chromium']);
});

test('as root a failed library install says so and shows what the installer printed', linuxOnly, async t => {
  const machine = await lackingLibrary(t, 0, 'echo "E: Unable to locate package libnss3" >&2; exit 100');
  await assert.rejects(machine.ensure('chrome'), /Could not install the system libraries of chromium: [^]*E: Unable to locate package libnss3/);
});
