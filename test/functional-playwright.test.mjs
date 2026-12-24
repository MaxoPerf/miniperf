// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { functionalExecutors } from '../dist/executors/functional.js';
// feature: executors/playwright
test('native Playwright projects emit cases and preserve assertion failure', { skip: !process.env.MINIPERF_TEST_PLAYWRIGHT && 'Set MINIPERF_TEST_PLAYWRIGHT and NODE_PATH to run the native Playwright suite' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'functional-pw-'));
  try {
    await writeFile(join(dir, 'sample.spec.cjs'), `const {test, expect} = require('@playwright/test');\ntest('passing', async()=>expect(1).toBe(1));\ntest('failing', async()=>expect(1).toBe(2));\ntest.skip('skipped', async()=>{});\n`);
    const events = []; const context = { signal: new AbortController().signal, emit: async e => events.push(e), reportFailure: () => {} };
    const instance = await functionalExecutors.playwright.create({ scenario: { script: 'sample.spec.cjs' }, scenarioName: 'browser', projectDir: dir, moduleSettings: { command: process.env.MINIPERF_TEST_PLAYWRIGHT ?? 'playwright' } }, context);
    let error;
    try { await instance.prepare(context); await instance.startup(context); while (!await instance.check(context)) await new Promise(r => setTimeout(r, 20)); } catch (e) { error = e; } finally { await instance.shutdown(context); await instance.postProcess(context); }
    assert.ok(error); assert.deepEqual(events.filter(e => e.kind === 'functional-case').map(e => e.status).sort(), ['failed', 'passed', 'skipped']);
    assert.equal(events.filter(e => e.kind === 'observation').length, 2);
    assert.equal(events.filter(e => e.kind === 'failed-exchange').length, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('native browser failing HTTP response emits actual exchange evidence', { skip: !process.env.MINIPERF_TEST_PLAYWRIGHT && 'Set MINIPERF_TEST_PLAYWRIGHT and NODE_PATH to run the native Playwright suite' }, async () => {
  const { createServer } = await import('node:http');
  let requests = 0; const server = createServer((req, res) => { requests++; if (req.url === '/assertion') { res.writeHead(200, {'content-type': 'text/plain'}); res.end('pending'); } else { res.writeHead(503, {'content-type': 'application/json'}); res.end(requests === 1 ? '{\"password\":\"test-secret\",\"value\":1}' : '{\"password\":\"test-secret\",\"value\":2}'); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const dir = await mkdtemp(join(tmpdir(), 'functional-pw-http-'));
  try {
    const origin = `http://127.0.0.1:${server.address().port}/failure`;
    await writeFile(join(dir, 'http.spec.cjs'), `const {test, expect} = require('@playwright/test');\ntest('http failure', async ({page}) => { const r = await page.goto(${JSON.stringify(origin)}); await page.goto(${JSON.stringify(origin)}); expect(r.status()).toBe(200); });\ntest('assertion only', async ({page}) => { const r = await page.goto(${JSON.stringify(origin.replace('/failure','/assertion'))}); expect(await r.text()).toBe('ready'); });\n`);
    const events = []; const context = { signal: new AbortController().signal, emit: async e => events.push(e), reportFailure: () => {} };
    const instance = await functionalExecutors.playwright.create({ scenario: { script: 'http.spec.cjs' }, scenarioName: 'browser', projectDir: dir, moduleSettings: { command: process.env.MINIPERF_TEST_PLAYWRIGHT } }, context);
    try { await instance.prepare(context); await instance.startup(context); while (!await instance.check(context)) await new Promise(r => setTimeout(r, 20)); } catch {} finally { await instance.shutdown(context); await instance.postProcess(context); }
    const evidence = events.filter(e => e.kind === 'failed-exchange');
    assert.equal(evidence.length, 2);
    assert.equal(evidence[0].evidence.response.status, 503);
    assert.equal(Buffer.from(evidence[0].evidence.response.body).toString(), '{\"password\":\"test-secret\",\"value\":1}');
    assert.equal(requests, 3);
    assert.equal(events.filter(e => e.kind === 'observation').length, 2);
    const {createEvidenceStore, readEvidence} = await import('../dist/evidence.js');
    const store = createEvidenceStore({path:join(dir,'evidence.json'),runnerId:'local',enabled:true});
    for (const item of evidence) store.record(item.evidence); store.flush();
    const stored = readEvidence(join(dir,'evidence.json'));
    assert.ok(!JSON.stringify(stored).includes('test-secret'));
    const { stableLabelCatalogId, errorSignature } = await import('../dist/error-identity.js');
    const matching = stored.filter(item => item.label_id === stableLabelCatalogId('http failure') && item.error_key === errorSignature('503', 'Service Unavailable'));
    assert.equal(matching.length, 4);
    assert.match(matching.find(item => item.role === 'first').response.body_text, /\"value\":1/);
    assert.match(matching.find(item => item.role === 'last').response.body_text, /\"value\":2/);
    assert.equal(matching[0].response.status, 503);
    assert.equal(evidence[0].evidence.request.url, origin);
  } finally { await rm(dir, {recursive:true, force:true}); await new Promise(resolve => server.close(resolve)); }
});

test('capture opt-out keeps native failure counts without evidence', { skip: !process.env.MINIPERF_TEST_PLAYWRIGHT && 'Set MINIPERF_TEST_PLAYWRIGHT and NODE_PATH to run the native Playwright suite' }, async () => {
  const {createServer} = await import('node:http'); let requests = 0;
  const server = createServer((req, res) => { requests++; res.writeHead(503); res.end('body'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const dir = await mkdtemp(join(tmpdir(), 'functional-pw-off-'));
  try {
    await writeFile(join(dir, 'http.spec.cjs'), `const {test, expect} = require('@playwright/test'); test('http', async ({page}) => {const r = await page.goto('http://127.0.0.1:${server.address().port}/'); expect(r.status()).toBe(200)});`);
    const events = []; const context = { signal: new AbortController().signal, emit: async e => events.push(e), reportFailure: () => {} };
    const instance = await functionalExecutors.playwright.create({ scenario: {script:'http.spec.cjs'}, projectDir:dir, captureErrorBodies:false, moduleSettings: { command:process.env.MINIPERF_TEST_PLAYWRIGHT } }, context);
    try { await instance.prepare(context); await instance.startup(context); while (!await instance.check(context)) await new Promise(r=>setTimeout(r,20)); } catch {} finally { await instance.shutdown(context); await instance.postProcess(context); }
    assert.equal(requests, 1); assert.equal(events.filter(e=>e.kind === 'observation').length,1); assert.equal(events.filter(e=>e.kind === 'failed-exchange').length,0);
  } finally { await rm(dir,{recursive:true,force:true}); await new Promise(resolve => server.close(resolve)); }
});

test('Playwright records a refused connection without a status and invents nothing for cancelled or browserless failures', { skip: !process.env.MINIPERF_TEST_PLAYWRIGHT && 'Set MINIPERF_TEST_PLAYWRIGHT and NODE_PATH to run the native Playwright suite' }, async () => {
  const {createServer} = await import('node:http');
  const hits = []; const server = createServer((req, res) => { hits.push(req.url); if (req.url === '/slow') return; res.writeHead(req.url === '/missing' ? 404 : 200); res.end('page'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const closed = createServer(); await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
  const refused = `http://127.0.0.1:${closed.address().port}/refused`; await new Promise(resolve => closed.close(resolve));
  const dir = await mkdtemp(join(tmpdir(), 'functional-pw-cancel-'));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    await writeFile(join(dir, 'http.spec.cjs'), `const {test, expect} = require('@playwright/test');
test('cancelled', async ({page}) => { await page.goto('${origin}/ok'); const first = page.goto('${origin}/slow').catch(error => error.message); await page.waitForRequest('**/slow'); await page.goto('${origin}/ok'); expect(await first).toBeTruthy(); expect(1).toBe(2); });
test('refused', async ({page}) => { await page.goto('${refused}'); });
test('missing', async ({page}) => { expect((await page.goto('${origin}/missing')).status()).toBe(200); });
test('browserless', async () => { expect(1).toBe(2); });
`);
    const events = []; const context = { signal: new AbortController().signal, emit: async e => events.push(e), reportFailure: () => {} };
    const instance = await functionalExecutors.playwright.create({ scenario: { script: 'http.spec.cjs' }, scenarioName: 'browser', projectDir: dir, moduleSettings: { command: process.env.MINIPERF_TEST_PLAYWRIGHT } }, context);
    try { await instance.prepare(context); await instance.startup(context); while (!await instance.check(context)) await new Promise(r => setTimeout(r, 20)); } catch {} finally { await instance.shutdown(context); await instance.postProcess(context); }
    assert.ok(hits.includes('/slow'), 'the cancelled navigation reached the target');
    // A refused connection is reported by the case but stays outside the classified sample counts.
    assert.equal(events.filter(e => e.kind === 'functional-case').length, 4);
    const seen = events.filter(e => e.kind === 'failed-exchange').map(({evidence}) => [evidence.sample_label, new URL(evidence.request.url).pathname, evidence.response.status, evidence.response_code, evidence.response_message]);
    assert.deepEqual(seen.sort(), [['missing', '/missing', 404, '404', 'Not Found'], ['refused', '/refused', null, '', 'net::ERR_CONNECTION_REFUSED']]);
  } finally { await rm(dir, {recursive:true, force:true}); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
