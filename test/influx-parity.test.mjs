// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {ResultAggregator} from '../dist/results.js';
import {replayGauge} from '../dist/replay-concurrency.js';
import {createInfluxReporter} from '../dist/services/influx.js';

async function fixture(t) {
  const calls=[];
  const server=createServer(async (req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    calls.push({path:req.url,lines:body.trim().split('\n')});
    res.writeHead(204).end();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const results=new ResultAggregator();
  const reporter=createInfluxReporter({application:'shop',percentiles:false},
    {host:'127.0.0.1',port:server.address().port,database:'results',measurement:'perf'},results,fetch,[],()=>4000);
  return {calls,results,reporter};
}
const sample={scenarioId:'load',executor:'external-results-loader',label:'order',sampleKind:'transaction',
  outcome:'passed',elapsedMs:100,bytes:5,timestampMs:1000};

test('Influx uses cumulative JTL reader peaks through the last closed second, excluding ramp and future points',async t=>{
  const {results,calls,reporter}=await fixture(t);
  results.rampDurationMs=1000;
  const add=(timestampMs,source,value)=>results.add({...sample,timestampMs,concurrency:value,partitionId:source,
    [replayGauge]:{source,value}});
  add(1000,'a',50);
  add(2000,'a',7);
  add(2100,'b',3);
  add(3000,'a',1);
  add(4000,'b',20);
  add(5000,'b',2);
  await reporter.check();
  await reporter.flush();
  assert.deepEqual(calls.map(c=>c.path),['/ping','/write?db=results&precision=s','/write?db=results&precision=s']);
  const gauges=call=>call.lines.filter(line=>line.includes('transaction=all,')).sort();
  assert.deepEqual(gauges(calls[1]),[
    'perf,transaction=all,status=all,application=shop meanAT=10 3',
    'perf,transaction=all,status=all,application=shop rb=15 3',
  ]);
  assert.deepEqual(gauges(calls[2]),[
    'perf,transaction=all,status=all,application=shop meanAT=21 5',
    'perf,transaction=all,status=all,application=shop rb=25 5',
  ]);
});

test('Influx omits empty failure tags and combines identical wire series',async t=>{
  const {results,calls,reporter}=await fixture(t);
  results.add(sample);
  for(const [code,message] of [['','bad\nresponse'],['','bad response'],['503','']])
    results.add({...sample,outcome:'failed_error_code',error:{code,message}});
  await reporter.flush();
  assert.deepEqual(calls[1].lines.sort(),[
    'perf,transaction=order,status=all,application=shop count=4,avg=0.1 1',
    'perf,transaction=order,status=ok,application=shop count=1 1',
    'perf,transaction=order,status=ko,application=shop,responseMessage=bad\\ response count=2 1',
    'perf,transaction=order,status=ko,application=shop,responseCode=503 count=1 1',
    'perf,transaction=all,status=all,application=shop rb=20 1',
  ].sort());
});

test('Influx rejects partially detailed failures before publishing incomplete counts',async t=>{
  const {results,calls,reporter}=await fixture(t);
  results.add({...sample,outcome:'failed_assertion',error:{code:'200',message:'wrong book'}});
  results.add({...sample,outcome:'failed_error_code'});
  await assert.rejects(reporter.flush(),/requires error details/);
  assert.deepEqual(calls.map(c=>c.path),['/ping']);
});

test('disabled Influx needs no database or measurement to replay locally',async ()=>{
  const results=new ResultAggregator();
  results.add(sample);
  const reporter=createInfluxReporter({'send-data':false},{},results,()=>assert.fail('unexpected network request'));
  await reporter.prepare();
  await reporter.check();
  await reporter.flush();
  assert.throws(()=>createInfluxReporter({}, {}, results),/database and measurement/);
});
