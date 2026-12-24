// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ResultAggregator} from '../dist/results.js';
import {LdjsonWriter} from '../dist/ldjson.js';
import {summarizeKpiRows} from '../dist/kpi-rows.js';
import {loadInspection} from '../dist/inspect.js';

const sample=(outcome,elapsedMs,extra={})=>({scenarioId:'cart',scenarioRef:'cart',executor:'fixture',timestampMs:1000,label:'checkout',sampleKind:'transaction',outcome,elapsedMs,...extra});
const rows=(outcome,count,extra={})=>({source_kind:'kpi',scenario_id:'cart',scenario_ref:'cart',executor:'fixture',timestamp:1,label:'checkout',outcome,count,...extra});
const timed=(ms,n)=>({rt_hist:{[ms]:n},sum_rt_ms:ms*n,sumsq_rt_ms:ms*ms*n,min_rt_ms:ms,max_rt_ms:ms});
const checks=(summary,count,p95)=>{assert.equal(summary.selectionUnavailable??false,false);assert.equal(summary.count,count);assert.equal(summary.p95Ms,p95);};

test('a known failure without a subclass preserves the complete passed histogram live and on disk',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'passed-cohort-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const writer=await LdjsonWriter.create({directory:dir}),live=new ResultAggregator();
  for(const record of [sample('passed',10),sample('passed',20),sample('unclassified',900,{failureObserved:true}),sample('failed_assertion',500)]){
    if(record.outcome==='unclassified')live.addHistorical(record);else live.add(record);await writer.add(record);
  }
  await writer.finalize();
  const raw=(await readFile(writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse);
  for(const label of ['checkout','COMBINED']){
    const bucket=raw.filter(r=>r.label===label);
    assert.deepEqual(bucket.map(r=>r.outcome),['all']);
    assert.deepEqual(bucket[0].outcome_segments.map(segment=>segment.outcome),['passed','failed_assertion']);
    assert.deepEqual(bucket[0].outcome_segments[0].rt_hist,{'10':1,'20':1});
    const blended=bucket.find(r=>r.outcome==='all');assert.equal(blended.succ,2);assert.equal(blended.fail,2);
  }
  const retained=(await loadInspection(dir)).aggregate;
  for(const agg of [live,retained]){
    checks(agg.snapshot(),4,900);assert.equal(agg.snapshot().knownFailures,2);assert.equal(agg.snapshot().unknownVerdicts,0);
    for(const filter of [{},{label:'checkout'},{label:'COMBINED'},{scenarioId:'cart'},{fromMs:1000,toMs:2000}])checks(agg.snapshot({...filter,outcome:'passed'}),2,20);
    const failed=agg.snapshot({outcome:'failed_assertion'});assert.equal(failed.selectionUnavailable,true);assert.equal(failed.p95Ms,null);
  }
  checks(retained.snapshot({label:'COMBINED',outcome:'passed'}),2,20);
});

test('one unknown verdict blocks a partial answer across labels and fresh or historical partitions',()=>{
  const agg=new ResultAggregator();agg.add(sample('passed',10));agg.addHistorical(sample('unclassified',900,{label:'opaque'}));
  const unknown=agg.snapshot({outcome:'passed'});assert.equal(unknown.selectionUnavailable,true);assert.equal(unknown.rtHist,null);
  checks(agg.snapshot({label:'checkout',outcome:'passed'}),1,10);
  const mixed=new ResultAggregator();mixed.add(sample('passed',10));mixed.addHistoricalRows([rows('all',1,{timestamp:2,...timed(40,1)})]);
  assert.equal(mixed.snapshot({outcome:'passed'}).p95Ms,null);
});

test('historical counters distinguish empty, pure, mixed untimed selection and unresolved subclass',()=>{
  const read=(records,outcome)=>summarizeKpiRows(records,{outcome});
  const all=rows('all',3,{succ:2,fail:1,rt_hist:{'8':2,'70':1},sum_rt_ms:86,sumsq_rt_ms:5028,min_rt_ms:8,max_rt_ms:70});
  assert.equal(read([all],'passed').count,2);assert.equal(read([all],'passed').rtHist,null);
  assert.equal(read([rows('all',2,{succ:0,fail:2,...timed(70,2)})],'passed').count,0);
  assert.equal(read([rows('all',2,{succ:2,fail:0,...timed(8,2)})],'passed').p95Ms,8);
  assert.equal(read([rows('all',2,{succ:2,fail:0,...timed(8,2)})],'failed_assertion').count,0);
  assert.equal(read([rows('all',2,{succ:2,fail:0}),rows('passed',2,timed(8,2))],'passed').p95Ms,8);
  assert.equal(read([all,rows('passed',2,timed(8,2))],'failed_error_code').count,null);
  assert.equal(read([all,rows('passed',1,timed(8,1))],'passed').rtHist,null);
  const complement=read([all,rows('failed_error_code',1,timed(70,1))],'passed');
  assert.deepEqual(complement.rtHist,{'8':2});assert.equal(complement.p95Ms,8);assert.equal(complement.minRtMs,null);
  assert.throws(()=>read([all,rows('passed',1,timed(77,1)),rows('failed_assertion',1)],'passed'),/inconsistent/);
  const independent=[rows('passed',1,timed(8,1)),rows('failed_assertion',1,timed(70,1))];
  assert.equal(read(independent,'all').count,2);assert.equal(read(independent,'passed').count,null);
  assert.throws(()=>read([all,rows('passed',2,timed(77,2))],'passed'),/inconsistent/);
  assert.throws(()=>read([all,rows('passed',3,all)],'passed'),/duplicate|inconsistent/);
});

test('literal COMBINED counts each standalone observation and error once, and rejects an ambiguous named population',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'combined-label-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const writer=await LdjsonWriter.create({directory:dir});
  await writer.add(sample('failed_assertion',20,{label:'COMBINED',error:{code:'assert',message:'fixture'}}));
  await writer.add(sample('passed',10,{timestampMs:2000}));
  await writer.finalize();
  const raw=(await readFile(writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(raw.filter(r=>r.timestamp===1).map(r=>[r.outcome,r.count]).sort(),[['all',1],['failed_assertion',1]]);
  const errors=(await readFile(writer.errorPath,'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(errors.map(r=>[r.label,r.sample_count]),[['COMBINED',1]]);
  const aggregate=(await loadInspection(dir)).aggregate;
  checks(aggregate.snapshot(),2,20);checks(aggregate.snapshot({outcome:'passed'}),1,10);
  for (const [first,second] of [['checkout','COMBINED'],['COMBINED','checkout']]) {
    const other=await mkdtemp(join(tmpdir(),'combined-overlap-'));t.after(()=>rm(other,{recursive:true,force:true}));
    const output=await LdjsonWriter.create({directory:other});await output.add(sample('passed',10,{label:first}));
    await assert.rejects(output.add(sample('passed',10,{label:second})),/overlaps/);
    await assert.rejects(output.finalize(),/overlaps/);
  }
});

test('missing timing on a known failure leaves a measured pass intact through the local sidecar',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'passed-untimed-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const writer=await LdjsonWriter.create({directory:dir});
  await writer.add(sample('passed',0));await writer.add(sample('unclassified',null,{failureObserved:true}));
  await writer.finalize();
  const aggregate=(await loadInspection(dir)).aggregate;
  checks(aggregate.snapshot({outcome:'passed'}),1,0);assert.equal(aggregate.snapshot().p95Ms,null);
  assert.equal(aggregate.snapshot().knownFailures,1);
});

test('scoped retained populations never borrow an outcome from another runner, tier or event second',()=>{
  const mixed=rows('all',3,{succ:2,fail:1,rt_hist:{'10':2,'420':1},sum_rt_ms:440,sumsq_rt_ms:176600,min_rt_ms:10,max_rt_ms:420});
  const first=[mixed,rows('passed',2,timed(10,2))].map(r=>({...r,runner_id:'a'}));
  const exact=first.concat(first.map(r=>({...r,label:'COMBINED'})),
    rows('all',1,{timestamp:2,runner_id:'b',label:'COMBINED',succ:0,fail:1,...timed(40,1)}));
  const retained=new ResultAggregator();retained.addHistoricalRows(exact);
  checks(retained.snapshot(),4,420);checks(retained.snapshot({outcome:'passed'}),2,10);
  const opaque=rows('all',1,{timestamp:2,runner_id:'c',...timed(20,1),sample_kind:'request'});
  retained.addHistoricalRows([opaque]);
  checks(retained.snapshot({outcome:'passed'}),2,10);assert.equal(retained.snapshot({sampleKind:'request',outcome:'passed'}).selectionUnavailable,true);
  retained.addHistoricalRows([{...opaque,sample_kind:'transaction'}]);
  assert.equal(retained.snapshot({outcome:'passed'}).selectionUnavailable,true);
  checks(retained.snapshot({outcome:'passed',toMs:2000}),2,10);
});

test('unknown AB-style verdicts coexist with timed passes without producing a partial wire distribution',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'opaque-verdict-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const writer=await LdjsonWriter.create({directory:dir});await writer.add(sample('passed',10));await writer.add(sample('unclassified',900));
  await writer.finalize();
  const raw=(await readFile(writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(raw.every(r=>r.outcome==='all' && !('succ' in r) && !('fail' in r)));
  assert.equal((await loadInspection(dir)).aggregate.snapshot({outcome:'passed'}).selectionUnavailable,true);
});
