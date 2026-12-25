// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readTrxCases, caseEvents } from '../dist/executors/functional/readers.js';
import { importFunctional } from '../dist/executors/import-functional.js';

const importTrx = (data, scenarioId, scenarioRef) => importFunctional(data, scenarioId, scenarioRef, 'trx');

// NUnit Adapter 5.0.0.0, .NET 8, VSTest TRX. Shortened to the result and
// definition records, with the originating machine and paths removed.
const fixture = `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<TestRun id="7fadafa8-42cc-4526-90dd-40b84ff20fd9" xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
  <Results>
    <UnitTestResult executionId="46979a19-0fff-450d-b637-19e1e85933e4" testId="7a152164-cd5e-541a-f1b7-1f617f4fb434" testName="Pass" duration="00:00:00.0003450" startTime="2026-12-11T01:00:59.8236548+00:00" endTime="2026-12-11T01:00:59.8240007+00:00" outcome="Passed" />
    <UnitTestResult executionId="4d2d9266-d9bc-4f94-912f-dea100fbc8d5" testId="9318bce7-1549-f041-a6b1-f629255ca346" testName="Fail" duration="00:00:00.1085610" startTime="2026-12-11T01:00:59.7111040+00:00" endTime="2026-12-11T01:00:59.8195913+00:00" outcome="Failed">
      <Output><ErrorInfo><Message>oops</Message><StackTrace>at Tests.Fail() in Tests.cs:line 1</StackTrace></ErrorInfo></Output>
    </UnitTestResult>
  </Results>
  <TestDefinitions>
    <UnitTest name="Pass" id="7a152164-cd5e-541a-f1b7-1f617f4fb434">
      <TestMethod adapterTypeName="executor://nunit3testexecutor/" className="Tests" name="Pass" />
    </UnitTest>
    <UnitTest name="Fail" id="9318bce7-1549-f041-a6b1-f629255ca346">
      <TestMethod adapterTypeName="executor://nunit3testexecutor/" className="Tests" name="Fail" />
    </UnitTest>
  </TestDefinitions>
  <ResultSummary outcome="Failed"><Counters total="2" executed="2" passed="1" failed="1" /></ResultSummary>
</TestRun>`;

const identity = { scenarioId: 'results', scenarioRef: 'orders', executor: 'external-results-loader' };
const report = contents => `<TestRun><Results>${contents}</Results></TestRun>`;
const start = 'startTime="2025-03-10T01:30:45.1234567-08:00"';
const row = `<UnitTestResult testName="one" ${start} outcome="Passed"/>`;
const read = text => [...importTrx(Buffer.from(text), 'results', 'orders')];

test('TRX import has native functional/KPI parity and preserves recorded sub-millisecond timing', () => {
  const events = read(fixture);
  assert.deepEqual(events, caseEvents(readTrxCases(fixture), identity).map(event => ({
    ...event, timestampSource: 'case', evidenceAvailability: 'unavailable',
  })));
  assert.deepEqual(events.map(event => [event.label, event.kind]), [
    ['Tests::Pass', 'functional-case'], ['Tests::Pass', 'observation'],
    ['Tests::Fail', 'functional-case'], ['Tests::Fail', 'replay-unclassified'],
  ]);
  assert.equal(events[0].timestampMs, Date.parse('2026-12-11T01:00:59.823Z'));
  assert.ok(Math.abs(events[0].elapsedMs - 0.345) < 1e-10);
  assert.equal(events[2].status, 'failed');
  assert.equal(events[3].failureObserved, true);
});

test('TRX distinguishes absent and zero durations, skips and failed assertions, and redacts all text', () => {
  const xml = report(row +
    `<UnitTestResult testName="skip" ${start} outcome="NotExecuted" duration="00:00:00"/>` +
    `<UnitTestResult testName="case token=private-label" ${start} outcome="Failed">
      <Output><ErrorInfo><Message>Assert.Equal() Failure: password=private-assertion</Message>
      <StackTrace>at Tests.Fail() Authorization: Bearer private-token</StackTrace></ErrorInfo>
      <StdOut>private-output</StdOut></Output></UnitTestResult>`);
  const events = [...importTrx(Buffer.from(xml), 'orders')];
  assert.ok(events.every(event => !Object.hasOwn(event, 'scenarioRef')));
  assert.equal(events.length, 5);
  assert.equal(events[0].timestamp, Date.parse('2025-03-10T09:30:45.123Z'));
  assert.equal(events[0].elapsedMs, null);
  assert.equal(events[2].elapsedMs, 0);
  assert.equal(events[2].status, 'skipped');
  assert.equal(events[4].outcome, 'failed_assertion');
  assert.match(events[4].error.message, /Assert.Equal/);
  assert.ok(!JSON.stringify(events).includes('private-'));
});

test('TRX rejects invalid final records before emitting any events, without reading entities or exposing input', () => {
  for (const bad of [
    '', '<TestRun/>', report(''), report('<TestResult/>'), fixture.slice(0, -10),
    fixture.replace('total="2"', 'total="3"'), report(row + '<TestResult/>'),
    report(row.replace('/>', ' executionId="reused"/>').repeat(2)),
    '<!DOCTYPE TestRun [<!ENTITY x SYSTEM "file:///private-secret">]>' + report(row),
    report(row).replace('<TestRun>', '<TestRun xmlns="urn:unsupported">'),
    report(row + row.replace(start, '')), report(row.replace(start, 'startTime="2025-02-31T02:03:04Z"')),
    report(row.replace(start, 'startTime="2025-02-01T04:05:06"')),
    report(row.replace(start, 'startTime="private-secret"')),
    report(row.replace('outcome="Passed"', '')), report(row.replace('Passed', 'private-secret')),
    report(row.replace('one', ' ')), report(row.replace('/>', ' duration="00:60:01"/>')),
    report(row.replace('/>', ' duration="9999999999999999:00:00"/>')),
    report(row.replace('/>', '><InnerResults>' + row + '</InnerResults></UnitTestResult>')),
    Buffer.from([0xff, 0xfe, 0x80]), Buffer.alloc(16 * 1024 * 1024 + 1),
  ]) {
    const iterator = importTrx(Buffer.from(bad), 'results');
    assert.throws(() => iterator.next(), error => /TRX/.test(error.message) && !error.message.includes('private-secret'));
  }
});

test('the reason of every failed case is kept, and an NUnit 3 comparison counts as an assertion', () => {
  const failed = message => caseEvents(readTrxCases(fixture.replace('oops', message)), identity)
    .find(event => event.sampleKind === 'transaction' && event.label === 'Tests::Fail');
  assert.deepEqual(failed('System.InvalidOperationException : no stock').error, {code: '', message: 'System.InvalidOperationException : no stock'});
  assert.equal(failed('System.InvalidOperationException : no stock').outcome, 'unclassified');
  const compared = failed('  Expected: 2\n  But was:  1');
  assert.equal(compared.outcome, 'failed_assertion');
  assert.match(compared.error.message, /Expected: 2/);
});
