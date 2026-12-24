// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createFinalStats} from '../dist/services/final-stats.js';
import {ResultAggregator} from '../dist/results.js';
import {RunCriteria} from '../dist/run-criteria.js';
import {runSummary} from '../dist/terminal/report.js';
import {renderTerminal} from '../dist/terminal/index.js';
import {plainLook} from '../dist/terminal/chart.js';

const sample=(second,label,over={})=>({timestampMs:second*1000,scenarioId:'s',executor:'k6',label,
  sampleKind:'transaction',outcome:'passed',elapsedMs:100,...over});
const feed=(target,from,to,over)=>{
  for(let second=from;second<to;second++)for(let i=0;i<20;i++)target.add(sample(second,'label-'+i,over));
};

test('a live aggregate stays bounded over hours without changing run totals',()=>{
  const live=new ResultAggregator(),exact=new ResultAggregator();
  live.liveWindowMs=600_000;
  for(const target of [live,exact]) {
    feed(target,0,3600);
    target.add(sample(3600,'label-0',{elapsedMs:900,outcome:'failed_assertion',error:{code:'A',message:'no'}}));
    // Arrives after its second was folded.
    target.add(sample(5,'label-1',{elapsedMs:700}));
  }
  assert.ok(live.data.size<=20*(600+60+2),String(live.data.size));
  assert.deepEqual(live.snapshot(),exact.snapshot());
  assert.deepEqual(live.snapshot({label:'label-1'}),exact.snapshot({label:'label-1'}));
  assert.deepEqual(live.snapshot({fromMs:3590_000,toMs:3601_000}),exact.snapshot({fromMs:3590_000,toMs:3601_000}));
  assert.equal(live.snapshot({fromMs:100_000,toMs:101_000}).selectionUnavailable,true);
  assert.equal(live.scopeIndex('transaction').scenarios.get('s').labels.size,20);
  assert.ok(Math.min(...live.scopeIndex('transaction').observedSeconds)>=2900_000);
  assert.ok(live.reportingIntervals().every(row=>row.timestampMs>=2900_000),'no folded or late partial intervals');
  assert.throws(()=>live.buckets(),/per-second/);
});

test('dashboard and summary of a folded run chart only kept seconds and keep whole-run figures',()=>{
  const live=new ResultAggregator();
  live.liveWindowMs=600_000;
  live.add(sample(0,'a',{outcome:'failed_error_code',error:{code:'500',message:'early'}}));
  feed(live,1,3600);
  const [early]=live.failureGroups({});
  assert.deepEqual([early.count,early.lastMs],[1,0]);
  assert.deepEqual(live.failureGroups({fromMs:3590_000}),[]);
  assert.equal(live.groups({fromMs:100_000,toMs:101_000},()=>'all').get('all').selectionUnavailable,true);
  const summary=runSummary(live,{look:plainLook,columns:120},{});
  assert.match(summary,/71,981 transactions in 1:00:00/);
  // The axis starts at the oldest kept second, and the folded total is not drawn as a spike.
  assert.match(summary,/tx\/s .*peak 20\n/);
  assert.match(summary,/\n +(49|50):\d\d +1:00:00\n/);
  const screen=renderTerminal({aggregator:live,status:'running',filter:'all',meta:{durationMs:7200_000},now:3599_000},120,40,plainLook);
  assert.match(screen,/peak 20\b/);
  assert.match(screen,/\b(49|50):\d\d\b/);
});

test('folding keeps the ramp-up boundary exact',()=>{
  const live=new ResultAggregator();
  live.liveWindowMs=60_000;
  live.rampDurationMs=30_000;
  feed(live,0,30,{elapsedMs:5000});
  feed(live,30,600);
  const summary=live.snapshot();
  assert.equal(summary.count,570*20);
  assert.equal(summary.p99Ms,100);
});

test('criterion populations hold totals instead of one bucket per closed second',()=>{
  const plan={executions:[],services:[],reporting:[{module:'passfail',criteria:[
    'p95>200ms, continue as failed','avg-rt>300ms for 3s, continue as failed']}]};
  const criteria=new RunCriteria(plan,()=>assert.fail('unexpected stop'));
  for(let second=0;second<7200;second++) {
    criteria.add(sample(second,'a',{elapsedMs:second<400?250:100}));
    criteria.closeSecond(second*1000);
  }
  assert.equal(criteria.scopes[0].data.data.size,1);
  // 400 slow samples of 7200 are above the 95th percentile; the run of slow seconds never passes 300 ms.
  assert.throws(()=>criteria.finish(),error=>error.exitCode===3&&/p95/.test(error.message));
});

// feature: workloadKeys/dump-xml
test('final stats of a folded run keep the whole duration and the transaction tier',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'long-report-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const report=async(name,liveWindowMs,fill)=>{
    const results=new ResultAggregator();
    results.liveWindowMs=liveWindowMs;
    fill(results);
    await createFinalStats({'dump-xml':name+'.xml'},{results,projectDir:dir,output(){}}).flush({});
    return readFile(join(dir,name+'.xml'),'utf8');
  };
  for(const [name,duration,fill] of [
    ['hour','3599.0',results=>feed(results,0,3600)],
    // Every transaction second is folded; later requests must not take over the report.
    ['early-transactions','99.0',results=>{feed(results,0,100);feed(results,100,3600,{sampleKind:'request'});}],
    ['ramp','3599.0',results=>{results.rampDurationMs=30_000;feed(results,0,3600);}],
    ['late-worker','3599.0',results=>{feed(results,1800,3600);feed(results,0,1800);}],
  ]) {
    const folded=await report(name,600_000,fill);
    assert.match(folded,new RegExp(`<TestDuration>${duration}</TestDuration>`),name);
    assert.equal(folded,await report(name+'-exact',0,fill),name);
  }
});

test('replayed rows too many to spread as arguments still summarize',()=>{
  const results=new ResultAggregator(),count=200_000;
  const rows=Array.from({length:count},(_,i)=>({schema_version:1,source_kind:'kpi',timestamp:i,scenario_id:'s',
    scenario_ref:'s',executor:'k6',label:'a',sample_kind:'transaction',outcome:'passed',count:1,
    sum_rt_ms:i,sumsq_rt_ms:i*i,min_rt_ms:i,max_rt_ms:i,rt_hist:{100:1}}));
  const errors=Array.from({length:count},(_,i)=>({timestamp:i,scenario_id:'s',scenario_ref:'s',executor:'k6',
    label:'a',responseCode:'500',responseMessage:'no',errorType:'error',sample_count:1}));
  results.addHistoricalRows(rows,errors);
  const summary=results.snapshot();
  assert.deepEqual([summary.minRtMs,summary.maxRtMs,summary.errors[0].count],[0,count-1,count]);
});
