// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {replayExecutors} from '../dist/executors/replay.js';
import {nativeReportFormats,replayFormats} from '../dist/executors/import-snapshot.js';

const cli=join(import.meta.dirname,'../dist/cli.js');
const epoch=1710000000000;
const loader='external-results-loader';
const west={worker:'west',format:'locust-requests',file:'native/west.jsonl',offsetMs:1000};
const east={worker:'east',format:'vegeta-json',file:'east.ndjson','offset-ms':-500};
const local={worker:'local',format:'locust-requests',file:'local.jsonl'};
const event=(label,offset)=>JSON.stringify({kind:'request',label,timestampMs:epoch+offset,
  elapsedMs:12.5,outcome:'passed',code:'200',message:'',users:2,status:200});
const lookup='https://example.test/lookup';

async function fixture(t){
  const cwd=await mkdtemp(join(tmpdir(),'manifest-import-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const projectDir=join(cwd,'project');
  const results=join(projectDir,'results');
  await mkdir(join(results,'native'),{recursive:true});
  const save=(file,data)=>writeFile(join(results,file),data);
  const manifest=(shards,version=1)=>save('index.json',JSON.stringify({version,shards}));
  await save(west.file,[event('Confirm',3000),event('Browse',0)].join('\n'));
  await save(east.file,JSON.stringify({timestamp:new Date(epoch+2500).toISOString(),
    latency:8500000,code:503,error:'private-native-error',url:lookup,method:'GET'}));
  await save(local.file,event('Review',3000));
  await manifest([west,east,local]);
  const events=[];
  const context={signal:t.signal,async emit(row){events.push(row);}};
  const create=(options={})=>replayExecutors[loader].create({
    scenarioId:'checkout-1',scenarioName:'shop',projectDir,
    scenario:{'data-file':'results/index.json','data-format':'manifest-v1'},...options,
  },context);
  async function replay(options){
    const reader=await create(options);
    try{
      await reader.prepare?.(context);
      await reader.startup?.(context);
      while(!await reader.check(context))context.signal.throwIfAborted();
    }finally{
      await reader.shutdown?.(context);
      await reader.postProcess?.(context);
    }
    return events;
  }
  const run=(...args)=>promisify(execFile)(process.execPath,[cli,...args],{cwd,timeout:15000,signal:t.signal});
  return {save,manifest,context,events,create,replay,run,projectDir,cwd};
}

test('manifest lifecycle merges native observations by corrected clock, preserving worker and scenario',async t=>{
  const {replay}=await fixture(t);
  const events=await replay();
  assert.deepEqual(events.map(row=>[row.workerId,row.timestamp-epoch,row.label,row.elapsedMs,row.outcome]),[
    ['west',1000,'Browse',12.5,'passed'],
    ['east',2000,lookup,8.5,'failed_error_code'],
    ['local',3000,'Review',12.5,'passed'],
    ['west',4000,'Confirm',12.5,'passed'],
  ]);
  assert.ok(events.every(e=>e.timestamp===e.timestampMs && e.scenarioId==='checkout-1' &&
    e.scenarioRef==='shop' && e.executor===loader && e.sampleKind==='request' &&
    e.evidenceAvailability==='unavailable'));
  assert.equal(events[1].responseCode,'503');
  assert.doesNotMatch(JSON.stringify(events),/private-native-error/);
});

test('manifest CLI resolves both directory levels and persists corrected request times',async t=>{
  const {projectDir,run,cwd}=await fixture(t);
  await writeFile(join(projectDir,'replay.yaml'),`execution:
  - executor: external-results-loader
    scenario: shop
scenarios:
  shop:
    dataFormat: manifest-v1
    dataFile: results/index.json
`);
  const out=join(cwd,'out');
  await run('-n','-q','-o','settings.artifactsDir='+out,'project/replay.yaml');
  const {stdout}=await run('inspect',out,'--tier=request');
  const {summary}=JSON.parse(stdout);
  assert.equal(summary.count,4);
  assert.equal(summary.outcomes.passed,3);
  assert.equal(summary.outcomes.failed_error_code,1);
  const kpis=await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8');
  assert.doesNotMatch(stdout+kpis,/private-native-error/);
  const rows=kpis.trim().split('\n').map(JSON.parse).filter(row=>row.outcome==='all' && row.label!=='COMBINED');
  assert.ok(rows.every(row=>row.scenario_ref==='shop' && row.executor===loader && row.sample_kind==='request'));
  assert.equal(new Set(rows.map(row=>row.scenario_id)).size,1);
  assert.deepEqual(rows.map(row=>[row.timestamp-epoch/1000,row.label,row.count,row.fail]),[
    [1,'Browse',1,0],[2,lookup,1,1],[3,'Review',1,0],[4,'Confirm',1,0],
  ]);
});

test('a late malformed record rejects the entire manifest before even the first batch is published',async t=>{
  const {save,replay,events}=await fixture(t);
  await save(west.file,(event('Browse',1000)+'\n').repeat(300));
  await save(local.file,event('Review',3000)+'\n{"private-corrupt":');
  await assert.rejects(replay(),error=>!error.message.includes('private-corrupt'));
  assert.deepEqual(events,[]);
});

test('identical independent reports are retained and offsets include both one-day boundaries',async t=>{
  const {manifest,save,replay}=await fixture(t);
  const report=event('Browse',0);
  await save(west.file,report);
  await save(local.file,report);
  await manifest([{...west,offsetMs:86400000},{...local,'offset-ms':-86400000}]);
  const events=await replay();
  assert.deepEqual(events.map(({workerId,timestampMs})=>[workerId,timestampMs-epoch]),[
    ['local',-86400000],['west',86400000],
  ]);
  assert.notEqual(events[0].partitionId,events[1].partitionId);
});

test('manifest discovery lists snapshots, paired reports, completed streams and aggregate inputs',()=>{
  const {manifest,snapshots}=replayFormats();
  assert.equal(nativeReportFormats.length,22);
  assert.deepEqual(snapshots.formats,nativeReportFormats);
  const added=['jmeter-csv','jmeter-xml','k6-json','k6-csv','ab-tsv','gatling-text','functional-ldjson',
    'phantom-phout','miniperf-ldjson','locust-workers','remote-pytest','remote-selenium','remote-playwright'];
  assert.deepEqual([...manifest.formats].sort(),[...nativeReportFormats,...added].sort());
});

const jtlHeader='timeStamp,elapsed,label,responseCode,success\n';
const jtlBrowse=jtlHeader+epoch+',12,Browse,200,true\n';
const k6Point=JSON.stringify({type:'Point',metric:'http_req_duration',data:{
  time:new Date(epoch+3500).toISOString(),value:18.75,
  tags:{name:'Reserve',status:'503',expected_response:'false',scenario:'original'},
}});

test('manifest merges completed JMeter CSV, k6 JSON and Locust reports under one corrected clock',async t=>{
  const {save,replay}=await fixture(t);
  await save('native/points',k6Point);
  await save('native/samples',jtlBrowse);
  await save('index.json',JSON.stringify({version:1,format:'k6-json',shards:[
    {worker:'jvm',format:'jmeter-csv',file:'native/samples',offsetMs:4000},
    local,
    {worker:'js',file:'native/points','offset-ms':-1500},
  ]}));
  const events=await replay();
  assert.deepEqual(events.map(e=>[e.workerId,e.timestampMs-epoch,e.label,e.sampleKind,e.elapsedMs,e.responseCode,e.outcome]),[
    ['js',2000,'Reserve','transaction',18.75,'503','failed_error_code'],
    ['local',3000,'Review','request',12.5,'200','passed'],
    ['jvm',4000,'Browse','transaction',12,'200','passed'],
  ]);
  assert.ok(events.every(e=>e.kind==='observation' && e.timestamp===e.timestampMs &&
    e.scenarioId==='checkout-1' && e.scenarioRef==='shop' && e.executor===loader));
});

test('manifest rejects late invalid, empty or mismatched completed reports before publishing earlier workers',async t=>{
  const {save,manifest,replay,events}=await fixture(t);
  await save(west.file,(event('Browse',0)+'\n').repeat(300));
  for(const [format,data] of [
    ['k6-json',k6Point+'\n{"private-corrupt":'],
    ['jmeter-csv',jtlBrowse+epoch+',invalid,private-corrupt,200,true\n'],
    ['jmeter-csv',jtlHeader],
    ['k6-json',jtlBrowse],
    ['jmeter-csv',k6Point],
  ]){
    await save('last',data);
    await manifest([west,{worker:'last',format,file:'last'}]);
    await assert.rejects(replay(),error=>!error.message.includes('private-corrupt'));
    assert.deepEqual(events,[]);
  }
});

test('manifest rejects invalid versions, offsets, repeated workers and unsupported readers without emitting',async t=>{
  const {manifest,save,replay,events}=await fixture(t);
  await manifest([west],2);
  await assert.rejects(replay());
  for(const shards of [
    [],[west,{...local,worker:'west'}],[{...west,worker:''}],[{...west,worker:1}],
    [{...west,'offset-ms':10}],
    ...[1.5,86400001,-86400001,'1',false,null].map(offsetMs=>[{...west,offsetMs}]),
  ]){
    await manifest(shards);
    await assert.rejects(replay());
  }
  await save('requests.jtl',jtlBrowse);
  for(const format of ['miniperf-ldjson','phantom-phout','manifest-v1','unknown']){
    await manifest([west,{...local,format,file:'requests.jtl'}]);
    await assert.rejects(replay());
  }
  assert.deepEqual(events,[]);
});

test('clock ties retain shard order, functional case order and native worker identity',async t=>{
  const {manifest,save,replay}=await fixture(t);
  await save('suite.xml','<testsuite tests="1" timestamp="2024-03-09T16:00:02.500Z"><testcase name="Login" time="0.015"/></testsuite>');
  await save('native/worker.log',JSON.stringify({workerId:'17',kind:'transaction',label:'checkout',
    timestampMs:epoch+3000,elapsedMs:29,outcome:'passed',code:'',message:''}));
  await manifest([
    {worker:'suite',format:'junit-xml',file:'suite.xml',offsetMs:500},
    {worker:'load',format:'molotov-json',file:'native/worker.log'},
  ]);
  const events=await replay();
  assert.ok(events.every(e=>e.timestamp===epoch+3000 && e.timestampMs===e.timestamp));
  assert.deepEqual(events.map(e=>[e.workerId,e.kind,e.nativeWorkerId,e.elapsedMs]),[
    ['suite','functional-case',undefined,15],
    ['suite','observation',undefined,15],
    ['load','observation','17',29],
  ]);
});

test('manifest lifecycle pauses across batches, retains validated data and obeys cancellation',async t=>{
  const {save,manifest,context,events,create}=await fixture(t);
  await save(west.file,(event('Browse',0)+'\n').repeat(256));
  await manifest([west,local]);
  const reader=await create();
  try{
    reader.pause();
    assert.equal(await reader.check(context),false);
    assert.deepEqual(events,[]);
    reader.resume();
    assert.equal(await reader.check(context),false);
    assert.equal(events.length,256);
    await save(local.file,'replaced after validation');
    assert.equal(await reader.check(context),true);
    assert.equal(events.length,257);
    assert.equal(events.at(-1).workerId,'local');
    assert.equal(events.at(-1).label,'Review');
  }finally{
    await reader.shutdown(context);
  }
  const cancelled=await create();
  try{
    await assert.rejects(cancelled.check({...context,signal:AbortSignal.abort()}),{name:'AbortError'});
    assert.equal(events.length,257);
  }finally{
    await cancelled.shutdown(context);
  }
});

test('one default applies across workers with explicit overrides and no filename guessing',async t=>{
  const {save,events,replay}=await fixture(t);
  const shards=[{worker:'local',file:local.file},east];
  for(const format of ['manifest-v1','unknown',null,'']){
    await save('index.json',JSON.stringify({version:1,format,shards:[east]}));
    await assert.rejects(replay());
    assert.deepEqual(events,[]);
  }
  await save('index.json',JSON.stringify({version:1,format:local.format,shards}));
  assert.deepEqual((await replay()).map(row=>row.workerId),['east','local']);
});

test('manifest preflights aggregate conflicts and invalid clock corrections before any emission',async t=>{
  const {manifest,save,replay,events}=await fixture(t);
  await save(local.file,event('COMBINED',1000));
  await manifest([west,local]);
  await assert.rejects(replay(),/COMBINED/);
  await save(local.file,event('Checkout',-epoch));
  await manifest([west,{...local,offsetMs:-1}]);
  await assert.rejects(replay(),/timestamp/);
  assert.deepEqual(events,[]);
});

test('manifest preserves JTL criteria semantics for omitted vs blank connect measurements',async t=>{
  const {countsUnmeasuredReplayConnect}=await import('../dist/executors/replay.js');
  const {save,manifest,replay}=await fixture(t);
  const header='timeStamp,label,responseCode,elapsed,bytes,Latency,allThreads,success,responseMessage';
  const fields='1700000000000,cart,200,40,20,10,1,true,OK';
  await save('missing.jtl',header+'\n'+fields+'\n');
  await save('blank.jtl',header+',Connect\n'+fields+',\n');
  await manifest(['missing','blank'].map(worker=>({worker,file:worker+'.jtl',format:'jmeter-csv'})));
  const rows=await replay();
  assert.deepEqual(rows.map(countsUnmeasuredReplayConnect),[true,false]);
  assert.ok(rows.every(row=>row.connectMs===undefined));
});

test('mixed TestNG and grouped Gatling replay counts each invocation once across rotation boundaries',async t=>{
  const {save,manifest,replay}=await fixture(t);
  const encode=text=>Buffer.from(text).toString('base64');
  const row=['failed',epoch,17,encode('confirm'),encode('Shop.confirm'),'true','',''].join('\t');
  await save('testng-start',row+'\ncom');
  await save('testng-end','plete\n');
  await save('native/gatling-01','RUN\tfixture\t3.9.5\nREQUEST\tshop,cart\tpay\t'+epoch+'\t');
  await save('native/gatling-02',(epoch+55)+'\tOK\nGROUP\tshop,cart\t'+epoch+'\t'+(epoch+55)+'\t55\tOK\n');
  await manifest([
    {worker:'java',format:'testng-tsv',files:['testng-start','testng-end']},
    {worker:'load',format:'gatling-text',pattern:'native/gatling-*'},
  ]);
  const events=await replay();
  assert.equal(events.filter(e=>e.kind==='functional-case').length,1);
  const samples=events.filter(e=>e.kind==='observation');
  assert.deepEqual(samples.map(e=>[e.workerId,e.label,e.elapsedMs,e.outcome]),[
    ['java','confirm',17,'failed_assertion'],['load','pay',55,'passed'],
  ]);
  assert.deepEqual(samples[1].groups,['shop','cart']);
});
