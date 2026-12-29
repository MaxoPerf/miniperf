// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRunOutput} from '../dist/run-output.js';
import {summarizeKpiRows} from '../dist/kpi-rows.js';
import {combineOutput} from '../dist/mixed-output.js';
import {inferVersion,validate} from '../dist/schemas/index.js';

const sample = (timestampMs,label,value,latencyMs) => ({kind:'observation',timestampMs,timestamp:timestampMs,scenarioId:'s',scenarioRef:'s',
  executor:'jmeter',label,sampleKind:'transaction',outcome:'passed',elapsedMs:5,latencyMs,connectMs:0,
  ...(value !== undefined && {concurrency:value,partitionId:'jvm'})});

async function capture(t,id,samples) {
  const dir=await mkdtemp(join(tmpdir(),'kpi-gauges-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const output=await createRunOutput(dir,{},undefined,id,true);
  for (const event of samples) await output.accept(event);
  await output.finish();
  return {aggregate:output.aggregate,kpis:(await readFile(output.writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse),errors:[],untimed:[]};
}

test('the highest reading of each second per producer survives identical millisecond events, labels, seconds and managed runner coalescing',async t=>{
  const a=await capture(t,'west',[sample(1005,'cart',7,10),sample(1005,'pay',2,20),sample(2002,'cart',0,30)]);
  const b=await capture(t,'east',[sample(1001,'cart',3,50)]);
  for (const row of [...a.kpis,...b.kpis]) {
    assert.equal(inferVersion('scenario-kpi',row),'1.4.0');
    assert.deepEqual(validate('scenario-kpi','1.4.0',row),[]);
    assert.equal(row.concurrency,row.allThreads);
    assert.equal(row.concurrency,row.grpThreads);
    assert.equal(row.Latency,row.avg_lt*1000);
    assert.equal(row.Connect,0);
    assert.equal(row.elapsed,5);
  }
  for(const rows of [a.kpis,[...a.kpis].reverse()]) {
    assert.equal(summarizeKpiRows(rows).concurrency,0);
    assert.equal(summarizeKpiRows(rows,{toMs:2000}).concurrency,7);
    assert.equal(summarizeKpiRows(rows,{label:'COMBINED',toMs:2000}).concurrency,7);
    assert.equal(summarizeKpiRows(rows,{label:'cart',toMs:2000}).concurrency,7);
    assert.equal(summarizeKpiRows(rows,{outcome:'passed'}).concurrency,0);
  }
  a.aggregate.merge(b.aggregate);
  assert.equal(a.aggregate.snapshot({toMs:2000}).concurrency,10);
  assert.equal(a.aggregate.snapshot().concurrency,3);
  const merged=combineOutput(a,{...b,kpis:b.kpis.map(r=>({...r,runner_id:'east'}))},'west',true);
  const both=merged.kpis.find(r=>r.outcome==='all' && r.label==='COMBINED' && r.timestamp===1);
  assert.equal(both.count,3);
  assert.equal(both.concurrency,10);
  assert.equal(both.concurrency_partitions.length,2);
  assert.ok(Math.abs(both.Latency-80/3)<1e-10);
  assert.equal(summarizeKpiRows(merged.kpis).concurrency,3);
});

test('missing gauge coverage stays unknown and scalar-only history cannot double count; identities and totals are checked',async t=>{
  const mixed=await capture(t,'west',[sample(1000,'cart',0,0),sample(1010,'cart',undefined,undefined)]);
  const row=mixed.kpis.find(r=>r.label==='cart' && r.outcome==='all');
  assert.equal(mixed.aggregate.snapshot().concurrency,null);
  // A passed sample without a latency leaves the mean unavailable.
  for(const key of ['concurrency','concurrency_partitions','Latency','latency_count']) assert.equal(key in row,false);
  assert.equal(row.Connect,0);
  const legacy={...row,concurrency:1,allThreads:1,grpThreads:1,Latency:12};
  assert.equal(summarizeKpiRows([legacy]).concurrency,null);
  assert.equal(summarizeKpiRows([legacy]).avgLatencySeconds,0.012);
  const [good]=(await capture(t,'west',[sample(2100,'cart',0,0)])).kpis;
  assert.equal(summarizeKpiRows([good,legacy]).concurrency,null);
  for (const invalid of [{...good,concurrency:2},{...good,concurrency_partitions:[]},
    {...good,concurrency_partitions:[{...good.concurrency_partitions[0],timestamp_ms:3099}]},
    {...good,count:2,concurrency_partitions:[...good.concurrency_partitions,...good.concurrency_partitions]}]){
    assert.ok(validate('scenario-kpi','1.4.0',invalid).length);
    assert.throws(()=>summarizeKpiRows([invalid]),/concurrency/i);
  }
});
