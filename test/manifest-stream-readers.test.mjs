// tier: unit
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {replayExecutors} from '../dist/executors/replay.js';

const loader='external-results-loader';
const epoch=1700000000000;
const cases=(await readFile(new URL('../examples/performance/functional-replay/cases.ldjson',import.meta.url),'utf8')).trimEnd();
const jmeter='<testResults><httpSample t="30" ts="1700000001000" s="false" lb="cart &amp; pay" rc="200" rm="OK">'+
  '<assertionResult><failure>true</failure><failureMessage>missing</failureMessage></assertionResult>'+
  '<responseData>private-response</responseData></httpSample></testResults>';
const gatling='RUN\tfixture\t\tfixture\t1700000000000\t \t3.5.1\n'+
  'REQUEST\t\tlookup\t1700000000000\t1700000000123\tKO\tstatus found 503';
const ab='starttime\tseconds\tctime\tdtime\tttime\twait\nignored\t1700000000\t10\t20\t30\t19';
const header='metric_name,timestamp,metric_value,name,status,expected_response,extra_tags';
const k6=[
  header,
  'http_reqs,1700000001,1,__miniperf_runtime,200,true,miniperf_internal=runtime',
  'http_req_duration,1700000001,40,__miniperf_runtime,200,true,miniperf_internal=runtime',
  'http_req_duration,1700000001,8.5,"add, item",201,true,',
  'http_reqs,1700000001,1,"add, item",201,true,',
  'vus,1700000001,3,,,,',
].join('\n');

async function fixture(t,inputs){
  const projectDir=await mkdtemp(join(tmpdir(),'manifest-stream-'));
  t.after(()=>rm(projectDir,{recursive:true,force:true}));
  const shards=[];
  for(const [format,body,offsetMs] of inputs){
    const worker='worker-'+shards.length;
    const file=worker+'.data';
    await writeFile(join(projectDir,file),body);
    shards.push({worker,file,format,offsetMs});
  }
  await writeFile(join(projectDir,'index.json'),JSON.stringify({version:1,shards}));
  const events=[];
  const ctx={signal:t.signal,async emit(row){events.push(row);}};
  async function replay(options={}){
    const reader=await replayExecutors[loader].create({
      projectDir,artifactsDir:projectDir,scenarioId:'cart-1',scenarioName:'shop',
      scenario:{'data-file':'index.json','data-format':'manifest-v1'},...options,
    },ctx);
    try{
      await reader.prepare?.(ctx);
      await reader.startup?.(ctx);
      while(!await reader.check(ctx))ctx.signal.throwIfAborted();
    }finally{
      await reader.shutdown?.(ctx);
      await reader.postProcess?.(ctx);
    }
  }
  return {events,replay,projectDir};
}

test('completed worker files merge by corrected clock without changing verdicts or adding evidence',async t=>{
  const {events,replay,projectDir}=await fixture(t,[
    ['k6-csv',k6,5],
    ['ab-tsv',ab,700],
    ['jmeter-xml',jmeter,-600],
    ['gatling-text',gatling,100],
    ['functional-ldjson',cases,-10],
  ]);
  await replay();
  assert.deepEqual(events.map(e=>[e.workerId,e.timestamp-epoch,e.label,e.elapsedMs,e.outcome]),[
    ['worker-4',-10,'open_cart',125,'passed'],
    ['worker-3',223,'lookup',123,'failed_error_code'],
    ['worker-2',400,'cart & pay',30,'failed_assertion'],
    ['worker-1',700,'N/A',30,undefined],
    ['worker-0',1005,'add, item',8.5,'passed'],
    ['worker-4',1990,'checkout',125,'failed_assertion'],
    ['worker-4',2990,'receipt',125,'failed_error_code'],
  ]);
  assert.ok(events.every(e=>e.timestamp===e.timestampMs && e.scenarioId==='cart-1' &&
    e.scenarioRef==='shop' && e.executor===loader && e.evidenceAvailability==='unavailable'));
  const [open,lookup,pay,benchmark,add,checkout,receipt]=events;
  assert.equal(benchmark.kind,'replay-unclassified');
  assert.equal(benchmark.outcomeAvailability,'unavailable');
  assert.equal(lookup.failureObserved,true);
  assert.equal(lookup.responseCode,'503');
  assert.equal(pay.responseCode,'200');
  assert.equal(benchmark.connectMs,10);
  assert.equal(benchmark.latencyMs,19);
  assert.equal(add.responseCode,'201');
  assert.equal(add.concurrency,3);
  assert.ok(open.partitionId);
  assert.equal(open.partitionId,receipt.partitionId);
  assert.notEqual(open.partitionId,checkout.partitionId);
  assert.doesNotMatch(JSON.stringify(events),/private-response|declined|demo=placeholder|__miniperf_runtime/);
  assert.equal((await readdir(projectDir)).length,6);
});

test('one broken worker prevents publication even after valid completed records',async t=>{
  for(const [format,body] of [
    ['k6-csv',k6+'\nhttp_reqs,1700000001,2,item,201,true,'],
    ['jmeter-xml',jmeter.replace('</testResults>','')],
    ['jmeter-xml',jmeter.replace('</testResults>','<httpSample t="bad" ts="1700000001001" s="true" lb="bad"/></testResults>')],
    ['gatling-text',gatling+'\nREQUEST\t\tbad\t12\t11\tOK'],
    ['ab-tsv',ab+'\nignored\t1700000001\t10\t20\tbad\t20'],
    ['functional-ldjson',cases+'\n{"test_case":"unfinished"'],
  ]){
    const {events,replay}=await fixture(t,[['ab-tsv',ab],[format,body]]);
    await assert.rejects(replay(),format);
    assert.deepEqual(events,[],format);
  }
});

test('worker replay requires measurements and cannot rebucket MiniPerf aggregates or attach sidecars',async t=>{
  const aggregate={schema_version:1,source_kind:'kpi',timestamp:epoch/1000,scenario_id:'s',
    scenario_ref:'cart',executor:'jmeter',label:'get',sample_kind:'transaction',outcome:'passed',
    count:3,sum_rt_ms:12,sumsq_rt_ms:66,min_rt_ms:1,max_rt_ms:7,rt_hist:{'1':1,'4':1,'7':1}};
  for(const input of [
    ['miniperf-ldjson',JSON.stringify(aggregate)],
    ['k6-csv',header+'\nvus,1700000001,2,,,,'],
    ['functional-ldjson',cases.split('\n')[1]],
    ['gatling-text',gatling.split('\n')[0]],
  ]){
    const {events,replay}=await fixture(t,[['jmeter-xml',jmeter],input]);
    await assert.rejects(replay(),input[0]);
    assert.deepEqual(events,[]);
  }
  const {events,replay}=await fixture(t,[['jmeter-xml',jmeter]]);
  for(const options of [{'errors-file':'worker-0.data'},{'phantom-full-log':'worker-0.data'},{tail:true}])
    await assert.rejects(replay(options),/sidecars|tail/);
  assert.deepEqual(events,[]);
});

test('functional manifest mode keeps nested transactions and skips without capturing bodies',async t=>{
  const {events,replay,projectDir}=await fixture(t,[['functional-ldjson',cases,25]]);
  await replay({functionalMode:true,captureErrorBodies:true});
  assert.deepEqual(events.map(e=>[e.label,e.status,e.timestampMs-epoch]),[
    ['open_cart','passed',775],['later','skipped',1025],
    ['confirm','failed',2025],['receipt','broken',3025],
  ]);
  assert.ok(events.every(e=>e.kind==='functional-case' && e.workerId==='worker-0' &&
    e.evidenceAvailability==='unavailable'));
  assert.doesNotMatch(JSON.stringify(events),/declined|demo=placeholder/);
  assert.equal((await readdir(projectDir)).length,2);
});
