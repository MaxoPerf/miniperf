// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {importSiege} from '../dist/executors/import-siege.js';
import {siegeExecutor} from '../dist/executors/classic/siege.js';
import {ResultAggregator} from '../dist/results.js';

// Unmodified Siege 4.1.6 stdout from the two-request local qualification run.
const ok='\x1b[0;34m   0,HTTP/1.0,200,  0.00,     23,http://127.0.0.1:33035/ok,0,2026-12-11 15:42:45\x1b[0m\n';
const bad='\x1b[0;31m   0,HTTP/1.0,503,  0.19,     23,http://127.0.0.1:33035/bad,1,2026-12-11 15:42:45\x1b[0m\n';
const notice='New configuration template added to /home/private/.siege\n';
const guide='Run siege -C to view the current settings in that file\n';
const read=text=>[...importSiege(Buffer.from(text),'catalog','Books')];

test('offline Siege preserves UTC seconds, centiseconds, statuses and distinct labels without estimating users',()=>{
  assert.equal(createHash('sha256').update(ok+bad).digest('hex'),
    '37d9a7bd658b03dc7220899374171126fae0abb2aeafd8dd96e3a9541b915698');
  const events=read(ok+bad);
  assert.deepEqual(read('\ufeff'+ok+bad),events);
  assert.deepEqual(read((notice+guide+ok+bad).replaceAll('\n','\r\n')),events);
  assert.deepEqual(events.map(e=>[e.label,e.elapsedMs,e.responseCode,e.outcome]),[
    ['http://127.0.0.1:33035/ok',0,'200','passed'],
    ['http://127.0.0.1:33035/bad',190,'503','failed_error_code'],
  ]);
  assert.deepEqual(events[1].error,{code:'503',message:'HTTP 503'});
  const aggregate=new ResultAggregator();
  for(const event of events){
    assert.equal(event.executor,'siege');
    assert.equal(event.scenarioId,'catalog');
    assert.equal(event.scenarioRef,'Books');
    assert.equal(event.kind,'observation');
    assert.equal(event.sampleKind,'transaction');
    assert.equal(event.timestamp,1797003765000);
    assert.equal(event.timestampMs,1797003765000);
    assert.equal(event.timingResolutionMs,10);
    assert.equal(event.bytes,23);
    assert.equal(event.evidenceAvailability,'unavailable');
    assert.ok(!('concurrency' in event)&&!('partitionId' in event));
    aggregate.add(event);
  }
  const metrics=aggregate.snapshot();
  assert.equal(metrics.knownFailures,1);
  assert.equal(metrics.bytes,46);
  assert.deepEqual(metrics.responseCodes,{'200':1,'503':1});
});

test('native URL commas, optional prefixes and relative paths retain useful labels without private query values',()=>{
  const text='[Sun, 2026-12-13 23:26:03] HTTP/1.0,200,  0.01,      5,http://127.0.0.1:46679/ok,a?item=private,0,2026-12-13 23:26:03\n';
  const events=read(text+text+text.replace('http://127.0.0.1:46679','')+
    text.replace('127.0.0.1','user:private@127.0.0.1').replace('0.01','1.15'));
  assert.equal(events.length,4);
  assert.deepEqual(events[0],events[1]);
  assert.equal(events[0].label,'http://127.0.0.1:46679/ok,a');
  assert.equal(events[2].label,'/ok,a');
  assert.equal(events[3].elapsedMs,1150);
  assert.doesNotMatch(JSON.stringify(events),/private|user:/);
  assert.ok(!('scenarioRef' in [...importSiege(Buffer.from(ok),'s')][0]));
});

test('summaries, partial writes, missing timestamps, impossible dates and malformed rows fail privately',()=>{
  for(const text of ['',notice+guide,notice+ok,'Transactions: 2 hits\n',ok+'private\n',
    bad.replace('2026-12-11 15:42:45',''),bad.replace('2026-12-11','2026-02-29'),
    bad.replace('15:42:45','24:00:00'),bad.replace('503','901'),bad.replace('HTTP/1.0','HTTP/x'),
    bad.replace('0.19','1.2.3'),bad.replace('0.19','-0.1'),bad.replace('23,','9007199254740992,'),
    bad.replace('503','5\x1b[0m03'),bad.replace('http:','file:'),bad.replace('/bad','/private\x00bad'),bad.replace('/bad','/private'+'x'.repeat(65536)),
    bad.slice(0,-8),Buffer.from([255,10])]){
    assert.throws(()=>read(text),error=>/siege/i.test(error.message)&&!error.message.includes('private'));
  }
});

test('real Siege live observations agree with offline replay after stopping the target',{
  skip:!process.env.MINIPERF_SIEGE_PATH,timeout:15000,
},async t=>{
  const root=await mkdtemp(join(tmpdir(),'siege-replay-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const calls=[];
  const server=createServer((req,res)=>{
    calls.push(req.url);
    res.writeHead(req.url.startsWith('/ok')?200:503,{'Content-Length':'5'});
    res.end('Books');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const live=[];
  const ctx={signal:AbortSignal.timeout(10000),emit:async e=>live.push(e)};
  const task=siegeExecutor.create({scenarioId:'catalog',scenarioName:'Books',artifactsDir:root,iterations:2,
    concurrency:1,scenario:{requests:[origin+'/ok,a?item=private',origin+'/bad']}},ctx);
  try{
    await task.prepare(ctx);
    await task.startup(ctx);
    while(!await task.check(ctx))await delay(20,undefined,{signal:ctx.signal});
  }finally{
    await task.shutdown(ctx);
    await new Promise(resolve=>server.close(resolve));
  }
  assert.deepEqual(calls,['/ok,a?item=private','/bad']);
  const path=join(root,(await readdir(root)).find(name=>name.startsWith('siege-')),'stdout.log');
  const offline=read(await readFile(path));
  assert.deepEqual(offline,live.map(({concurrency,partitionId,...sample})=>sample));
  assert.ok(live.every(sample=>sample.concurrency===1&&sample.partitionId));
  assert.deepEqual(offline.map(e=>e.responseCode),['200','503']);
  assert.doesNotMatch(JSON.stringify(offline),/private/);
});
