// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvidenceStore, readEvidence, bodyAvailability } from '../dist/evidence.js';
import { emitFailedExchange } from '../dist/executors/load/failed-exchange.js';

function temp(t) { const dir = mkdtempSync(join(tmpdir(), 'evidence-gaps-')); t.after(() => rmSync(dir, {recursive:true, force:true})); return join(dir, 'evidence.json'); }
const exchange = (n, over = {}) => ({timestamp:1000 + n, duration:5, label:'checkout', code:'500', message:'boom', method:'POST',
  url:'https://user:pass@example.test/pay?token=abc', requestHeaders:{Authorization:'Bearer secret', 'Content-Type':'application/json'},
  responseHeaders:{'Set-Cookie':'session=s3cr3t'}, requestBody:'{"password":"hunter2"}', responseBody:'failure ' + n, source:'test', status:500, ...over});
const sink = store => ({emit: async event => { await Promise.resolve(); store.record(event.evidence); }});

test('concurrent workers of mixed executors keep per-scenario first/last/recent and correlation, with no secret persisted', async t => {
  const path = temp(t), store = createEvidenceStore({path, runnerId:'r', enabled:true}), ctx = sink(store);
  const scopes = [['scn-1', 'cart', 'k6'], ['scn-2', 'pay', 'jmeter'], ['scn-3', 'ship', 'locust']];
  await Promise.all(scopes.map(async ([scenarioId, scenarioRef, executor], w) => {
    for (let n = 0; n < 10; n++) { await emitFailedExchange(ctx, {scenarioId, scenarioRef, executor}, exchange(w * 100 + n, {responseBody:`${scenarioRef} ${n}`})); await new Promise(r => setImmediate(r)); }
  }));
  store.flush();
  const items = readEvidence(path);
  for (const [scenarioId, scenarioRef, executor] of scopes) {
    const mine = items.filter(i => i.scenario_id === scenarioId);
    assert.ok(mine.every(i => i.scenario_ref === scenarioRef && i.executor === executor), 'correlation kept');
    const bodies = role => mine.filter(i => i.role === role).map(i => i.response.body_text);
    assert.deepEqual(bodies('first'), [`${scenarioRef} 0`]);
    assert.deepEqual(bodies('last'), [`${scenarioRef} 9`]);
    assert.deepEqual(bodies('last_n'), [5, 6, 7, 8, 9].map(n => `${scenarioRef} ${n}`));
  }
  assert.doesNotMatch(readFileSync(path, 'utf8'), /user:pass|token=abc|Bearer secret|s3cr3t|hunter2/);
});

test('HTTP 200 assertion failure keeps status 200 with its captured body; an unread stream is unavailable, not empty', async t => {
  const store = createEvidenceStore({path:temp(t), runnerId:'r', enabled:true}), ctx = sink(store);
  await emitFailedExchange(ctx, {scenarioId:'scn-a', executor:'jmeter'}, exchange(0, {label:'assert', code:'200', message:'Assertion failed: expected "ok"', status:200, responseBody:'{"state":"bad"}'}));
  await emitFailedExchange(ctx, {scenarioId:'scn-a', executor:'k6'}, exchange(1, {label:'stream', code:'200', message:'stream not read', status:200, responseBody:null}));
  const byLabel = label => store.items().find(i => i.sample_label === label);
  const assertion = byLabel('assert'), stream = byLabel('stream');
  assert.equal(assertion.response.status, 200);
  assert.equal(bodyAvailability(assertion.response), 'captured');
  assert.equal(assertion.response.body_text, '{"state":"bad"}');
  assert.equal(stream.response.status, 200);
  assert.equal(bodyAvailability(stream.response), 'unavailable');
  assert.equal(stream.response.body_text, null);
});

test('truncated bodies report truncation with the original size, and a disabled store persists nothing', async t => {
  const path = temp(t), store = createEvidenceStore({path, runnerId:'r', enabled:true}), ctx = sink(store);
  const big = 'y'.repeat(200000);
  await emitFailedExchange(ctx, {scenarioId:'scn-t', executor:'k6'}, exchange(0, {responseBody:big}));
  const [item] = store.items();
  assert.equal(item.response.body_truncated, true);
  assert.equal(item.response.body_bytes, 200000);
  assert.ok(item.response.body_text.length < big.length);
  const off = createEvidenceStore({path:temp(t), runnerId:'r', enabled:false});
  await emitFailedExchange(sink(off), {scenarioId:'scn-t', executor:'k6'}, exchange(0));
  assert.deepEqual(off.items(), []);
});
