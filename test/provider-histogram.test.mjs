import test from 'node:test';
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {transactionHistogramBin} from '../dist/hdr.js';
import {providerHistogram} from '../dist/services/provider-histogram.js';
import {createExternalReporter} from '../dist/services/hosted.js';
import {ResultAggregator} from '../dist/results.js';

function payload(value) {
  const blob=Buffer.from(value,'base64');
  assert.equal(blob.readUInt32BE(0),0x1c849314);
  assert.equal(blob.readUInt32BE(4),blob.length-8);
  return inflateSync(blob.subarray(8));
}

test('provider HDR matches native encoder bytes at zero, precision and range boundaries, including large counts',()=>{
  // Reference records from the native RespTimesCounter.encode(). Compare the
  // entire V2 header and counts. Valid DEFLATE streams can differ by library.
  for(const [samples,reference] of [
    [[[0,2],[1,3],[100,4],[2047,1],[2048,1],[2049,2],[3599999,1],[3600010,4],[8000000,2]],
      'HISTFAAAACx4nJNpmSzMwMDAywABzFCaEUyavWuw/wARYGE7zMixWY6JbftqRj4AlsMHSw=='],
    [[[100,2],[300,1]],'HISTFAAAACV4nJNpmSzMwMDAxgABzFCaEUyavWuw/wAROM7I0svMBABqQwWC'],
    [[[0,1]],'HISTFAAAAB94nJNpmSzMwMDAyAABzFAawjd712D/ASLABABOeQQh'],
    [[[41,4294967300]],'HISTFAAAACV4nJNpmSzMwMDAxgABzFCaEUyavWuw/wARCOxoaGhQAABtAwad'],
  ]) {
    const bins={};let count=0;
    for(const [ms,hits] of samples) {
      const key=transactionHistogramBin(ms);
      bins[key]=(bins[key]??0)+hits;
      count+=hits;
    }
    assert.deepEqual(payload(providerHistogram(bins,count)),payload(reference));
  }
  for(const [bins,n] of [[{},0],[null,1],[{100:1},2]]) assert.equal(providerHistogram(bins,n),undefined);
});

test('reporter uploads exact scalar-only history alongside measured HDR and omits unavailable percentiles',async()=>{
  const results=new ResultAggregator();
  const row={source_kind:'kpi',schema_version:1,timestamp:22,scenario_id:'s',executor:'fixture',label:'read',sample_kind:'transaction',
    step_label:'',outcome:'all',count:2,succ:2,fail:0,sum_rt_ms:40,sumsq_rt_ms:1000,min_rt_ms:10,max_rt_ms:30,
    avg_lt:.005,bytes:31,response_code_counts:{200:2},concurrency_partitions:[{partition_id:'a',timestamp_ms:22000,sequence:1,value:1}]};
  results.addHistoricalRows([row]);
  results.add({timestampMs:23000,scenarioId:'s',executor:'fixture',label:'read',sampleKind:'transaction',outcome:'passed',
    elapsedMs:100,latencyMs:5,bytes:10,concurrency:1,partitionId:'a',responseCode:'200'});
  const calls=[];
  const fetch=async(url,request)=>{
    calls.push({path:new URL(url).pathname,body:request.body&&JSON.parse(request.body)});
    return Response.json(calls.length===1 ? {result:{session:{id:3,testId:7,userId:2},master:{id:9},signature:'fixture'}} :
      calls.length===2 ? {response_code:200} : {result:true});
  };
  await createExternalReporter({}, {}, {results,explicitHosted:true,fetch}).flush();
  assert.equal(calls[1].path,'/submit.php');
  assert.deepEqual(calls[1].body.labels.map(l=>l.name),['ALL','read']);
  for(const label of calls[1].body.labels) {
    const old=label.intervals.find(i=>i.ts===22),measured=label.intervals.find(i=>i.ts===23);
    assert.equal('hstRt' in old,false);
    assert.deepEqual([old.t.min,old.t.max,old.t.sum,old.n],[10,30,40,2]);
    assert.deepEqual(payload(measured.hstRt),payload(providerHistogram({100:1},1)));
    assert.deepEqual([label.summary.hits,label.summary.min,label.summary.max],[3,10,100]);
    for(const name of ['tp90','tp95','tp99']) assert.equal(name in label.summary,false);
  }
});
