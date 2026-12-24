// tier: integration
import {createReplayReader} from '../dist/executors/replay.js';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp, mkdir, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadExecutors} from '../dist/executors/load.js';
import {JmeterXmlReader,jmeterObservationMetrics,jmeterFailedExchange} from '../dist/executors/load/jmeter-xml.js';
import {createRunOutput} from '../dist/run-output.js';
import {RunCriteria} from '../dist/run-criteria.js';
import {runSchedule} from '../dist/scheduler.js';
import {parseCsvRows} from '../dist/csv.js';

test('live JTL metrics preserve zero, omitted fields and opaque sampler codes', () => {
  const csv=jmeterObservationMetrics({bytes:'0',Latency:'',Connect:'0',allThreads:'2'},'MQTT-OK','worker');
  assert.deepEqual(csv,{bytes:0,connectMs:0,concurrency:2,partitionId:'worker',responseCode:'MQTT-OK'});
  assert.deepEqual(jmeterObservationMetrics({},' ','worker'),{});
  assert.throws(()=>jmeterObservationMetrics({Connect:'broken'}),/Invalid JMeter Connect/);
  const [sample]=new JmeterXmlReader().write('<testResults><sample t="0" ts="1" lb="mqtt" s="false" rc="MQTT-OK" by="0" ng="3" na="7" lt="0"/></testResults>',true);
  assert.deepEqual(jmeterObservationMetrics(sample.metrics,sample.code,'worker'),{bytes:0,latencyMs:0,concurrency:7,partitionId:'worker',responseCode:'MQTT-OK'});
  assert.equal(sample.groupThreads,'3');
  assert.equal(jmeterFailedExchange(sample),undefined);
});

for (const xml of [false,true]) test('live JMeter '+(xml?'XML':'CSV')+' network, status and concurrency match raw samples', {
  skip:!process.env.MINIPERF_JMETER_PATH && 'requires native JMeter',
}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-live-native-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let requests=0;
  const target=createServer((_req,res)=>{requests++;res.end('native-response-body');});
  await new Promise(resolve=>target.listen(0,'127.0.0.1',resolve));
  t.after(()=>{target.closeAllConnections();target.close();});
  const scenarioId='fixture', scenarioName='checkout';
  const config={scenarioId,scenarioName,artifactsDir:dir,iterations:2,concurrency:1,captureErrorBodies:xml,
    scenario:{requests:[{url:'http://127.0.0.1:'+target.address().port+'/cart',label:'cart'}]}};
  const events=[];
  const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
  const engine=await loadExecutors.jmeter.create(config,ctx);
  await runSchedule([{modules:[engine]}],{context:ctx,checkIntervalMs:25});

  const files=await readdir(dir);
  const raw=await readFile(join(dir,files.find(f=>f.startsWith('jmeter-')),'samples.jtl'),'utf8');
  let rows;
  if (xml) {
    // Read the native attributes independently from the production SAX reader.
    rows=[...raw.matchAll(/<httpSample\s+([^>]+)/g)].map(([,attrs])=>{
      const a=Object.fromEntries([...attrs.matchAll(/([\w.]+)="([^"]*)"/g)].map(([,k,v])=>[k,v]));
      return {timeStamp:a.ts,responseCode:a.rc,bytes:a.by,Latency:a.lt,Connect:a.ct,allThreads:a.na};
    });
  } else {
    const [names,...body]=parseCsvRows(raw,true,'native JTL');
    rows=body.map(values=>Object.fromEntries(names.map((n,i)=>[n,values[i]])));
  }
  assert.equal(requests,2);assert.equal(rows.length,2);
  const samples=events.filter(e=>e.kind==='observation');
  assert.equal(samples.length,2);
  const artifact=join(dir,'saved');await mkdir(artifact);
  const criteria=new RunCriteria({services:[],executions:[],reporting:[{module:'passfail',criteria:['rc200>0']}]},()=>{});
  const output=await createRunOutput(artifact,{},criteria,'test',true);
  if (!xml) {
    const replayed=[];
    const reader=createReplayReader({'data-file':join(dir,files.find(f=>f.startsWith('jmeter-')),'samples.jtl'),scenarioId:'cart'});
    await reader.poll({signal:new AbortController().signal,emit:async e=>replayed.push(e)},true);
    assert.deepEqual(replayed.map(e=>[e.concurrency,e.bytes,e.responseCode]),samples.map(e=>[e.concurrency,e.bytes,e.responseCode]));
    assert.equal(new Set(replayed.map(e=>e.partitionId)).size,1);assert.ok(replayed[0].partitionId);
  }
  const buckets=new Map();
  for (const [i,row] of rows.entries()) {
    for(const key of ['bytes','Latency','Connect','allThreads']) assert.match(row[key],/^\d+$/);
    const sample=samples[i];
    assert.equal(sample.responseCode,row.responseCode);
    assert.deepEqual([sample.bytes,sample.latencyMs,sample.connectMs,sample.concurrency],[row.bytes,row.Latency,row.Connect,row.allThreads].map(Number));
    assert.equal(sample.responseCode,'200');assert.equal(sample.concurrency,1);
    const second=Math.floor(Number(row.timeStamp)/1000);
    const bucket=buckets.get(second) ?? {bytes:0,latency:0,connect:0,count:0};
    bucket.count++;bucket.bytes+=Number(row.bytes);bucket.latency+=Number(row.Latency);bucket.connect+=Number(row.Connect);
    buckets.set(second,bucket);
    await output.accept(sample);
  }
  await output.finish();
  assert.throws(()=>criteria.finish(),error=>error.exitCode===3);
  assert.deepEqual({...output.aggregate.snapshot().responseCodes},{200:2});
  assert.equal(output.aggregate.snapshot().concurrency,1);
  const saved=(await readFile(output.writer.kpiPath,'utf8')).trim().split('\n').map(l=>JSON.parse(l)).filter(r=>r.label==='cart' && r.outcome==='all');
  assert.equal(saved.length,buckets.size);
  for(const row of saved){
    const b=buckets.get(row.timestamp);
    assert.equal(row.count,b.count);assert.equal(row.bytes,b.bytes);
    t.diagnostic(JSON.stringify({format:xml?'xml':'csv',samples:row.count,bytes:row.bytes,avgLatencySeconds:row.avg_lt,avgConnectSeconds:row.avg_ct,responseCode:'200',concurrency:1}));
    assert.ok(Math.abs(row.avg_ct-b.connect/b.count/1000)<1e-12);
    assert.ok(Math.abs(row.avg_lt-b.latency/b.count/1000)<1e-12);
  }
});
