// tier: integration
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { functionalExecutors } from '../dist/executors/functional.js';
import { readRobotCases } from '../dist/executors/functional/robot-results.js';
import { caseEvents } from '../dist/executors/functional/readers.js';
import { importRobot } from '../dist/executors/import-robot.js';

test('Robot exposes the first failure line and a separate sanitized trace after matching the full assertion', () => {
  const details = 'wrong cart\napi-key: private-value\nexpected another title';
  const status = '<status status="FAIL" start="2026-03-01T04:05:06.789Z" elapsed="0.001">'+details+'</status>';
  const xml = '<robot><suite name="Book"><test name="Checkout"><kw name="Fail"><msg level="FAIL">'+details+
    '</msg><msg level="DEBUG">Traceback (most recent call last):\nAssertionError: '+details+'</msg>'+status+
    '</kw>'+status+'</test></suite></robot>';
  for (const events of [caseEvents(readRobotCases(xml), {scenarioId:'s',executor:'robot'}),
    [...importRobot(Buffer.from(xml),'s')]]) {
    const [sample,tx] = events;
    assert.equal(sample.message, 'wrong cart');
    assert.match(sample.stacktrace, /^wrong cart\n.*\nexpected another title$/);
    assert.doesNotMatch(JSON.stringify(events), /private-value/);
    assert.equal(tx.outcome, 'failed_assertion');
    assert.equal(tx.error.message, 'wrong cart');
    assert.equal(tx.timestampMs, Date.parse('2026-03-01T04:05:06.789Z'));
    assert.equal(tx.elapsedMs, 1);
  }
  assert.equal(readRobotCases(xml.replaceAll(details,'short'))[0].stacktrace, undefined);
});

const command = process.env.MINIPERF_TEST_ROBOT;
const native = {skip:!command, timeout:35000};
async function fixture(t, source) {
  const dir = await mkdtemp(join(tmpdir(),'robot-live-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'cases.robot'),source);
  const events = [];
  const ctx = { signal:t.signal, reportFailure(){}, async emit(event) {
    events.push(event);
    if (event.kind === 'functional-case' && event.status === 'skipped') await writeFile(join(dir,'released'),'ok');
  }};
  const task = await functionalExecutors.robot.create({
    scenario:{script:'cases.robot'}, scenarioName:'cart', projectDir:dir, settings:{iterations:2},
    moduleSettings:{command,cmdline:'--output=NONE --log=NONE'},
  },ctx);
  async function run({ stopWhen } = {}) {
    try {
      await task.prepare(ctx);
      await task.startup(ctx);
      if (stopWhen) {
        // Leave completed cases queued until the shutdown drain.
        while (!await stat(join(dir, stopWhen)).catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        })) await sleep(20,undefined,{signal:t.signal});
        return;
      }
      while (!await task.check(ctx)) await sleep(20,undefined,{signal:t.signal});
    } finally {
      await task.shutdown(ctx);
      await task.postProcess(ctx);
    }
  }
  return {run,events};
}

test('native Robot publishes completed cases before a later case finishes without duplicate iteration results', native, async t => {
  // A later case waits on publication of an earlier one.
  const {run,events}=await fixture(t, `*** Settings ***
Library    OperatingSystem

*** Test Cases ***
Assertion
    Fail    wrong cart\\nexpected another title
Skipped
    Skip    disabled
Released by MiniPerf
    Wait Until Created    released    5s
    Remove File    released
`);
  await run();
  const cases=events.filter(e=>e.kind==='functional-case');
  const expected=[['Cases::Assertion','failed'],['Cases::Skipped','skipped'],['Cases::Released by MiniPerf','passed']];
  assert.deepEqual(cases.map(row=>[row.label,row.status]), [...expected,...expected]);
  assert.equal(cases[0].message,'wrong cart');
  assert.equal(cases[0].stacktrace,'wrong cart\nexpected another title');
  assert.equal(cases[1].message,'disabled');
  const tx=events.filter(e=>e.sampleKind==='transaction');
  assert.deepEqual(tx.map(row=>row.outcome),['failed_assertion','passed','failed_assertion','passed']);
  assert.equal(events.filter(e=>e.sampleKind==='step' && e.stepLabel==='Wait Until Created').length,2);
});

test('a process exit mid-suite retains only tests that already ended and fails the run', native, async t => {
  const {run,events}=await fixture(t, `*** Test Cases ***
Completed
    No Operation
Interrupted
    Evaluate    os._exit(0)    modules=os
`);
  await assert.rejects(run(), /without completing the suite loop/);
  assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>e.label),['Cases::Completed']);
  assert.deepEqual(events.filter(e=>e.sampleKind==='transaction').map(e=>e.outcome),['passed']);
});

test('native Robot shutdown drains only cases completed before cancellation', native, async t => {
  const {run,events} = await fixture(t, `*** Settings ***
Library    OperatingSystem

*** Test Cases ***
Completed
    No Operation
Failed
    Fail    Execution terminated by signal
Interrupted
    Create File    started
    Sleep    60s
Never started
    Fail    must not be reported
`);
  await run({stopWhen:'started'});
  assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>[e.label,e.status,e.message]),[
    ['Cases::Completed','passed',undefined],
    ['Cases::Failed','failed','Execution terminated by signal'],
  ]);
  assert.deepEqual(events.filter(e=>e.sampleKind==='transaction').map(e=>e.outcome),['passed','failed_assertion']);
  assert.deepEqual(events.filter(e=>e.sampleKind==='step').map(e=>e.stepLabel),['No Operation','Fail']);
});
