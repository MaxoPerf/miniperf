import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { windowsDriverVersion } from './windows-driver-version.mjs';

assert.equal(process.platform, 'win32');
const python = resolve(process.argv[2]);
const dist = resolve('node_modules/@maxoperf/miniperf/dist');
const { seleniumJob } = await import(pathToFileURL(join(dist,'executors/functional/selenium-job.js')));
const chrome = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
  .filter(Boolean).map(root=>join(root,'Google/Chrome/Application/chrome.exe')).find(existsSync);
const driver = process.env.CHROMEWEBDRIVER
  ? join(process.env.CHROMEWEBDRIVER,'chromedriver.exe')
  : execFileSync('where.exe',['chromedriver.exe'],{encoding:'utf8',timeout:10000}).split(/\r?\n/)[0];
assert.ok(chrome && driver && existsSync(driver), 'Hosted Windows Chrome and ChromeDriver required');

// The child detaches from its console. Closing the job must still remove it.
execFileSync(python,['-c',`import subprocess, sys
worker = ${JSON.stringify(seleniumJob + `
import subprocess, sys
own_browser_tree()
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"],
    creationflags=subprocess.DETACHED_PROCESS, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print(child.pid, flush=True)
sys.stdin.readline()
`)}
p = subprocess.Popen([sys.executable, '-c', worker], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
try:
    import ctypes as c
    from ctypes import wintypes as w
    kernel = c.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = w.HANDLE
    kernel.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
    kernel.CloseHandle.argtypes = [w.HANDLE]
    handle = kernel.OpenProcess(0x100000, False, int(p.stdout.readline()))
    assert handle and kernel.WaitForSingleObject(handle, 0) == 258
    p.kill()
    p.wait(timeout=5)
    assert kernel.WaitForSingleObject(handle, 5000) == 0
    kernel.CloseHandle(handle)
finally:
    p.kill()
    p.wait(timeout=5)
`],{stdio:'inherit',timeout:30000});
console.log('Windows worker termination closed the browser job and stopped the detached child.');
// Record only version numbers. A hosted runner update can change either binary.
const chromeVersions = readdirSync(dirname(chrome)).filter(name=>/^\d+\.\d+\.\d+\.\d+$/.test(name));
const driverVersion = windowsDriverVersion(driver);
console.log(JSON.stringify({chromeVersions,driverVersion,node:process.version}));
const root = fileURLToPath(new URL('../../',import.meta.url));
execFileSync(process.execPath,['--test','--test-name-pattern=^generated Selenium',
  '--test-reporter='+pathToFileURL(join(root,'scripts/ci/require-all-tests.mjs')).href,join(root,'test/service-proxy-recorder.test.mjs')],{
  env:{...process.env,MINIPERF_RECORDER_TEST_CLI:join(dist,'cli.js'),MINIPERF_TEST_SELENIUM_PYTEST:join(dirname(python),'pytest.exe'),
    MINIPERF_TEST_CHROME:chrome,MINIPERF_TEST_CHROMEDRIVER:driver},
  stdio:'inherit',timeout:90000,
});
