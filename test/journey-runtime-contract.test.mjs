// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {evaluateRuntime} from '../dist/journey/runtime.js';
import {runtimeNode, stepTools} from '../dist/journey/runtime-step.js';
import {decisionClock} from '../dist/journey/decision-budget.js';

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

test('a disabled button is not clicked and a non-editable target is not typed into', native, async t => {
  const page = await open(t, '<button disabled>Purchase</button><p>Total</p>');
  const choose = name => async (_, e) => ({schemaVersion: 2, observationId: e.observationId, kind: 'action', op: 'click',
    targetRef: e.elements.find(r => r.name === name).ref});
  const signal = new AbortController().signal;
  const changed = {message: 'RUNTIME_AI_TARGET_CHANGED'};
  await assert.rejects(evaluateRuntime({action: 'act', instruction: 'buy'}, page, choose('Purchase'), signal), changed);
  await assert.rejects(evaluateRuntime({action: 'type', instruction: 'enter', input: 'x'}, page, choose('Total'), signal), changed);
  assert.equal(await page.locator('p').innerText(), 'Total');
});

test('a decision that carries code, a selector or a value is refused and nothing is clicked', native, async t => {
  const page = await open(t);
  await page.evaluate(() => { window.count = 0; document.querySelector('button').onclick = () => window.count++; });
  for (const extra of [{script: 'window.count=9'}, {selector: 'button'}, {value: 'x'}]) {
    await assert.rejects(evaluateRuntime({action: 'act', instruction: 'buy'}, page, async (_, e) => ({schemaVersion: 2,
      observationId: e.observationId, kind: 'action', op: 'click', targetRef: e.elements[0].ref, ...extra}),
    new AbortController().signal), {message: 'RUNTIME_AI_PROVIDER_UNAVAILABLE'});
  }
  assert.equal(await page.evaluate(() => window.count), 0);
});

test('a decision that outlives its deadline is RUNTIME_AI_TIMEOUT and aborts the provider', native, async t => {
  const page = await open(t);
  const clock = decisionClock();
  const receipts = [];
  let provider;
  // The real limit is 20 s. Start the same clock with a shorter one.
  await assert.rejects(evaluateRuntime({action: 'act', instruction: 'buy'}, page,
    (_, e, signal) => { provider = signal; return new Promise(() => {}); }, new AbortController().signal,
    {clock: {...clock, start: () => clock.start(3000)}, onReceipt: r => receipts.push(r)}),
  {message: 'RUNTIME_AI_TIMEOUT'});
  assert.equal(provider.aborted, true);
  assert.deepEqual(receipts.map(r => [r.outcome, r.reasonCode, r.decisions]), [['operational_failure', 'RUNTIME_AI_TIMEOUT', 1]]);
});

test('a required lookup leaves the model only the optional tools', async () => {
  const called = [];
  const tools = stepTools([{call: 'shop.order'}, 'shop.hint'],
    {names: ['shop.order', 'shop.hint'], async call(name) { called.push(name); return name; }});
  assert.deepEqual(tools.model.names, ['shop.hint']);
  await assert.rejects(tools.model.call('shop.order', {}), /AI tool access denied/);
  await assert.rejects(tools.model.call('shop.delete', {}), /AI tool access denied/);
  assert.deepEqual(called, []);
});

test('generated operation is bound to the reviewed identity and checked before inference', async () => {
  const node = op => runtimeNode('s', 'steps[0]', 'act', 'journey', op).stepId;
  assert.notEqual(node('click'), node('press'));
  assert.notEqual(node('click'), node(undefined));
  assert.notEqual(runtimeNode('s','steps[0]','act','journey','press',{key:'Enter'}).stepId,
    runtimeNode('s','steps[0]','act','journey','press',{key:'Tab'}).stepId);
  let calls = 0;
  await assert.rejects(evaluateRuntime({action:'act', instruction:'click', runtimeOperation:'type'}, {}, async () => { calls++; }, new AbortController().signal), /INVALID_STEP/);
  assert.equal(calls, 0);
});

test('generated click cannot dispatch a provider-selected scroll', native, async t => {
  const page = await open(t);
  await assert.rejects(evaluateRuntime({action:'act', instruction:'click', runtimeOperation:'click'}, page,
    async (_, e) => ({schemaVersion:2, observationId:e.observationId, kind:'action', op:'scroll', direction:'down', distancePx:1}),
    new AbortController().signal), /NOT_AUTHORIZED/);
  assert.equal(await page.evaluate(() => scrollY), 0);
});

test('generated navigation, keypress and wait use only local arguments', native, async t => {
  const page = await open(t, '<input aria-label="Search"><button>Next</button>');
  const signal = new AbortController().signal;
  const seen=[];
  const decide = name => async (_, evidence) => {
    seen.push(JSON.stringify(evidence));
    return {schemaVersion:2, observationId:evidence.observationId, kind:'action', op:'click',
      targetRef:evidence.elements.find(e => e.name===name).ref};
  };
  await page.evaluate(() => {window.keys=[];document.querySelector('input').addEventListener('keydown', e => window.keys.push(e.key));});
  await evaluateRuntime({action:'act',instruction:'Use search',runtimeOperation:'press',runtimeArguments:{key:'Enter'}},page,decide('Search'),signal);
  assert.deepEqual(await page.evaluate(() => window.keys),['Enter']);
  await evaluateRuntime({action:'act',instruction:'Wait for next',runtimeOperation:'wait',runtimeArguments:{timeout:'2s'}},page,decide('Next'),signal);
  await assert.rejects(evaluateRuntime({action:'act',instruction:'Navigate',runtimeOperation:'go',runtimeArguments:{url:'https://other.example/'}},page,decide('Next'),signal),/NOT_AUTHORIZED/);
  await evaluateRuntime({action:'act',instruction:'Navigate',runtimeOperation:'go',runtimeArguments:{url:url+'next'}},page,decide('Next'),signal);
  assert.equal(page.url(),url+'next');
  assert.ok(seen.every(e => !e.includes('2s') && !e.includes('Enter') && !e.includes(url+'next')));
});

test('invalid local runtime arguments fail before provider calls', async () => {
  let calls=0;
  const decide=async()=>{calls++;};
  for(const [operation,args] of [['go',{url:'https://user:pass@example.com/'}],['go',{url:'javascript:alert(1)'}],['press',{key:'Enter;alert(1)'}],['wait',{timeout:'21s'}],['wait',{timeout:'2s',other:'x'}]])
    await assert.rejects(evaluateRuntime({action:'act',instruction:'do it',runtimeOperation:operation,runtimeArguments:args},{},decide,new AbortController().signal),/INVALID_STEP/);
  assert.equal(calls,0);
});
