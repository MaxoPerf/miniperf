// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {grinderExecutor} from '../dist/executors/classic/grinder.js';
import {importGrinder} from '../dist/executors/import-grinder.js';

// Original Grinder 3.11 worker -data.log files. The second mixes Jython
// wrapped tests with the HTTP plugin against a loopback Books endpoint.
const header='Thread, Run, Test, Start time (ms since Epoch), Test time, Errors';
const data=`${header}
0, 0, 1, 1796951642067, 357, 0
0, 1, 1, 1796951642432, 4, 0
`;
const mixed=`${header}, HTTP response code, HTTP response length, HTTP response errors, Time to resolve host, Time to establish connection, Time to first byte, New connections
0, 0, 1, 1797203384707, 41, 0, 0, 0, 0, 0, 0, 0, 0
0, 0, 3, 1797203384750, 26, 0, 200, 5, 0, 0, 0, 14, 1
0, 0, 3, 1797203384778, 3, 0, 503, 5, 1, 0, 1, 2, 1
0, 0, 2, 1797203384782, 3, 1, 0, 0, 0, 0, 0, 0, 0
`;
const replay=source=>[...importGrinder(Buffer.from(source),'catalog','Books')];

test('Grinder data alone preserves measured times and test IDs without inventing labels or HTTP metrics',()=>{
  const rows=replay(data);
  assert.deepEqual(rows.map(row=>[row.timestamp,row.timestampMs,row.elapsedMs]),[
    [1796951642067,1796951642067,357],[1796951642432,1796951642432,4],
  ]);
  assert.deepEqual(rows.map(row=>[row.grinderThread,row.grinderRun,row.grinderTest]),[[0,0,1],[0,1,1]]);
  assert.deepEqual(replay('\ufeff'+data.replaceAll('\n','\r\n')),rows);
  for(const row of rows){
    assert.equal(row.executor,'grinder');
    assert.equal(row.scenarioId,'catalog');
    assert.equal(row.scenarioRef,'Books');
    assert.equal(row.label,'Test 1');
    assert.equal(row.labelAvailability,'unavailable');
    assert.equal(row.evidenceAvailability,'unavailable');
    assert.equal(row.kind,'observation');
    assert.equal(row.outcome,'passed');
    assert.equal(row.sampleKind,'transaction');
    for(const field of ['responseCode','bytes','latencyMs','connectMs','concurrency'])assert.ok(!(field in row));
  }
});

test('native HTTP errors and unclassified test failures have distinct verdicts',()=>{
  const [plain,ok,httpFailure,failure]=replay(mixed);
  assert.equal(plain.responseCode,undefined);
  assert.equal(plain.bytes,undefined);
  assert.equal(ok.grinderDnsMs,0);
  assert.equal(ok.grinderNewConnections,1);
  const reused=replay(mixed.replace('14, 1','14, 0'))[1];
  assert.equal(reused.connectMs,undefined);
  assert.equal(reused.grinderDnsMs,undefined);
  assert.deepEqual([ok.responseCode,ok.bytes,ok.connectMs,ok.latencyMs],['200',5,0,14]);
  assert.deepEqual([httpFailure.responseCode,httpFailure.bytes,httpFailure.connectMs,httpFailure.latencyMs],['503',5,1,2]);
  assert.equal(httpFailure.outcome,'failed_error_code');
  assert.equal(httpFailure.error.code,'503');
  assert.equal(failure.kind,'replay-unclassified');
  assert.equal(failure.failureObserved,true);
  assert.equal(failure.outcomeAvailability,'unavailable');
  assert.equal(failure.outcome,undefined);
  assert.equal(failure.label,'Test 2');
  assert.equal(failure.elapsedMs,3);
  assert.equal(failure.responseCode,undefined);
});

test('Grinder import uses named columns, retains duplicate records and omits untrusted extra fields',()=>{
  const row='0, 7, 0, 0, private-value\n';
  const events=[...importGrinder(Buffer.from('Test time, Test, Errors, Start time (ms since Epoch), token\n'+row+row),'s')];
  assert.equal(events.length,2);
  assert.deepEqual(events[0],events[1]);
  assert.equal(events[0].timestampMs,0);
  assert.equal(events[0].elapsedMs,0);
  assert.equal(events[0].label,'Test 7');
  assert.ok(!('scenarioRef' in events[0]));
  assert.doesNotMatch(JSON.stringify(events),/private-value|token/);
});

test('reject empty, malformed, oversized and truncated Grinder files without printing raw fields',()=>{
  for(const source of [
    '',header+'\n',data.trimEnd(),data.replace('Errors','wrong'),data.replace('Run','Test'),
    data.replace('Run',''),data.replace('Thread','\x00'),data.replace(', 357,',','),
    data.replace('1796951642067',''),data.replace('357',' '),data.replace('357','-1'),
    data.replace('357','Infinity'),data.replace('357','1e999'),data.replace('357','private-value'),
    data.replace('1796951642067','9007199254740992'),data.replace(', 357, 0',', 357, '),
    data.replace(', 357, 0',', 357, 0.5'),data.replace('0, 0, 1','0, 0, 0x1'),
    data.replace('0, 0, 1','0, -1, 1'),data.replace('0, 0, 1','bad, 0, 1'),
    data.replace('357','1'.repeat(65537)),Buffer.concat([Buffer.of(0xff),Buffer.from(data)]),
    mixed.replace('503, 5, 1, 0','503, 5, 1, bad'),mixed.replace('503','901'),mixed.replace('503, 5','503, -1'),mixed.replace('503, 5, 1','503, 5, '),
  ])assert.throws(()=>replay(source),e=>/grinder/i.test(e.message)&&!e.message.includes('private-value'));
});

test('offline replay matches the live reader after the real Grinder target has stopped',{
  skip:!process.env.MINIPERF_GRINDER_HOME||!process.env.MINIPERF_GRINDER_JAVA,timeout:60000,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'grinder-import-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls=[];
  const server=createServer((req,res)=>{
    calls.push(req.url);
    res.writeHead(req.url==='/ok'?200:503,{'Content-Length':'5'});
    res.end('Books');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const events=[];
  const ctx={signal:AbortSignal.timeout(50000),emit:async e=>events.push(e)};
  const task=grinderExecutor.create({scenarioId:'catalog',scenarioName:'Books',projectDir:dir,artifactsDir:dir,
    scenario:{script:'books.py'}},ctx);
  try{
    await writeFile(join(dir,'books.py'),`from net.grinder.script import Test
from net.grinder.plugin.http import HTTPRequest
request=HTTPRequest()
Test(1,"Books").record(request)
def fail():
 assert False
bad=Test(2,"token=private-value").wrap(fail)
class TestRunner:
 def __call__(self):
  request.GET("${origin}/ok")
  request.GET("${origin}/bad")
  bad()
`);
    await task.prepare(ctx);
    await task.startup(ctx);
    while(!await task.check(ctx))await delay(25,undefined,{signal:ctx.signal});
  }finally{
    await task.shutdown(ctx);
    await new Promise(resolve=>server.close(resolve));
  }
  assert.deepEqual(calls,['/ok','/bad']);
  assert.equal(events[0].label,'Books');
  assert.doesNotMatch(JSON.stringify(events),/private-value/);
  const logs=join(dir,(await readdir(dir)).find(name=>name.startsWith('grinder-')));
  const path=join(logs,(await readdir(logs)).find(name=>name.endsWith('-data.log')));
  const offline=replay(await readFile(path));
  assert.deepEqual(offline.map(e=>e.outcome??e.kind),['passed','failed_error_code','replay-unclassified']);
  const metrics=({label,labelAvailability,...rest})=>rest;
  assert.deepEqual(offline.map(metrics),events.map(metrics));
});
