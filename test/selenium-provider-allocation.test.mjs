// tier: integration
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { allocateSeleniumSession } from '../dist/executors/functional/selenium-provider.js';

// Local fake Appium-style grid: records session create/delete. No vendor, no credentials.
async function grid() {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ value: { sessionId: 'grid-1' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { calls, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

test('no provider setting leaves settings untouched and allocates nothing', async () => {
  const result = await allocateSeleniumSession({ headless: true }, 'chrome', new AbortController().signal);
  assert.equal(result, undefined);
});

// feature: workloadKeys/provider
test('appium provider hands over the grid endpoint and capabilities without opening or deleting a session', async () => {
  const g = await grid();
  process.env.MP_TEST_APPIUM_URL = g.url;
  try {
    const session = await allocateSeleniumSession({ provider: 'appium', credentialsRef: 'env:MP_TEST_APPIUM_URL' }, 'safari', new AbortController().signal);
    assert.equal(session.remoteUrl, g.url);
    assert.equal(session.remoteCapabilities.browserName, 'Safari');
    assert.equal(session.remoteCapabilities['appium:automationName'], 'XCUITest');
    assert.deepEqual(g.calls, []);
    await session.release();
    await session.release();
    assert.deepEqual(g.calls, []);
  } finally { delete process.env.MP_TEST_APPIUM_URL; await g.close(); }
});

test('unknown provider and a provider alongside remoteUrl fail loudly', async () => {
  await assert.rejects(allocateSeleniumSession({ provider: 'nope' }, 'chrome', new AbortController().signal), /No session provider nope/);
  await assert.rejects(allocateSeleniumSession({ provider: 'appium', remoteUrl: 'http://x' }, 'chrome', new AbortController().signal), /remoteUrl/);
});

test('missing credential names only the variable', async () => {
  await assert.rejects(allocateSeleniumSession({ provider: 'saucelabs', credentialsRef: 'env:MP_NOPE_SAUCE' }, 'chrome', new AbortController().signal), /MP_NOPE_SAUCE/);
});

test('live Sauce Labs session', { skip: process.env.MINIPERF_LIVE_SAUCE ? false : 'DEFERRED: set MINIPERF_LIVE_SAUCE and SAUCE_CREDENTIALS=<user>:<key>' }, async () => {
  const session = await allocateSeleniumSession({ provider: 'saucelabs', credentialsRef: 'env:SAUCE_CREDENTIALS' }, 'chrome', new AbortController().signal);
  try { assert.match(session.remoteUrl, /^https:\/\/ondemand\./); } finally { await session.release(); }
});

// This case runs the packed CLI and needs a Python with selenium and pytest.
// feature: workloadKeys/provider
test('a Selenium run with the appium provider opens exactly one device session', {
  skip: !process.env.MINIPERF_TEST_SELENIUM_PYTEST && 'requires MINIPERF_TEST_SELENIUM_PYTEST (pytest of a Python with selenium)', timeout: 120000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-appium-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = [];
  const server = createServer((req, res) => {
    log.push(`${req.method} ${req.url}`);
    res.setHeader('content-type', 'application/json');
    req.resume();
    req.on('end', () => res.end(JSON.stringify({ value: req.method === 'POST' && req.url === '/session'
      ? { sessionId: 'dev-1', capabilities: { browserName: 'chrome' } } : null })));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const config = join(dir, 'run.yml');
  await writeFile(config, stringify({
    execution: [{ executor: 'selenium', scenario: 'm', iterations: 1 }],
    modules: { selenium: { command: process.env.MINIPERF_TEST_SELENIUM_PYTEST, provider: 'appium', credentialsRef: 'env:MP_TEST_APPIUM_URL', captureErrorBodies: false } },
    settings: { 'artifacts-dir': join(dir, 'out'), captureErrorBodies: false },
    scenarios: { m: { browser: 'chrome', requests: [url + '/page'] } },
  }));
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  await promisify(execFile)(process.execPath, [cli, '-n', config], { cwd: dir, env: { ...process.env, HOME: dir, MP_TEST_APPIUM_URL: url }, timeout: 100000 });
  assert.equal(log.filter(line => line === 'POST /session').length, 1, log.join('\n'));
  assert.equal(log.filter(line => line.startsWith('DELETE ')).length, 1, log.join('\n'));
});
