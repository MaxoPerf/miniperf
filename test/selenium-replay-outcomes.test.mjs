// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadInspection } from '../dist/inspect.js';
import { validate } from '../dist/schemas/index.js';
import { LdjsonWriter } from '../dist/ldjson.js';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
async function directory(t) {
  const cwd = await mkdtemp(join(tmpdir(),'selenium-outcomes-'));
  t.after(() => rm(cwd,{recursive:true,force:true}));
  return cwd;
}

// Bug: one runtime error erased known assertion failures in the same one-second bucket.
// Fix: preserve measured subclasses in the blended report, keeping incomplete filters unavailable.
test('offline Selenium retains known failures under a repeated label without guessing the rest', async t => {
  const cwd = await directory(t);
  const transactions = [null,'AssertionError','RuntimeError'].map((error,index)=>{
    const start = 1736257100000 + index * 100;
    const elapsed = (index+1)*10;
    return {index,start,end:start+elapsed,elapsed,label:'Check cart',error,assertion:error==='AssertionError'};
  });
  await writeFile(join(cwd,'transactions.ldjson'),transactions.map(row=>JSON.stringify(row)+'\n').join(''));
  await writeFile(join(cwd,'project.yaml'),`execution:
  - executor: external-results-loader
    scenario: shop
scenarios:
  shop:
    dataFormat: selenium-ldjson
    dataFile: transactions.ldjson
`);
  const run = args => promisify(execFile)(process.execPath,[cli,...args],{
    cwd,env:{PATH:'',HOME:cwd,TMPDIR:cwd,MINIPERF_DISABLE_DOWNLOADS:'1'},timeout:30000,
  });
  await run(['-n','-q','-o','settings.artifactsDir=results','project.yaml']);
  const {summary} = JSON.parse((await run(['inspect','results','--tier=transaction'])).stdout);
  assert.equal(summary.count,3);
  assert.deepEqual(summary.outcomes,{passed:1,failed_assertion:1,failed_error_code:0});
  assert.equal(summary.knownFailures,2);
  assert.equal(summary.unclassified,1);
  assert.equal(summary.unknownVerdicts,0);
  assert.deepEqual(summary.rtHist,{10:1,20:1,30:1});
  const saved = (await readFile(join(cwd,'results/maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(saved.length,2);
  for (const row of saved) {
    for (const version of ['1.0.0','1.1.0']) assert.deepEqual(validate('scenario-kpi',version,row),[]);
    assert.deepEqual([row.count,row.succ,row.fail],[3,1,2]);
    assert.deepEqual(row.outcome_segments.map(segment=>[segment.outcome,segment.count,segment.rt_hist]),
      [['passed',1,{10:1}],['failed_assertion',1,{20:1}]]);
  }
  const {aggregate} = await loadInspection(join(cwd,'results'));
  for (const label of ['Check cart','COMBINED']) {
    assert.equal(aggregate.snapshot({label}).outcomes.failed_assertion,1);
    assert.deepEqual(aggregate.snapshot({label,outcome:'passed'}).rtHist,{10:1});
    for (const outcome of ['failed_assertion','failed_error_code']) {
      assert.equal(aggregate.snapshot({label,outcome}).selectionUnavailable,true);
    }
  }
});

test('managed v1 keeps the complete passed population and omits partial failure subclasses', async t => {
  const writer = await LdjsonWriter.create({directory:await directory(t),kpiFormat:'managed-v1'});
  const sample = {timestampMs:1000,scenarioId:'cart',scenarioRef:'cart',executor:'selenium',label:'Check cart',sampleKind:'transaction',elapsedMs:10};
  await writer.add({...sample,outcome:'passed'});
  await writer.add({...sample,outcome:'failed_assertion'});
  await writer.add({...sample,outcome:'unclassified',failureObserved:true});
  await writer.finalize();
  const rows = (await readFile(writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(rows.every(row=>!('outcome_segments' in row)));
  assert.deepEqual(rows.filter(row=>row.label===sample.label).map(row=>[row.outcome,row.count]),[['all',3],['passed',1]]);
});
