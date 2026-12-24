// tier: integration
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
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

// feature: workloadKeys/provider workloadKeys/remoteCapabilities workloadKeys/remoteUrl
test('appium provider allocates against the grid, yields remoteUrl/capabilities and releases once', async () => {
  const g = await grid();
  process.env.MP_TEST_APPIUM_URL = g.url;
  try {
    const session = await allocateSeleniumSession({ provider: 'appium', credentialsRef: 'env:MP_TEST_APPIUM_URL' }, 'safari', new AbortController().signal);
    assert.equal(session.remoteUrl, g.url);
    assert.equal(session.remoteCapabilities.browserName, 'Safari');
    assert.deepEqual(g.calls, ['POST /session']);
    await session.release();
    await session.release();
    assert.deepEqual(g.calls, ['POST /session', 'DELETE /session/grid-1']);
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
