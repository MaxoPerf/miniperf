import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {evaluateRuntime} from '../dist/journey/runtime.js';
import {runtimeNode} from '../dist/journey/runtime-step.js';

const executablePath = process.env.MINIPERF_TEST_CHROME;
const native = {skip: !executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable', timeout: 30000};
const url = 'https://shop.example/';

async function open(t, body = '<button>Purchase</button><p>secret-card-1234</p>') {
  const browser = await chromium.launch({executablePath});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route(url + '**', route => route.fulfill({contentType: 'text/html', body}));
  await page.goto(url);
  return page;
}

test('source id comes from the reviewed node, and the original instruction reaches the decider verbatim', native, async t => {
  const page = await open(t);
  const instruction = 'Click  "Purchase" -- exactly as written\n(second line)';
  const seen = [];
  const decide = async (text, e) => {
    seen.push(text);
    return {schemaVersion: 2, observationId: e.observationId, kind: 'action', op: 'click',
      targetRef: e.elements.find(r => r.name === 'Purchase').ref};
  };
  const receipts = [];
  await evaluateRuntime({action: 'act', instruction}, page, decide, new AbortController().signal,
    {invocationId: 'inv-1', onReceipt: r => receipts.push(r)});
  assert.deepEqual(seen, [instruction]);
  assert.equal(receipts[0].invocationId, 'inv-1');
  // The node id is derived from scenario, path and mode only: no managed sidecar and no prompt text.
  const a = runtimeNode('scenario', 'steps.0', 'act');
  assert.deepEqual(a, runtimeNode('scenario', 'steps.0', 'act'));
  assert.notEqual(a.stepId, runtimeNode('scenario', 'steps.1', 'act').stepId);
  assert.notEqual(a.stepId, runtimeNode('scenario', 'steps.0', 'read').stepId);
  assert.doesNotMatch(JSON.stringify(a), /Purchase/);
});

test('a reference from an earlier observation is rejected after re-observation', native, async t => {
  const page = await open(t);
  const receipts = [];
  let calls = 0, firstId, firstRef;
  const decide = async (_, e) => {
    calls++;
    if (calls === 1) {
      firstId = e.observationId; firstRef = e.elements.find(r => r.name === 'Purchase').ref;
      return {schemaVersion: 2, observationId: e.observationId, kind: 'wait', ms: 1};
    }
    assert.notEqual(e.observationId, firstId);
    // Re-use the old observation id and ref: must not be honoured.
    return {schemaVersion: 2, observationId: firstId, kind: 'action', op: 'click', targetRef: firstRef};
  };
  await page.evaluate(() => { window.count = 0; document.querySelector('button').onclick = () => window.count++; });
  await assert.rejects(evaluateRuntime({action: 'act', instruction: 'buy'}, page, decide,
    new AbortController().signal, {onReceipt: r => receipts.push(r)}), {message: 'RUNTIME_AI_TARGET_CHANGED'});
  assert.equal(calls, 2);
  assert.equal(await page.evaluate(() => window.count), 0);
  assert.deepEqual(receipts.map(r => [r.outcome, r.reasonCode]), [['operational_failure', 'RUNTIME_AI_TARGET_CHANGED']]);
});

test('unusable evidence is an operational failure with a redacted receipt and no provider call', native, async t => {
  const page = await open(t);
  // Oversized capture: evidence cannot be used.
  page.screenshot = async () => Buffer.alloc(3 * 1024 * 1024);
  const receipts = [];
  let calls = 0;
  await assert.rejects(evaluateRuntime({action: 'assert', instruction: 'looks right'}, page,
    async () => { calls++; return {}; }, new AbortController().signal,
    {invocationId: 'inv-evidence', onReceipt: r => receipts.push(r)}), {message: 'RUNTIME_AI_EVIDENCE_UNAVAILABLE'});
  assert.equal(calls, 0);
  assert.equal(receipts.length, 1);
  assert.deepEqual([receipts[0].outcome, receipts[0].reasonCode, receipts[0].decisions],
    ['operational_failure', 'RUNTIME_AI_EVIDENCE_UNAVAILABLE', 0]);
});

test('receipts stay actionable and redacted when no recording sink or recorder is configured', native, async t => {
  const page = await open(t);
  const receipts = [];
  const decide = async (_, e) => ({schemaVersion: 2, observationId: e.observationId, kind: 'assertion', outcome: 'fail'});
  // Only onReceipt is supplied: there is no recorder, trace or artifact option.
  await assert.rejects(evaluateRuntime({action: 'assert', instruction: 'card 1234 shown'}, page, decide,
    new AbortController().signal, {invocationId: 'inv-off', onReceipt: r => receipts.push(r)}),
  {message: 'RUNTIME_AI_ASSERTION_FALSE'});
  const [r] = receipts;
  assert.deepEqual([r.outcome, r.reasonCode, r.decisions], ['assertion_failed', 'RUNTIME_AI_ASSERTION_FALSE', 1]);
  for (const k of ['aiMs', 'actionMs', 'driverMs', 'appMs']) assert.equal(typeof r[k], 'number', k);
  assert.doesNotMatch(JSON.stringify(r), /secret-card|pngBase64|card 1234|Purchase/);
});
