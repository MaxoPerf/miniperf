// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {evaluateRuntime} from '../dist/journey/runtime.js';

const executablePath = process.env.MINIPERF_TEST_CHROME;
const native = {skip: !executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable', timeout: 30000};

test('a stale observation produces one operational failure without accepting the decision', native, async t => {
  const browser = await chromium.launch({executablePath});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const url = 'https://shop.example/';
  await page.route(url + '**', route => route.fulfill({contentType:'text/html', body:
    '<a href="/private-link">Continue</a><form action="/private-submit"><button>Submit</button></form>'}));

  for (const [label, change, decision] of [
    ['visual pass', () => document.body.style.paddingLeft = (parseInt(document.body.style.paddingLeft || '0') + 9) + 'px', {kind:'assertion', outcome:'pass'}],
    ['identical replacement fail', () => document.querySelector('a').replaceWith(document.querySelector('a').cloneNode(true)), {kind:'assertion', outcome:'fail'}],
    ['destination change', () => document.querySelector('a').href = '/changed', {kind:'action', op:'click', targetRef:'e-1'}],
    ['form change', () => document.querySelector('form').action = '/changed', {kind:'action', op:'click', targetRef:'e-2'}],
  ]) {
    await t.test(label, async () => {
      await page.goto(url);
      const receipts = [];
      const options = {invocationId:decision.outcome ?? decision.targetRef, onReceipt:r => receipts.push(r)};
      const step = {action:decision.kind === 'assertion' ? 'assert' : 'act', instruction:'Check the checkout'};
      let calls = 0;
      const decide = async (_, evidence) => {
        calls++;
        assert.doesNotMatch(JSON.stringify(evidence), /private-link|private-submit/);
        await page.evaluate(change);
        return {schemaVersion:2, observationId:evidence.observationId, ...decision};
      };
      const run = () => evaluateRuntime(step, page, decide, new AbortController().signal, options);
      await assert.rejects(run(), {message:'RUNTIME_AI_TARGET_CHANGED'});
      await assert.rejects(run(), {message:'RUNTIME_AI_TARGET_CHANGED'});
      assert.equal(page.url(), url);
      // A check sent nothing, so it looks again until its replies are used up. An action stops at once.
      const decisions = decision.kind === 'assertion' ? 3 : 1;
      assert.equal(calls, decisions);
      assert.deepEqual(receipts.map(r => [r.outcome, r.reasonCode, r.decisions]),
        [['operational_failure', 'RUNTIME_AI_TARGET_CHANGED', decisions]]);
    });
  }
});
