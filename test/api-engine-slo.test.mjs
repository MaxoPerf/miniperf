// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {evaluateSlo,limitsFor} from '../scripts/api-engine-slo.mjs';

const slo=JSON.parse(await readFile('docs/api-engine-slo.json','utf8'));
const base={requests:160,p95Ms:8,p99Ms:10,sustainedRps:600};
const row=(change={})=>({engine:'k6',kind:'sustained',requests:160,droppedRequests:0,leakedWorkers:0,sustainedRps:560,
  p95Ms:15,p99Ms:20,peakRssBytes:200e6,hostCpuMsPer1kRequests:650,baseline:base,...change});
const results=runs=>({schemaVersion:1,runs});

test('the committed SLO document has a numeric limit for every gate',()=>{
  for(const engine of ['k6','jmeter','locust','gatling'])assert.ok(limitsFor(slo,engine).minRateRatio>0);
  assert.throws(()=>limitsFor({limits:{}},'k6'),/numeric minRateRatio/);
});

test('a run inside every limit passes',()=>assert.deepEqual(evaluateSlo(results([row()]),slo),[]));

test('each limit fails the gate with its own message',()=>{
  const cases={
    'dropped requests':row({droppedRequests:1}),
    'leaked workers':row({leakedWorkers:1}),
    'of baseline':row({sustainedRps:100}),
    'p95 overhead':row({p95Ms:200}),
    'p99 overhead':row({p99Ms:500}),
    'peak memory':row({peakRssBytes:3e9}),
    'host CPU':row({hostCpuMsPer1kRequests:5000}),
    'counted as a pass':{engine:'k6',kind:'fault',fault:'worker-loss',falsePass:true,leakedWorkers:0},
  };
  for(const [text,run] of Object.entries(cases)){
    const found=evaluateSlo(results([run]),slo);
    assert.equal(found.length,1,text);
    assert.match(found[0],new RegExp(text));
  }
  assert.deepEqual(evaluateSlo(results([]),slo),['No engine was measured']);
  assert.throws(()=>evaluateSlo({schemaVersion:2},slo),/Not an API engine benchmark/);
});

test('engine overrides loosen only the named engine and CPU is judged on sustained runs only',()=>{
  const slow=row({engine:'gatling',p95Ms:100});
  assert.deepEqual(evaluateSlo(results([slow]),slo),[]);
  assert.equal(evaluateSlo(results([{...slow,engine:'k6'}]),slo).length,1);
  assert.deepEqual(evaluateSlo(results([row({kind:'cold',hostCpuMsPer1kRequests:5000})]),slo),[]);
});

test('the gate script exits nonzero on a violation',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'slo-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const run=async runs=>{
    await writeFile(join(dir,'r.json'),JSON.stringify(results(runs)));
    return promisify(execFile)(process.execPath,[resolve('scripts/check-api-engine-slo.mjs'),join(dir,'r.json')]);
  };
  assert.match((await run([row()])).stdout,/SLOs met/);
  await assert.rejects(run([row({droppedRequests:3})]),error=>error.code===1&&/dropped requests/.test(error.stderr));
});
