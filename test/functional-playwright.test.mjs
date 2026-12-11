import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { functionalExecutors } from '../dist/executors/functional.js';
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
