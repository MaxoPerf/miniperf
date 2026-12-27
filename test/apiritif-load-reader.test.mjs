// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apiritifCases,drainApiritif,finishApiritif,readApiritifCase,readLoadedApiritifCase} from '../dist/executors/functional/apiritif-iterations.js';

const row={timeStamp:1797204352800,elapsed:43,Latency:41,label:'lookup-7',bytes:0,responseCode:'404',responseMessage:'missing',allThreads:3,success:'false'};
const sample=(name='lookup-7',extra={})=>JSON.stringify({test_case:name,status:'FAILED',start_time:1797204352.8,duration:0.043,error_msg:'bad',rows:[row],...extra});
const watermark=ms=>JSON.stringify({watermark:ms});
async function run(t,count=null){
  const dir=await mkdtemp(join(tmpdir(),'load-reader-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const report=join(dir,'iterations.ldjson');
  return {report,run:{script:'',report,performance:true,offset:0,sent:0,before:0,count,sensitive:false}};
}

// feature: executors/apiritif
test('the load reader accepts any case name with request rows, the importer reader stays strict',()=>{
  const loaded=readLoadedApiritifCase(sample());
  assert.equal(loaded.label,'test_generated::lookup-7');
  assert.equal(loaded.caseName,'test_generated.lookup-7');
  assert.equal(loaded.status,'failed');
  assert.equal(loaded.failureKind,'assertion');
  assert.equal(loaded.timestampMs,1797204352800);
  assert.deepEqual(loaded.rows,[row]);
  assert.equal(readLoadedApiritifCase(sample('x',{rows:undefined,status:'PASSED',error_msg:null})).rows,undefined);
  for(const bad of [sample('x',{rows:[{...row,extra:1}]}),sample('x',{rows:[{...row,bytes:-1}]}),sample('',{}),sample('x',{unknown:1}),'{"test_case":'])
    assert.throws(()=>readLoadedApiritifCase(bad),/Invalid native Apiritif case|JSON|Unexpected/);
  assert.throws(()=>readApiritifCase(sample('different')),/Invalid native Apiritif case/);
  assert.equal(readApiritifCase(JSON.stringify({test_case:'test_requests',status:'PASSED',start_time:1,duration:2,error_msg:null})).label,'test_generated::test_requests');
});

// feature: executors/apiritif
test('drain returns whole lines only and keeps a half line for the next call',async t=>{
  const {report,run:r}=await run(t);
  assert.deepEqual(await drainApiritif(r),[]);
  const first=sample('a')+'\n'+watermark(5432)+'\n', second=sample('b')+'\n';
  await writeFile(report,first+second.slice(0,20));
  const one=await drainApiritif(r);
  assert.deepEqual(one.map(item=>item.caseName),['test_generated.a']);
  assert.equal(r.sent,1);
  assert.equal(r.before,5000);
  assert.equal(r.offset,Buffer.byteLength(first));
  await appendFile(report,second.slice(20));
  assert.deepEqual((await drainApiritif(r)).map(item=>item.caseName),['test_generated.b']);
  assert.equal(r.sent,2);
  assert.deepEqual(await drainApiritif(r),[]);
  const done=await finishApiritif(r);
  assert.deepEqual(done,[]);
});

// feature: executors/apiritif
test('drain handles a block boundary inside a line and refuses an oversized line',async t=>{
  const {report,run:r}=await run(t);
  const filler='x'.repeat(1000);
  const lines=Array.from({length:6000},(_,index)=>sample('c'+index,{error_msg:filler}));
  await writeFile(report,lines.join('\n')+'\n');
  const cases=await drainApiritif(r);
  assert.equal(cases.length,6000);
  assert.equal(cases[5999].caseName,'test_generated.c5999');
  assert.equal(r.sent,6000);
  const big=await run(t);
  await writeFile(big.report,'x'.repeat(4*1024*1024));
  await assert.rejects(drainApiritif(big.run),/Oversized Apiritif iteration/);
});

// feature: executors/apiritif
test('drain counts the samples before a bad line and then throws',async t=>{
  const {report,run:r}=await run(t);
  await writeFile(report,sample('a')+'\n{"nope":1}\n');
  await assert.rejects(drainApiritif(r),/Invalid native Apiritif case/);
  assert.equal(r.sent,1);
  const bad=await run(t);
  await writeFile(bad.report,'{"watermark":-1}\n');
  await assert.rejects(drainApiritif(bad.run),/Invalid native Apiritif case/);
});

// feature: executors/apiritif
test('finish requires samples, the expected count and a complete last line',async t=>{
  const zero=await run(t,null);
  await writeFile(zero.report,watermark(1000)+'\n');
  await assert.rejects(finishApiritif(zero.run),/Apiritif recorded 0/);
  const missing=await run(t,null);
  await assert.rejects(finishApiritif(missing.run),/Apiritif recorded 0/);
  const mismatch=await run(t,3);
  await writeFile(mismatch.report,sample('a')+'\n');
  await assert.rejects(finishApiritif(mismatch.run),/Apiritif recorded 1 of 3 iterations/);
  const half=await run(t,null);
  await writeFile(half.report,sample('a')+'\n'+sample('b').slice(0,30));
  await assert.rejects(finishApiritif(half.run),/Apiritif recorded 1/);
  const fine=await run(t,2);
  await writeFile(fine.report,sample('a')+'\n'+watermark(2000)+'\n'+sample('b')+'\n');
  assert.equal((await finishApiritif(fine.run)).length,2);
  const open=await run(t,null);
  await writeFile(open.report,sample('a')+'\n');
  const cases=await drainApiritif(open.run);
  assert.equal(cases.length,1);
  assert.deepEqual(await finishApiritif(open.run),[]);
});

// feature: executors/apiritif
test('apiritifCases keeps its count rule and accepts an unknown count',async t=>{
  const {report}=await run(t);
  const plain=()=>JSON.stringify({test_case:'test_requests',status:'PASSED',start_time:1,duration:2,error_msg:null})+'\n';
  await writeFile(report,plain()+plain());
  assert.equal((await apiritifCases(report,2)).length,2);
  assert.equal((await apiritifCases(report,null)).length,2);
  await assert.rejects(apiritifCases(report,3),/Apiritif recorded 2 of 3 iterations/);
  await writeFile(report,'');
  await assert.rejects(apiritifCases(report,null),/Apiritif recorded 0 iterations/);
  await assert.rejects(apiritifCases(report,1),/Apiritif recorded 0 of 1 iterations/);
});
