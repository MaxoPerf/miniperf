// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,appendFile,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {replayExecutors} from '../dist/executors/replay.js';
import {ResultWatermarks} from '../dist/result-watermarks.js';
import {createRunOutput} from '../dist/run-output.js';

test('a late CSV observation retains its source timestamp and contributes once to the next open reporting second',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'late-jtl-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const second=1700000000, file=join(dir,'a.jtl');
  const row=(delta,label)=>[second*1000+delta,label==='late'?61:10,label,'200','OK','worker','true',10,1,1,2,1].join(',')+'\n';
  await writeFile(file,'timeStamp,elapsed,label,responseCode,responseMessage,threadName,success,bytes,grpThreads,allThreads,Latency,Connect\n'
    +row(22,'early')+row(4022,'middle')+row(8022,'end'));
  const scope={scenarioId:'a',executor:'external-results-loader',policy:'reader'};
  const output=await createRunOutput(dir,{},undefined,'runner',true,false,[scope]);
  const events=[];
  const ctx={signal:new AbortController().signal,emit:async e=>{events.push(e);await output.accept(e);}};
  const reader=await replayExecutors['external-results-loader'].create({...scope,scenarioName:'a',scenario:{},'data-file':file,tail:true,
    consolidationSettings:{'min-buffer-len':1,'max-buffer-len':1},onJtlWatermark:cutoff=>output.writer.advanceSource(0,cutoff)},ctx);
  const records=async()=> (await readFile(join(dir,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(s=>JSON.parse(s)).filter(r=>r.label!=='COMBINED'&&r.outcome==='all');
  try {
    await reader.check(ctx);
    assert.deepEqual((await records()).map(r=>[r.timestamp-second,r.label]),[[0,'early']]);
    await appendFile(file,row(10,'late'));
    await reader.check(ctx);
    await reader.postProcess(ctx);
  } finally {await output.finish();}
  assert.deepEqual(events.filter(e=>e.kind==='observation').map(e=>[e.label,e.timestampMs-second*1000,e.consolidationSecond-second]),
    [['early',22,0],['middle',4022,4],['end',8022,8],['late',10,5]]);
  const wire=await records();
  assert.deepEqual(wire.map(r=>[r.timestamp-second,r.label,r.count]),[[0,'early',1],[4,'middle',1],[5,'late',1],[8,'end',1]]);
  assert.equal(wire[2].sum_rt_ms,61);
  assert.equal(wire[2].concurrency,1);
  assert.equal(wire[2].concurrency_partitions,undefined);
  assert.equal(wire[0].concurrency_partitions[0].timestamp_ms,second*1000+22);
});

test('an unidentified replay can still emit arbitrary identities and holds other readers',()=>{
  const sources=new ResultWatermarks([{executor:'external-results-loader',scenarioId:'x',policy:'reader'},
    {executor:'jmeter',scenarioId:'y',policy:'ordered'}]);
  const key=JSON.stringify(['jmeter','y']);
  sources.observe(key,9000,0);
  assert.equal(sources.cutoff(key,10,2000),-Infinity);
  sources.advance(0,4000);
  assert.equal(sources.cutoff(key,10,2000),9000);
  assert.equal(sources.globalCutoff(10,2000),4000);
});

test('out-of-order rows present in one poll keep their own reporting second',async()=>{
  const {JtlConsolidation}=await import('../dist/executors/jtl-consolidation.js');
  const staged=new JtlConsolidation({'min-buffer-len':1,'max-buffer-len':1});
  assert.deepEqual([8022,22,4022,10].map(ms=>staged.observe(ms,10)),[8,0,4,0]);
  assert.equal(staged.endBatch(false),1000);
  assert.equal(staged.observe(10,61),5);
  assert.equal(staged.endBatch(false),undefined);
  assert.equal(staged.endBatch(true),9000);
});
