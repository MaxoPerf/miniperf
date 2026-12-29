// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LdjsonWriter} from '../dist/ldjson.js';
import {ResultAggregator} from '../dist/results.js';
import {resultPartition} from '../dist/result-watermarks.js';
import {transactionRecordedValue} from '../dist/hdr.js';

// Every expected hash was recorded from the writer that queued every sample.
// The errors of the mixed samples also hold the reasons of failures without a classification.
// The KPI hashes were recorded again when rows began to average latency over the samples that have one and to keep the highest users of a second.
async function setup(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'miniperf-fast-path-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  return LdjsonWriter.create({directory, runnerId:'runner-1', flushIntervalMs:0, ...options});
}
async function readRows(path) {
  return (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
}
const sample = (rest = {}) => ({timestampMs:1000, scenarioId:'scn', scenarioRef:'cart', executor:'fixture', label:'checkout', sampleKind:'transaction', outcome:'passed', elapsedMs:5, ...rest});
const allRows = async writer => (await readRows(writer.kpiPath)).filter(row => row.outcome === 'all');

const labels = ['checkout', 'a\0b', 'a', 'q"uo\'te,|:', '3:abc', 'корзина 🛒 購入'];
const steps = [undefined, '', 'c', 'b\0c', '-', 'вход'];
const pick = (list, n) => list[n % list.length];
function mixed(i, rest = {}) {
  const n = (i * 2654435761) % 4294967296 >>> 8;
  const outcome = pick(['passed', 'passed', 'passed', 'failed_error_code', 'failed_assertion'], n >>> 3);
  const elapsedMs = pick([n % 40, n % 3000, (n % 5000) + 0.5, (n % 70000) / 7, 1001, 2047, 2048, 0], n >>> 5);
  const stepLabel = pick(steps, n >>> 7);
  return {timestampMs:1_000_000 + i * 4 + (n % 1500), scenarioId:pick(['scn', 'scn:1|x'], n >>> 2), scenarioRef:'cart',
    executor:pick(['journey', 'http'], n >>> 4), label:pick(labels, n), sampleKind:pick(['transaction', 'step', 'request'], n >>> 9),
    ...(stepLabel !== undefined && {stepLabel}), outcome, elapsedMs:i % 997 === 0 ? null : elapsedMs,
    ...(n % 3 && {responseCode:pick(['200', '500', 'x,y'], n >>> 11), bytes:n % 900, latencyMs:n % 30, connectMs:n % 7}),
    ...(n % 5 === 0 && {concurrency:n % 20, partitionId:pick(['p0', 'p1'], n >>> 13)}),
    ...(outcome !== 'passed' && n % 2 && {error:{code:'E' + (n % 3), message:'failed https://user:pw@example.test/a?token=1 token=abc'}}),
    ...rest};
}
const detail = i => i % 11 === 0 ? {responseCode:'503', responseMessage:'password=hunter2 ' + (i % 2)} : undefined;

test('mixed samples are saved byte for byte as before', async t => {
  const writer = await setup(t);
  let waiting = [];
  for (let i = 0; i < 50_000; i++) {
    const unclassified = i % 1009 === 0;
    waiting.push(writer.add(mixed(i, unclassified ? {outcome:'unclassified', error:undefined, failureObserved:i % 2 === 0} : {}), detail(i)));
    // Some adds are awaited one by one and some pile up, also behind a flush.
    if (i % 3000 < 100) await waiting.at(-1);
    if (i % 5000 === 4999) { waiting.push(writer.flushBefore(Math.floor((1_000_000 + i * 4 - 3000) / 1000) * 1000)); await Promise.all(waiting); waiting = []; }
  }
  await Promise.all(waiting);
  await writer.finalize();
  assert.deepEqual(writer.streamHashes(), EXPECTED.mixed);
});

test('late reader samples and spilled imports are saved byte for byte as before', async t => {
  const late = await setup(t, {sources:[{executor:'journey', scenarioId:'scn', policy:'reader'}]});
  for (let i = 0; i < 4000; i++) {
    await late.add(mixed(i, {executor:'journey', scenarioId:'scn'}), detail(i));
    if (i % 500 === 499) await late.advanceSource(0, Math.floor((1_000_000 + i * 4) / 1000) * 1000);
  }
  late.completeSource(0);
  await late.finalize();
  assert.deepEqual(late.streamHashes(), EXPECTED.late);

  const spilled = await setup(t, {maxBufferedSamples:500});
  const waiting = [];
  for (let i = 0; i < 4000; i++) waiting.push(spilled.add(mixed(i, {executor:'external-results-loader', timestampMs:1_000_000 + i * 90})));
  await Promise.all(waiting);
  await spilled.finalize();
  assert.deepEqual(spilled.streamHashes(), EXPECTED.spilled);
});

test('labels that a joined key could confuse stay in separate buckets', async t => {
  const pairs = [
    [{label:'a\0b', stepLabel:'c'}, {label:'a', stepLabel:'b\0c'}],
    [{label:'a'}, {label:'a', stepLabel:''}],
    [{label:'a'}, {label:'a', stepLabel:'-'}],
    [{scenarioId:'x1:y', scenarioRef:'z'}, {scenarioId:'x', scenarioRef:'y1:z'}],
    [{label:'l|transaction', stepLabel:'s'}, {label:'l', stepLabel:'transaction|s'}],
  ];
  for (const [first, second] of pairs) {
    const aggregate = new ResultAggregator();
    aggregate.add(sample(first)); aggregate.add(sample(second));
    assert.equal(aggregate.untimedBuckets().length, 2, JSON.stringify([first, second]));
    const writer = await setup(t);
    await writer.add(sample(first)); await writer.add(sample(second));
    await writer.finalize();
    const rows = (await allRows(writer)).filter(row => row.label !== 'COMBINED');
    // Saved rows have no missing step label, so those two buckets are written as one row.
    assert.equal(rows.length, second.stepLabel === '' ? 1 : 2, JSON.stringify([first, second]));
    assert.equal(rows.reduce((sum, row) => sum + row.count, 0), 2);
  }
  assert.notEqual(resultPartition('a","b', 'c'), resultPartition('a', 'b","c'));
  for (let i = 0; i < 3000; i++) assert.equal(resultPartition('e' + (i % 150), 's' + i), JSON.stringify(['e' + (i % 150), 's' + i]));
});

test('different populations never share a COMBINED overlap check', async t => {
  const writer = await setup(t);
  await writer.add(sample({sampleKind:'step', label:'COMBINED', scenarioRef:'r', stepLabel:'fixturestep'}));
  await writer.add(sample({sampleKind:'step', scenarioRef:'rfixturestep'}));
  await writer.finalize();
});

test('a label given to the aggregator replaces only the label', () => {
  const aggregate = new ResultAggregator();
  [sample(), sample()].forEach(aggregate.add.bind(aggregate));
  assert.equal(aggregate.snapshot({label:'checkout'}).count, 2);
});

test('an add made during a flush or a source advance waits for it', async t => {
  for (const flush of [writer => writer.flushBefore(2000), writer => writer.advanceSource(0, 2000)]) {
    const writer = await setup(t, {sources:[{executor:'fixture', scenarioId:'scn', policy:'reader'}]});
    await writer.add(sample());
    const flushed = flush(writer);
    const late = writer.add(sample({elapsedMs:9}));
    const after = writer.add(sample({timestampMs:5000}));
    const [, result] = await Promise.allSettled([flushed, late, after]);
    // flushBefore rejects the late sample; a reader advance moves it to the first open second.
    if (result.status === 'fulfilled') assert.equal(result.value, 2000);
    else assert.match(result.reason.message, /before flushed watermark/);
    await writer.finalize().catch(() => {});
    assert.deepEqual((await allRows(writer)).filter(row => row.timestamp === 1 && row.label === 'checkout').map(row => row.count), [1]);
  }
});

test('an add made during a replay stays behind it', async t => {
  const writer = await setup(t);
  await writer.add(sample());
  writer.holdReplaySecond(1, 'fixture', 'scn');
  const replayed = writer.addReplayRows([], [{timestamp:1, executor:'fixture', scenario_id:'scn', label:'checkout', responseCode:'1', responseMessage:'m', errorType:'error', throughput:1}]);
  const after = writer.add(sample({elapsedMs:9}));
  await Promise.all([replayed, after]);
  await writer.finalize();
  assert.deepEqual((await allRows(writer)).filter(row => row.label === 'checkout').map(row => [row.count, row.sum_rt_ms]), [[1, 5], [1, 9]]);
});

test('an add made while an import spills waits for the spill', async t => {
  const writer = await setup(t, {maxBufferedSamples:2});
  const at = timestampMs => sample({executor:'external-results-loader', timestampMs});
  await writer.add(at(1000)); await writer.add(at(2000));
  const spilling = writer.add(at(100_000));
  // Saved ahead of the spill, this sample would meet the full buffer or a bucket about to be deleted.
  const older = writer.add(sample({timestampMs:1000}));
  await spilling;
  await assert.rejects(older, /before flushed watermark/);
  await assert.rejects(writer.finalize(), /before flushed watermark/);
  assert.deepEqual((await allRows(writer)).filter(row => row.label === 'checkout').map(row => [row.timestamp, row.count]), [[1, 1], [2, 1]]);
});

test('the first failed add rejects every later operation with the same error', async t => {
  const failures = [
    [{}, writer => writer.add(sample({label:''})), /nonempty sample label/],
    [{}, writer => writer.add(sample({elapsedMs:-1})), /elapsedMs/],
    [{maxBufferedSamples:1}, async writer => { await writer.add(sample()); return writer.add(sample()); }, /capacity exceeded/],
    [{}, writer => writer.add(null), /null/],
  ];
  for (const [options, fail, message] of failures) {
    const writer = await setup(t, options);
    const failed = await fail(writer).then(() => assert.fail('accepted'), error => error);
    assert.match(failed.message, message);
    for (const later of [writer.add(sample()), writer.flushBefore(2000), writer.finalize()])
      await assert.rejects(later, error => error === failed);
    await assert.rejects(writer.add(sample()), /Writer is closed/);
  }
});

test('a caller may ignore failed adds and read the error from finalize', async t => {
  const writer = await setup(t);
  // An unhandled rejection here would fail the test, and would end a process that uses the library.
  writer.add(sample({label:''}));
  writer.add(sample());
  await new Promise(setImmediate);
  await assert.rejects(writer.finalize(), /nonempty sample label/);
});

test('a failed disk write rejects the pending and all later samples', async t => {
  const writer = await setup(t);
  await writer.add(sample());
  const broken = Error('disk full');
  writer.kpi.writeFile = async () => { throw broken; };
  const flushed = writer.flushBefore(2000);
  const pending = writer.add(sample({timestampMs:5000}));
  for (const task of [flushed, pending]) await assert.rejects(task, error => error === broken);
  await assert.rejects(writer.add(sample({timestampMs:6000})), error => error === broken);
  await assert.rejects(writer.finalize(), error => error === broken);
});

test('whole and fractional response times round as before', () => {
  const values = [-2, -1.0005, -0, 0, 2047, 2047.9995, 2048, 2049, 1e15, Number.MAX_SAFE_INTEGER];
  for (let i = 0; i < 5000; i++) values.push(i, i + 0.0005, i + 0.5, i / 7);
  assert.ok(Object.is(transactionRecordedValue(-0), 0));
  assert.equal(createHash('sha256').update(values.map(transactionRecordedValue).join()).digest('hex'), EXPECTED.rounding);
});

const EXPECTED = {
  mixed: {kpi:'db3bfcd4d5beaa524209ab9764998ada143e3165787383d570fe3a4d6e90d446',
    error:'ec8f25a0c319c7992ae0f06ed2449239474a75847ddb160a5ceea5ea189be02f',
    untimed:'d6aaf9ab7fe710493670c465eb99898e824c8edcb5af48c98a22be2817d9d4b1'},
  late: {kpi:'83bbdaf160c3978c968d5e2391d937f380053d89331129e452748a7629048232',
    error:'bc695a9b42d8f0fa8b597677e81f4a3dfa5679986ef65c00381dacf59f93d32a',
    untimed:'6431addb9f6e87eb378b6c71df5c590d7afa3d6e86495478358f6574c6e5a4a1'},
  spilled: {kpi:'2940e9f23c74072f89625e143258a5f8451daed2a2dddaadf3c794ae2c9ad384',
    error:'d2c6f0dd854815c41d0413c901e9ba0e08fc84f635addb04632acc7c107d84e0',
    untimed:'551fab48b8a0ed61d0a1f916e8f8c4122b328c4791a5c8cd9528bd9768d6e935'},
  rounding:'ba007b30a4e3c896482fc7b58a0ed4adaa0a5530a5854009f8c83fcc8422aeb3',
};

test('by default a fast run fits in memory, and a long import still writes older seconds to disk', async t => {
  const live = await setup(t);
  for (let i = 0; i < 150_000; i++) await live.add(sample());
  assert.equal((await readFile(live.kpiPath, 'utf8')), '');
  await live.finalize();
  assert.equal((await allRows(live)).find(row => row.label === 'checkout').count, 150_000);

  const long = await setup(t);
  for (let i = 0; i < 150_000; i++) await long.add(sample({executor:'external-results-loader', timestampMs:Math.floor(i / 500) * 1000}));
  assert.ok((await allRows(long)).length > 0, 'older seconds are on disk before the import ends');
  await long.finalize();
  assert.equal((await allRows(long)).filter(row => row.label === 'checkout').reduce((sum, row) => sum + row.count, 0), 150_000);
});

test('an observed failure without a classification keeps its reason, and an unknown verdict has none', async t => {
  const writer = await setup(t), error = {code:'', message:'no stock'};
  await writer.add(sample({outcome:'unclassified', failureObserved:true, error}));
  await writer.add(sample({outcome:'unclassified', error}));
  await writer.finalize();
  assert.deepEqual((await readRows(writer.errorPath)).map(row => [row.label, row.responseMessage, row.errorType, row.sample_count]),
    [['checkout', 'no stock', 'error', 1], ['COMBINED', 'no stock', 'error', 1]]);
});
