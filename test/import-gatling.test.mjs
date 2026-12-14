import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importGatling } from '../dist/executors/import-gatling.js';
import { parseGatlingBinary } from '../dist/executors/classic/gatling-log.js';

// Byte-for-byte Gatling 3.13.5 simulation.log, JDK 21. One user repeated
// a group twice against a loopback service. GET /issue returned 200 and
// GET /fail returned 404 against a named status().is(200) check. Synthetic
// markers in the group, label and named check must never leave the reader.
const log = Buffer.from(
  'AAAAAAYzLjEzLjUAAAAAFUNvcnJlbGF0aW9uU2ltdWxhdGlvbgAAAAGicaqScAAAAAAAAAABAAAAB0Nh' +
  'dGFsb2cAAAAAAAIAAAAAAQAAAKwBAAAAAQAAAAEAAAAWU2hvcCB0b2tlbj1oaWRkZW5Hcm91cAAAAAAC' +
  'AAAABkJyb3dzZQAAAADJAAABOgEAAAADAAAAAAEAAAAB/////wAAAAQAAAAZRmFpbD9wYXNzd29yZD1o' +
  'aWRkZW5MYWJlbAAAAAFGAAABSgAAAAAFAAAAMFgtQXBpLUtleTogaGlkZGVuTWVzc2FnZSwgYnV0IGFj' +
  'dHVhbGx5IGZvdW5kIDQwNAADAAAAAf////8AAACyAAABTQAAAHUAAQAAAAH//////////gAAAU4AAAFQ' +
  'Af////0BAAAAAf/////////8AAABUAAAAVIA////+wMAAAAB/////wAAAU0AAAFSAAAABAACAAAAAAAA' +
  'AAFW',
  'base64',
);

test('Gatling import preserves native grouped requests, timings and unclassified failures', () => {
  const events = [...importGatling(log, 's1', 'catalog')];
  const rows = parseGatlingBinary(log);
  assert.equal(events.length, 4);
  assert.deepEqual(events.map(e => [e.timestampMs, e.elapsedMs, e.kind]), [
    [1797203334058, 113, 'observation'],
    [1797203334074, 4, 'replay-unclassified'],
    [1797203334080, 2, 'observation'],
    [1797203334082, 2, 'replay-unclassified'],
  ]);
  assert.doesNotMatch(JSON.stringify(events), /hidden(Group|Label|Message)/);
  for (const [i, event] of events.entries()) {
    assert.equal(event.executor, 'gatling');
    assert.equal(event.scenarioId, 's1');
    assert.equal(event.scenarioRef, 'catalog');
    assert.equal(event.timestamp, rows[i].timestampMs);
    assert.equal(event.elapsedMs, rows[i].elapsedMs);
    assert.equal(event.sampleKind, 'request');
    assert.equal(event.evidenceAvailability, 'unavailable');
    assert.equal(event.groups.length, 1);
    assert.match(event.groups[0], /^Shop token/);
    assert.equal(event.responseCode, undefined);
    if (rows[i].passed) {
      assert.equal(event.label, 'Browse');
      assert.equal(event.outcome, 'passed');
      assert.equal(event.error, undefined);
    } else {
      assert.match(event.label, /^Fail\?password/);
      assert.equal(event.outcome, undefined);
      assert.equal(event.failureObserved, true);
      assert.equal(event.outcomeAvailability, 'unavailable');
      assert.equal(event.error.code, '');
      assert.match(event.error.message, /^X-Api-Key/);
    }
  }
});

test('Gatling import retains ordinary error detail without inferring an HTTP code', () => {
  const data = Buffer.from(log);
  const marker = 'X-Api-Key: hiddenMessage';
  data.write('Status check'.padEnd(marker.length), data.indexOf(marker));
  const events = [...importGatling(data, 's2')];
  assert.equal(events[1].error.message.trimEnd(), 'Status check'.padEnd(marker.length) + ', but actually found 404');
  assert.equal(events[1].responseCode, undefined);
  assert.equal('scenarioRef' in events[1], false);
});

test('Gatling import rejects empty or malformed final files before yielding any sample', () => {
  const badVersion = Buffer.from(log);
  badVersion.write('3.15.0', badVersion.indexOf('3.13.5'));
  const badStatus = Buffer.from(log);
  badStatus[badStatus.indexOf('Browse') + 6 + 1 + 8] = 2;
  const badTime = Buffer.from(log);
  badTime.writeBigInt64BE(BigInt(Number.MAX_SAFE_INTEGER), badTime.indexOf('CorrelationSimulation') + 'CorrelationSimulation'.length + 1);
  for (const [data, reason] of [
    [Buffer.alloc(0), /Missing Gatling run/],
    [log.subarray(0, log.indexOf('Catalog') + 7 + 1 + 4), /no request/i],
    [log.subarray(0, -1), /Truncated Gatling log/],
    [Buffer.concat([log, Buffer.from([255])]), /Unknown Gatling record/],
    [badVersion, /Unsupported Gatling/],
    [badStatus, /Invalid Gatling status/],
    [badTime, /Invalid Gatling/],
  ]) {
    assert.throws(() => importGatling(data, 's1').next(), reason);
  }
});

test('Gatling import suppresses URL credentials, opaque IDs and terminal control bytes', () => {
  const data = Buffer.from(log);
  const marker = 'X-Api-Key: hiddenMessage, but actually found 404';
  const detail = '\x1b[31mhttps://user:pass@localhost/private?id=42';
  data.write(detail.padEnd(marker.length), data.indexOf(marker));
  const events = [...importGatling(data, 's3')];
  for (const index of [1, 3]) {
    const message = events[index].error.message;
    assert.doesNotMatch(message, /\x1b|user|pass|private|42/);
    assert.match(message, /localhost/);
  }
});

test('transaction mode emits only cumulative outer groups from a native binary log', async () => {
  const {readNativeReport}=await import('../dist/executors/import-snapshot.js');
  const events=[...readNativeReport('gatling-binary',log,'s1','catalog',{gatlingGroups:'transactions'})];
  assert.deepEqual(events.map(e=>[e.timestampMs,e.elapsedMs,e.sampleKind]),[
    [1797203334077,117,'transaction'],[1797203334082,4,'transaction'],
  ]);
  assert.ok(events.every(e=>e.failureObserved && !e.groups.length && e.error.message.startsWith('X-Api-Key') && e.label.startsWith('Shop token')));
  assert.doesNotMatch(JSON.stringify(events),/hidden(Group|Label|Message)/);
  assert.throws(()=>[...importGatling(log.subarray(0,-27),'s1',undefined,'transactions')], /Gatling/);
});

test('manifest transaction policy covers binary and text workers with distinct offsets', async t => {
  const {replayExecutors}=await import('../dist/executors/replay.js');
  const {mkdtemp,rm,writeFile}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'gatling-shards-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'a.log'),log);
  await writeFile(join(dir,'b.log'),'RUN\tfixture\t3.9.5\nREQUEST\tshop\tget\t1000\t1014\tOK\nGROUP\tshop\t1000\t1030\t14\tOK');
  await writeFile(join(dir,'index.json'),JSON.stringify({version:1,shards:[
    {worker:'first',file:'a.log',format:'gatling-binary',offsetMs:3},
    {worker:'second',file:'b.log',format:'gatling-text',offsetMs:4},
  ]}));
  const events=[],ctx={signal:t.signal,emit:async e=>events.push(e)};
  const loader=await replayExecutors['external-results-loader'].create({scenarioId:'s1',projectDir:dir,
    scenario:{'data-file':'index.json','data-format':'manifest-v1','gatling-groups':'transactions'}},ctx);
  while(!await loader.check(ctx)) t.signal.throwIfAborted();
  assert.deepEqual(events.map(e=>[e.workerId,e.timestampMs,e.elapsedMs,e.sampleKind]),[
    ['second',1034,14,'transaction'],['first',1797203334080,117,'transaction'],['first',1797203334085,4,'transaction'],
  ]);
});
