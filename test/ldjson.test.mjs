// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LdjsonWriter } from '../dist/ldjson.js';

// This reader intentionally knows only the published line contract, not writer internals.
async function readRows(path) {
  const data = await readFile(path, 'utf8');
  assert.ok(data === '' || data.endsWith('\n'));
  return data.split('\n').filter(Boolean).map(line => JSON.parse(line));
}
async function setup(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'miniperf-ldjson-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const writer = await LdjsonWriter.create({directory, ...options});
  return {writer, directory};
}
const sample = (elapsedMs, outcome = 'passed', rest = {}) => ({timestampMs:1000999, scenarioId:'scn-abc1234567', scenarioRef:'cart', executor:'fixture', label:'checkout', sampleKind:'transaction', outcome, elapsedMs, ...rest});

test('writes independent 1s all and segmented rows, retaining tiers and error stream', async t => {
  const {writer} = await setup(t);
  for (let i=0; i<18; i++) await writer.add(sample(10));
  await writer.add(sample(500, 'failed_assertion'), {responseCode:'200', responseMessage:'assertion failed'});
  await writer.add(sample(1000, 'failed_error_code'), {responseCode:'503', responseMessage:'Authorization: Bearer secret'});
  await writer.add(sample(7, 'passed', {sampleKind:'step', stepLabel:'login'}));
  await writer.flushBefore(1001000);
  await writer.finalize(); await writer.finalize();
  const rows = await readRows(writer.kpiPath), errors = await readRows(writer.errorPath);
  const find = (label, outcome, tier='transaction') => rows.find(r => r.label === label && r.outcome === outcome && r.sample_kind === tier);
  const all = find('checkout', 'all');
  assert.deepEqual({count:all.count, sum:all.sum_rt_ms, sumsq:all.sumsq_rt_ms, min:all.min_rt_ms, max:all.max_rt_ms, histogram:all.rt_hist, avg:all.avg_rt, elapsed:all.elapsed, succ:all.succ, fail:all.fail}, {count:20, sum:1680, sumsq:1251800, min:10, max:1000, histogram:{10:18,500:1,1000:1}, avg:0.084, elapsed:84, succ:18, fail:2});
  assert.deepEqual([find('checkout','passed').count, find('checkout','failed_assertion').count, find('checkout','failed_error_code').count], [18,1,1]);
  assert.equal(find('COMBINED', 'all').count, 20);
  assert.equal(find('checkout', 'all', 'step').count, 1);
  assert.equal(find('checkout', 'all', 'step').step_label, 'login');
  assert.ok(rows.every(r => r.schema_version === 1 && r.timestamp === 1000 && r.source_kind === 'kpi' && r.scenario_ref === 'cart'));
  assert.equal(errors.length, 4);
  assert.equal(errors.filter(r => r.errorType === 'assertion').length, 2);
  assert.ok(errors.every(r => r.aggregation === '1s' && r.source_kind === 'error'));
  assert.equal(JSON.stringify(errors).includes('Bearer secret'), false);
});

test('sparse asynchronous flush writes final bucket once and preserves earlier seconds', async t => {
  const {writer} = await setup(t);
  await writer.add(sample(13, 'passed', {timestampMs:1000}));
  await writer.flushBefore(2000);
  await new Promise(resolve => setTimeout(resolve, 10));
  await writer.add(sample(22, 'passed', {timestampMs:9000}));
  await Promise.all([writer.finalize(), writer.finalize()]);
  const rows = await readRows(writer.kpiPath);
  assert.deepEqual(rows.filter(r => r.label === 'checkout' && r.outcome === 'all').map(r => [r.timestamp,r.count,r.sum_rt_ms]), [[1,1,13],[9,1,22]]);
  await assert.rejects(writer.add(sample(1)), /closed/);
});

test('rejects late and unsegmented fresh samples instead of inventing data', async t => {
  const a = await setup(t); await a.writer.add(sample(10)); await a.writer.flushBefore(1001000);
  await assert.rejects(a.writer.add(sample(10)), /watermark/);
  await assert.rejects(a.writer.finalize(), /watermark/);
  const b = await setup(t);
  await assert.rejects(b.writer.add({...sample(10), elapsedMs:undefined}), /elapsedMs/);
  await assert.rejects(b.writer.finalize(), /elapsedMs/);
});

test('concurrent writers reserve distinct append-only files', async t => {
  const {writer:a, directory} = await setup(t);
  const b = await LdjsonWriter.create({directory});
  assert.notEqual(a.kpiPath,b.kpiPath); assert.notEqual(a.errorPath,b.errorPath);
  await Promise.all([a.add(sample(1)), b.add(sample(2))]);
  await Promise.all([a.finalize(), b.finalize()]);
  assert.equal((await readRows(a.kpiPath)).find(r=>r.label==='checkout' && r.outcome==='all').sum_rt_ms, 1);
  assert.equal((await readRows(b.kpiPath)).find(r=>r.label==='checkout' && r.outcome==='all').sum_rt_ms, 2);
});


test('regression: sparse worst sample survives second boundaries in the independent reader', async t => {
  const {writer} = await setup(t);
  for (let i=0; i<19; i++) await writer.add(sample(10, 'passed', {timestampMs:1000}));
  await writer.flushBefore(2000);
  await writer.add(sample(1000, 'failed_error_code', {timestampMs:9000, error:{code:'503', message:'unavailable'}}));
  await writer.finalize();
  const rows = (await readRows(writer.kpiPath)).filter(row => row.label === 'checkout' && row.sample_kind === 'transaction' && row.outcome === 'all');
  const hist = new Map();
  for (const row of rows) for (const [ms,n] of Object.entries(row.rt_hist)) hist.set(Number(ms), (hist.get(Number(ms)) ?? 0) + n);
  const weighted = [...hist.entries()].flatMap(([ms,n]) => Array(n).fill(ms)).sort((a,b) => a-b);
  assert.equal(rows.reduce((n,r) => n+r.count,0), 20);
  assert.equal(rows.reduce((n,r) => n+r.sum_rt_ms,0), 1190);
  assert.equal(weighted[Math.ceil(weighted.length * .95)-1], 10);
  assert.equal(weighted[Math.ceil(weighted.length * .99)-1], 1000);
  assert.equal((await readRows(writer.errorPath)).find(r=>r.label==='checkout').responseCode, '503');
});

test('bounded buffering fails visibly instead of dropping samples', async t => {
  const {writer} = await setup(t, {maxBufferedSamples:1});
  await writer.add(sample(10));
  await assert.rejects(writer.add(sample(20)), /capacity/);
  await assert.rejects(writer.finalize(), /capacity/);
});


test('timer flushes a sparse completed second before finalization', {timeout:3000}, async t => {
  const {writer} = await setup(t, {flushIntervalMs:20, allowedLatenessMs:0});
  await writer.add(sample(44, 'passed', {timestampMs:Date.now()-3000}));
  const deadline = Date.now()+2000;
  let rows = [];
  while (Date.now() < deadline) {
    rows = await readRows(writer.kpiPath);
    if (rows.length) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(rows.find(r => r.label==='checkout' && r.outcome==='all')?.sum_rt_ms, 44);
  await writer.finalize();
  assert.equal((await readRows(writer.kpiPath)).length, rows.length);
});

test('transaction wire moments follow independently observed histogram bin conventions',async t=>{
  const {writer}=await setup(t);
  for(const ms of [10.5,2048,4096]) await writer.add(sample(ms));
  await writer.finalize();
  const row=(await readRows(writer.kpiPath)).find(r=>r.label==='checkout' && r.outcome==='all');
  assert.deepEqual(row.rt_hist,{'10':1,'2049':1,'4099':1});
  assert.equal(row.sum_rt_ms,6154.5);assert.equal(row.sumsq_rt_ms,21000302);
  assert.equal(row.min_rt_ms,10);assert.equal(row.max_rt_ms,4096);
  assert.ok(Math.abs(row.avg_rt-2.0515)<1e-12);assert.ok(Math.abs(row.stdev_rt-1.6689208838847536)<1e-12);
});

test('transaction wire reflects initial histogram growth minimum observed in reference',async t=>{
  const {writer}=await setup(t); await writer.add(sample(1500));await writer.add(sample(1900));await writer.finalize();
  const row=(await readRows(writer.kpiPath)).find(r=>r.label==='checkout' && r.outcome==='all');
  assert.equal(row.min_rt_ms,0);assert.equal(row.max_rt_ms,1900);
});

test('identical failures keep their original tier and step through saved and managed writer modes', async t => {
  for (const kpiFormat of ['saved','managed-v1']) {
    const {writer} = await setup(t,{kpiFormat});
    const scopes = [{}, {sampleKind:'request'}, {sampleKind:'request',stepLabel:'pay'}, {sampleKind:'step',stepLabel:'pay'}];
    for (const scope of [...scopes,scopes[1]]) {
      await writer.add(sample(7,'failed_error_code',scope),{responseCode:'503',responseMessage:'HTTP 503'});
    }
    await writer.finalize();
    const named = (await readRows(writer.errorPath)).filter(row=>row.label==='checkout');
    assert.deepEqual(named.map(row=>[row.sample_kind,row.step_label,row.sample_count]),[
      [undefined,undefined,1], ['request','',2], ['request','pay',1], ['step','pay',1],
    ]);
    const {createRunOutput} = await import('../dist/run-output.js');
    const replayDir = await mkdtemp(join(tmpdir(),'miniperf-error-replay-tier-'));
    t.after(()=>rm(replayDir,{recursive:true,force:true}));
    const replay = await createRunOutput(replayDir,{captureErrorBodies:false});
    for (const row of [...named,...named]) await replay.accept({kind:'replay-error',timestamp:row.timestamp*1000,row});
    await replay.finish();
    assert.deepEqual(await readRows(replay.writer.errorPath),named);
    assert.deepEqual(replay.aggregate.snapshot({sampleKind:'request',stepLabel:''}).errors,[{code:'503',message:'HTTP 503',count:2}]);
    const {loadInspection} = await import('../dist/inspect.js');
    assert.equal((await loadInspection(replayDir)).aggregate.snapshot({sampleKind:'step',stepLabel:'pay'}).errors[0].count,1);
    await appendFile(replay.writer.errorPath,JSON.stringify({...named[0],sample_kind:'transaction',step_label:''})+'\n');
    await assert.rejects(loadInspection(replayDir),/Duplicate retained error population/);
  }
});

test('a sample without its scenario, executor or label is refused by name', async t => {
  const {createRunOutput} = await import('../dist/run-output.js');
  const directory = await mkdtemp(join(tmpdir(), 'miniperf-incomplete-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const output = await createRunOutput(directory, {});
  for (const missing of ['scenarioId', 'executor', 'label']) {
    const {[missing]:_, ...rest} = {...sample(10), kind:'observation'};
    await assert.rejects(output.accept(rest), /^TypeError: scenarioId, executor and label are required$/);
  }
  await output.accept({...sample(10), kind:'observation'});
  await output.finish();
  assert.equal((await readRows(output.writer.kpiPath)).filter(row => row.label === sample(10).label).length > 0, true);
});
