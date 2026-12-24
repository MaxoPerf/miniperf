// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dotnetCase, readDotnetCase } from '../dist/executors/functional/dotnet-results.js';
import { caseEvents } from '../dist/executors/functional/readers.js';

const receipt = {
  workerId: 'worker_2', iteration: 3, workerAdmittedAtMs: Date.parse('2026-12-11T13:58:55Z'),
  timestampMs: Date.parse('2026-12-11T13:58:57.091Z'),
};
const nunit = {classname:'Fixture', name:'Check', start:'2026-12-11T13:58:57.0260789Z',
  result:'Failed', label:null, duration:'0.055769', message:'Expected 2', stacktrace:'at Fixture.Check()'};
const project = (callback, executor = 'nunit') => dotnetCase({...receipt, callback}, executor);
const events = (rows, executor) => caseEvents(rows, {scenarioId:'checkout', executor});

test('one NUnit result retains repeated properties in order, timing and diagnostics through replay', () => {
  const properties = [{name:'Category', value:'fast'}, {name:'Category', value:'shop'}];
  const row = project({...nunit, properties});
  assert.deepEqual(row, {...receipt, properties, label:'Fixture::Check', failureKind:'assertion',
    startTimeMs:Date.parse(nunit.start), elapsedMs:55.769,
    status:'failed', message:nunit.message, stacktrace:nunit.stacktrace});
  assert.deepEqual(readDotnetCase(JSON.stringify(row)), row);
  assert.equal(project({...nunit, start:'2026-12-11 14:58:57.026+01:00'}).startTimeMs, row.startTimeMs);
  const output = events([row], 'nunit');
  assert.deepEqual(output.map(e => e.kind), ['functional-case', 'observation']);
  assert.equal(output[1].outcome, 'failed_assertion');
  const error = project({...nunit, label:'Error', duration:'1.2E-05'});
  assert.equal(error.failureKind, 'unknown');
  assert.equal(error.elapsedMs, 0.012);
  assert.equal(events([error], 'nunit')[1].failureObserved, true);
});

test('xUnit terminal callbacks project one case each and no synthetic pass, start or skip duration', () => {
  const fixture = {classname:'Suite', name:'Suite.Fact'};
  const rows = [
    {result:'Passed', duration:0},
    {result:'Failed', duration:0.125, exception:'Xunit.Sdk.EqualException', message:'Expected 2'},
    {result:'Skipped', message:'not on this platform'},
  ].map(data => project({...fixture, ...data}, 'xunit'));
  assert.ok(rows.every(r => r.startTimeMs === null && r.timestampMs === receipt.timestampMs));
  assert.deepEqual(rows.map(r => r.elapsedMs), [0,125,null]);
  const output = events(rows, 'xunit');
  assert.deepEqual(output.filter(e=>e.kind === 'functional-case').map(e=>e.status), ['passed','failed','skipped']);
  assert.deepEqual(output.filter(e=>e.sampleKind === 'transaction').map(e=>e.outcome), ['passed','failed_assertion']);
  assert.equal(output.at(-1).message, 'not on this platform');
  assert.throws(() => project({...fixture, result:'Finished'}, 'xunit'), /\.NET/);
});

test('native diagnostics and property values are sanitized before writing and on untrusted reread', () => {
  const properties = [{name:'api-key',value:'PRIVATE'}, {name:'Note',value:'Bearer PRIVATE'}];
  const row = project({...nunit, name:'Check(password=PRIVATE)', message:'Bearer PRIVATE',
    stacktrace:'at https://user:PRIVATE@example.test/path/PRIVATE?ticket=PRIVATE',properties});
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE/);
  const replay = readDotnetCase(JSON.stringify({...row,properties}));
  assert.doesNotMatch(JSON.stringify(replay), /PRIVATE/);
  assert.equal(replay.properties.length, 2);
});

test('invalid native cases cannot produce unreplayable or coerced measurements', () => {
  for (const patch of [
    {workerId:'worker_2147483648'}, {iteration:2147483648}, {workerAdmittedAtMs:receipt.timestampMs+1},
    {workerAdmittedAtMs:-1}, {timestampMs:253402300800000},
    ...[{name:1},{classname:'  '},{result:null},{start:'2026-12-11T13:58:57'},
      {start:'2026-02-31T12:00:00Z'},{start:'2026-12-11T13:58:58Z'},
      {properties:[{name:'PRIVATE',value:1}]},{message:{PRIVATE:1}},
      ...[' ', '0x10', '1,5', false, -1, [], '9e99'].map(duration=>({duration})),
    ].map(fields=>({callback:{...nunit,...fields}})),
  ]) assert.throws(() => dotnetCase({...receipt,callback:nunit,...patch},'nunit'),
    error => /\.NET/.test(error.message) && !error.message.includes('PRIVATE'), JSON.stringify(patch));
});
