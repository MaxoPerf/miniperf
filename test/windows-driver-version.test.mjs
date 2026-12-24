// tier: integration
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { windowsDriverVersion } from '../scripts/ci/windows-driver-version.mjs';

const driver = "C:\\tools [CI]\\driver's folder\\chromedriver.exe";
const version = '153.0.8010.52';

// Bug: a cold ChromeDriver --version timed out before the recorder qualification ran.
// Fix: read the binary's embedded version without starting it when available.
test('Windows ChromeDriver version uses metadata without launching the driver', () => {
  const calls = [];
  const result = windowsDriverVersion(driver, (file, args, options) => {
    calls.push(file);
    assert.equal(options.env.DRIVER_FILE, driver);
    assert.ok(!args.join(' ').includes(driver));
    return {status: 0, stdout: version + '\r\n'};
  });
  assert.equal(result, version);
  assert.deepEqual(calls, ['powershell.exe']);
});

test('Windows ChromeDriver version reaps a stalled metadata probe before fallback', () => {
  let pid;
  const result = windowsDriverVersion(driver, (file, args, options) => {
    assert.ok(options.timeout > 0 && options.timeout <= 30000);
    if (file === 'powershell.exe') {
      const probe = spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], {...options,timeout:200});
      assert.equal(probe.error?.code, 'ETIMEDOUT');
      pid = probe.pid;
      return probe;
    }
    assert.throws(() => process.kill(pid, 0), {code:'ESRCH'});
    assert.equal(file, driver);
    assert.deepEqual(args, ['--version']);
    return {status: 0, stdout: 'ChromeDriver ' + version + ' (revision)'};
  });
  assert.equal(result, version);
});

for (const [reason, result] of [
  ['ETIMEDOUT', {error:{code:'ETIMEDOUT'},status:null}],
  ['exit 1', {status:1,stdout:'ChromeDriver ' + version}],
  ['invalid version', {status:0,stdout:'unrelated 1.2.3.4'}],
]) {
  test('Windows ChromeDriver version fails explicitly when metadata is empty and CLI reports ' + reason, () => {
    assert.throws(() => windowsDriverVersion(driver, file =>
      file === driver ? result : {status:0,stdout:''}), new RegExp('ChromeDriver.*' + reason));
  });
}
