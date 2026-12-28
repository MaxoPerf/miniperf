// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGatling395 } from '../dist/executors/classic/gatling-legacy.js';
import { createReplayReader, countsUnmeasuredReplayConnect } from '../dist/executors/replay.js';

const log = [
  'RUN\torders.Check\tcheck\t900\t\t3.9.5',
  'USER\torders\tSTART\t900',
  'REQUEST\tshop,cart\topen\t1000\t1014\tOK',
  'REQUEST\tshop,cart\tpay\t1020\t1028\tKO\tstatus found 503',
  'GROUP\tshop,cart\t1000\t1028\t22\tKO',
  'GROUP\tshop\t1000\t1028\t22\tKO',
  'REQUEST\t\topen\t1030\t1040\tOK',
  'USER\torders\tEND\t1040',
].join('\n');

test('auto-detected Gatling text counts every native request once and ignores group summaries', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gatling-text-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'simulation.log');
  await writeFile(file, log);
  const events = [];
  const reader = createReplayReader({ scenarioId: 'orders', 'data-file': file }, true);
  await reader.poll({ signal: t.signal, emit: async row => events.push(row) }, true);
  const native = parseGatling395(Buffer.from(log));
  assert.equal(events.length, 3);
  assert.deepEqual(events.map(({ label, groups, timestampMs, elapsedMs, outcome }) =>
    ({ label, groups, timestampMs, elapsedMs, passed: outcome === 'passed' })),
  native.map(({ message, users, ...row }) => row));
  assert.ok(events.every(e => e.sampleKind === 'transaction' && countsUnmeasuredReplayConnect(e)));
  assert.equal(events[1].failureObserved, true);
  assert.equal(events[1].responseCode, '503');
  assert.equal(events[1].outcome, 'failed_error_code');
});

test('completed Gatling text preserves the pre-3.4 user column offset and redacts group names', async t => {
  const events = [];
  const reader = createReplayReader({ scenarioId: 'orders', 'data-file': 'simulation.log', 'data-format': 'gatling-text' });
  const legacy = 'RUN\tfixture\t3.3.1\nREQUEST\t4\tshop,token=private-value\topen\t1000\t1014\tOK';
  await reader.completed(Buffer.from(legacy), { signal: t.signal, emit: async row => events.push(row) });
  assert.equal(events.length, 1);
  assert.equal(events[0].label, 'open');
  assert.equal(events[0].groups[0], 'shop');
  assert.equal(events[0].groups.length, 2);
  assert.doesNotMatch(JSON.stringify(events), /private-value/);
});

test('malformed grouped requests cannot vanish during completed replay', async t => {
  for (const bad of ['cart\topen\t1000\t999\tOK', 'cart\topen\t1000\t1001\t?']) {
    const reader = createReplayReader({ scenarioId: 'orders', 'data-file': 'simulation.log' });
    await assert.rejects(reader.completed(Buffer.from('RUN\tfixture\t3.9.5\nREQUEST\t' + bad),
      { signal: t.signal, emit: async () => assert.fail('Unexpected sample') }), /Gatling/);
  }
});

// feature: workloadKeys/gatling-groups
test('transaction mode uses outer cumulative time, deduplicates child failures and preserves direct requests', async t => {
  const events = [];
  const reader = createReplayReader({
    scenarioId: 'orders', 'data-file': 'simulation.log', 'gatling-groups': 'transactions',
    scenario: { 'gatling-groups': 'requests' },
  }, true);
  const extended = log.replace('GROUP\tshop,cart', [
    'REQUEST\tshop,cart\tpay\t1024\t1028\tKO\tstatus found 503',
    'REQUEST\tshop,cart\tpay\t1025\t1027\tKO\tinvalid token=private-detail',
    'GROUP\tshop,cart',
  ].join('\n')) + '\nGROUP\tFailed to build request password=private-error\t1041';
  await reader.completed(Buffer.from(extended), { signal:t.signal, emit: async row => events.push(row) });
  assert.deepEqual(events.map(e => [e.label,e.timestampMs,e.elapsedMs,e.kind]), [
    ['shop',1028,22,'observation'],['open',1040,10,'observation'],['[empty]',1041,0,'observation'],
  ]);
  assert.equal(events[0].error.message.match(/status found 503/g).length,1);
  assert.match(events[0].error.message,/invalid token/);
  assert.equal(events[0].responseCode,undefined);
  assert.equal(events[2].failureObserved,true);
  assert.equal(events[2].error.code,'N/A');
  assert.doesNotMatch(JSON.stringify(events),/private-/);
  assert.ok(events.every(e=>e.sampleKind==='transaction' && countsUnmeasuredReplayConnect(e)));
  assert.deepEqual(parseGatling395(Buffer.from(log),'transactions').map(e=>[e.label,e.elapsedMs]),[['shop',22],['open',10]]);
});

test('legacy groups survive split polls and repeated names discard prior errors', async t => {
  const {appendFile} = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'gatling-groups-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const file=join(dir,'simulation.log');
  const reader=createReplayReader({ scenarioId:'a', 'data-file':file, scenario:{gatlingGroups:'transactions'} });
  const events=[], ctx={signal:t.signal,emit:async e=>events.push(e)};
  await writeFile(file,'RUN\tfixture\t3.3.1\nREQUEST\t7\tcart\tpay\t20\t24\tKO\tdeclined\nGROUP\t7\tca');
  await reader.poll(ctx);
  assert.equal(events.length,0);
  await appendFile(file,'rt\t20\t30\t4\tKO\nGROUP\t7\tcart\t31\t40\t9\tOK');
  await reader.poll(ctx,true);
  assert.deepEqual(events.map(e=>[e.label,e.elapsedMs,e.error?.message]),[['cart',4,'declined'],['cart',9,undefined]]);
});

test('invalid or incomplete transactions cannot silently discard measurements', async t => {
  const config={scenarioId:'a','data-file':'simulation.log'};
  assert.throws(()=>createReplayReader({...config,scenario:{gatlingGroups:'bad'}}),/gatling-groups/);
  for(const record of [
    'GROUP\tbad', 'GROUP\tbad\t-1', 'GROUP\tshop\t3\t2\t1\tOK', 'GROUP\tshop\t1\t2\t-1\tKO',
    'GROUP\tshop\t1\t2\t1\t?', 'REQUEST\tshop\topen\t1\t2\tOK',
  ]) {
    const reader=createReplayReader({...config,'gatling-groups':'transactions'});
    await assert.rejects(reader.completed(Buffer.from('RUN\ttest\t3.9.5\n'+record),
      {signal:t.signal,emit:async()=>assert.fail('unexpected row')}),/Gatling/);
  }
});

test('a timed stop inside a group omits a group without failures and counts a group with a failed request', () => {
  const partial = log + '\nREQUEST\tshop\topen\t1041\t1044\t';
  assert.equal(parseGatling395(Buffer.from(partial+'OK'),'transactions').length,2);
  // One failed request decides the group: it counts as failed, up to its last request.
  const rows=parseGatling395(Buffer.from(partial+'OK\nREQUEST\tshop\tpay\t1050\t1060\tKO\tmissing'),'transactions');
  assert.deepEqual(rows.slice(2).map(row=>[row.label,row.timestampMs,row.elapsedMs,row.passed,row.message]),[['shop',1060,19,false,'missing']]);
  assert.throws(()=>parseGatling395(Buffer.from('RUN\ttest\tcheck\t900\t\t3.9.5\nREQUEST\tshop\topen\t1\t2\tOK'),'transactions'),/Incomplete Gatling group/);
});

test('a replayed log that stops inside a failed group reports the failed transaction once', async t => {
  const reader=createReplayReader({scenarioId:'a','data-file':'simulation.log','gatling-groups':'transactions'});
  const events=[];
  await reader.completed(Buffer.from('RUN\ttest\t3.9.5\nREQUEST\tshop\topen\t10\t14\tKO\tdeclined'),{signal:t.signal,emit:async e=>events.push(e)});
  assert.deepEqual(events.map(e=>[e.label,e.elapsedMs,e.error?.message]),[['shop',4,'declined']]);
});
