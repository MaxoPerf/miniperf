// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ResultWatermarks, resultPartition} from '../dist/result-watermarks.js';
import {LdjsonWriter} from '../dist/ldjson.js';

const live = {executor:'k6', scenarioId:'live', policy:'stream'};
const final = {executor:'mocha', scenarioId:'suite', policy:'final'};
const partition = resultPartition(live.executor, live.scenarioId);

test('live event-time and monotonic idle progress never outrun final or shared readers', () => {
  const sources = new ResultWatermarks([live, final]);
  sources.observe(partition, 10999, 150);
  assert.equal(sources.cutoff(partition, 160, 2000), 8000);
  assert.equal(sources.globalCutoff(5150, 2000), -Infinity);
  assert.equal(sources.cutoff(partition, 5150, 2000), 11000);
  sources.complete(1);
  assert.equal(sources.globalCutoff(5150, 2000), 11000);
  const shared = new ResultWatermarks([live, {...live}]);
  shared.observe(partition, 10999, 150);
  shared.complete(0);
  assert.equal(shared.cutoff(partition, 6000, 2000), -Infinity);
  shared.complete(1);
  assert.equal(shared.cutoff(partition, 6000, 2000), Infinity);
});

test('wire rows stream independently while criteria wait for every reader of that second', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'watermarks-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const closed = [];
  const writer = await LdjsonWriter.create({directory, sources:[live, final], flushIntervalMs:10, allowedLatenessMs:1000, onClosedSecond:time => closed.push(time)});
  t.after(() => writer.finalize());
  const sample = (source, time, duration) => ({timestampMs:time, scenarioId:source.scenarioId, scenarioRef:source.scenarioId, executor:source.executor, label:'request', sampleKind:'transaction', outcome:'passed', elapsedMs:duration});
  const rows = async () => (await readFile(writer.kpiPath, 'utf8')).split('\n').filter(Boolean).map(JSON.parse);
  await writer.add(sample(live, 1500, 10));
  await writer.add(sample(live, 5000, 20));
  for (let n=0; n<100 && !(await rows()).length; n++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual((await rows()).filter(r => r.label==='COMBINED' && r.outcome==='all').map(r => [r.timestamp,r.count]), [[1,1]]);
  assert.deepEqual(closed, []);
  // An older event from the already-emitted live reader uses its next eligible second.
  assert.equal(await writer.add(sample(live, 1100, 15)), 2100);
  // A different reader retains its original second even after live wire publication.
  assert.equal(await writer.add(sample(final, 1150, 900)), 1150);
  writer.completeSource(1);
  writer.completeSource(0);
  await writer.finalize();
  assert.deepEqual(closed, [1000,2000,5000]);
  const all = (await rows()).filter(r => r.label==='COMBINED' && r.outcome==='all');
  assert.deepEqual(all.map(r => [r.executor,r.timestamp,r.count]).sort(), [['k6',1,1],['k6',2,1],['k6',5,1],['mocha',1,1]]);
});
