// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRunOutput} from '../dist/run-output.js';
import {loadInspection} from '../dist/inspect.js';

// TASK-1912 AC1/AC3: mixed step, request and transaction tiers, late and sparse seconds,
// tool overhead kept apart from the response time, and historically unclassifiable samples.
const at=1_800_000_000_000;
const sample=(sampleKind,elapsedMs,offsetMs,extra={})=>({kind:'observation',timestamp:at+offsetMs,timestampMs:at+offsetMs,
  scenarioId:'scn-0000000001',scenarioRef:'cart',executor:'journey',label:'checkout',sampleKind,outcome:'passed',elapsedMs,...extra});
const lines=async path=>(await readFile(path,'utf8')).trim().split('\n').map(JSON.parse);

async function output(t,managed=true){
  const dir=await mkdtemp(join(tmpdir(),'tiers-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  return {dir,out:await createRunOutput(dir,{},undefined,'runner-1',false,managed)};
}

test('tiers stay separate through late and sparse seconds',async t=>{
  const {dir,out}=await output(t);
  for(let i=0;i<20;i++){
    await out.accept(sample('transaction',100,i*1000));
    await out.accept(sample('step',60,i*1000,{stepLabel:'pay'}));
    await out.accept(sample('request',20,i*1000,{stepLabel:'pay'}));
  }
  await out.accept(sample('transaction',100,3_600_000)); // sparse: one hour gap
  await out.accept(sample('transaction',100,500));        // late: an already passed second
  await out.finish();
  const {aggregate}=await loadInspection(dir);
  for(const [sampleKind,count,p95] of [['transaction',22,100],['step',20,60],['request',20,20]]){
    const view=aggregate.snapshot({sampleKind,fromMs:0});
    assert.equal(view.count,count,sampleKind);assert.equal(view.p95Ms,p95,sampleKind);
  }
  const rows=(await lines(out.writer.kpiPath)).filter(r=>r.label==='checkout'&&r.outcome==='all');
  assert.equal(rows.filter(r=>r.sample_kind==='transaction').reduce((s,r)=>s+r.count,0),22);
  await assert.rejects(access(join(dir,'wall-times.ldjson')),'no overhead, no sidecar');
});

test('tool overhead leaves the response time and its wall time is retained',async t=>{
  const {dir,out}=await output(t);
  await out.accept(sample('transaction',40,0,{wallMs:940}));
  await out.accept(sample('transaction',40,10));
  await out.finish();
  const view=(await loadInspection(dir)).aggregate.snapshot({fromMs:0});
  assert.equal(view.count,2);assert.equal(view.p99Ms,40);
  assert.deepEqual((await lines(join(dir,'wall-times.ldjson'))).map(r=>[r.label,r.elapsedMs,r.wallMs]),[['checkout',40,940]]);
});

test('a historically unclassifiable sample is kept and counted in no outcome view',async t=>{
  const {dir,out}=await output(t);
  await out.accept(sample('transaction',40,0));
  const {outcome,...old}=sample('transaction',400,10);
  await out.accept({...old,kind:'replay-unclassified'});
  await out.finish();
  const {aggregate}=await loadInspection(dir);
  assert.equal(aggregate.snapshot({fromMs:0}).count,2);
  // The old sample's outcome is unknown, so a passed-only view reports itself unavailable instead of guessing.
  const passed=aggregate.snapshot({fromMs:0,outcome:'passed'});
  assert.equal(passed.selectionUnavailable,true);assert.equal(passed.count,0);
  const rows=(await lines(out.writer.kpiPath)).filter(r=>r.label==='checkout'&&r.outcome==='all');
  assert.equal(rows.reduce((s,r)=>s+r.count,0),2);
});

test('a sample without a measured time is counted and never becomes a zero in percentiles',async t=>{
  const {dir,out}=await output(t,false); // the managed wire format refuses untimed samples
  await out.accept(sample('transaction',40,0));
  await out.accept(sample('transaction',null,10,{outcome:'failed_error_code'}));
  await out.finish();
  const {aggregate}=await loadInspection(dir);
  // A percentile over a population with an unmeasured member is unavailable, not guessed.
  const all=aggregate.snapshot({fromMs:0});
  assert.equal(all.count,2);assert.equal(all.p99Ms,null);
  assert.equal(aggregate.snapshot({fromMs:0,outcome:'passed'}).p99Ms,40);
});
