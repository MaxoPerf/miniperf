// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { importRobot } from '../dist/executors/import-robot.js';
import { readRobotCases } from '../dist/executors/functional/robot-results.js';
import { caseEvents } from '../dist/executors/functional/readers.js';

// Captured from Robot Framework 7.2.2 with --loglevel DEBUG in UTC.
// Only the temporary directory prefix on the source path was removed.
const report = `<?xml version="1.0" encoding="UTF-8"?>
<robot generator="Robot 7.2.2 (Python 3.12.13 on linux)" generated="2026-12-13T23:24:48.787781" rpa="false" schemaversion="5">
<suite id="s1" name="Books" source="books.robot">
<test id="s1-t1" name="Browse" line="2">
<kw name="No Operation" owner="BuiltIn">
<doc>Does absolutely nothing.</doc>
<status status="PASS" start="2026-12-13T23:24:48.818565" elapsed="0.000165"/>
</kw>
<status status="PASS" start="2026-12-13T23:24:48.817982" elapsed="0.000873"/>
</test>
<test id="s1-t2" name="Assertion" line="4">
<kw name="Should Be Equal" owner="BuiltIn">
<msg time="2026-12-13T23:24:48.819333" level="DEBUG">Argument types are:
&lt;class 'str'&gt;
&lt;class 'str'&gt;</msg>
<msg time="2026-12-13T23:24:48.819460" level="FAIL">actual != expected</msg>
<msg time="2026-12-13T23:24:48.819653" level="DEBUG">Traceback (most recent call last):
  None
AssertionError: actual != expected</msg>
<arg>actual</arg>
<arg>expected</arg>
<doc>Fails if the given objects are unequal.</doc>
<status status="FAIL" start="2026-12-13T23:24:48.819205" elapsed="0.000479">actual != expected</status>
</kw>
<kw name="Log" owner="BuiltIn">
<arg>never</arg>
<doc>Logs the given message with the given level.</doc>
<status status="NOT RUN" start="2026-12-13T23:24:48.819795" elapsed="0.000027"/>
</kw>
<status status="FAIL" start="2026-12-13T23:24:48.818949" elapsed="0.001007">actual != expected</status>
</test>
<test id="s1-t3" name="Skip" line="7">
<kw name="Skip" owner="BuiltIn">
<msg time="2026-12-13T23:24:48.820321" level="SKIP">ignored</msg>
<msg time="2026-12-13T23:24:48.820407" level="DEBUG">Traceback (most recent call last):
  None
robot.api.exceptions.SkipExecution: ignored</msg>
<arg>ignored</arg>
<doc>Skips the rest of the current test.</doc>
<status status="SKIP" start="2026-12-13T23:24:48.820191" elapsed="0.000236">ignored</status>
</kw>
<status status="SKIP" start="2026-12-13T23:24:48.820038" elapsed="0.000524">ignored</status>
</test>
<status status="FAIL" start="2026-12-13T23:24:48.788668" elapsed="0.032116"/>
</suite>
<statistics>
<total>
<stat pass="1" fail="1" skip="1">All Tests</stat>
</total>
<tag>
</tag>
<suite>
<stat name="Books" id="s1" pass="1" fail="1" skip="1">Books</stat>
</suite>
</statistics>
<errors>
</errors>
</robot>`;
const read = text => [...importRobot(Buffer.from(text), 's', 'books')];
function zone(t, name) {
  const previous = process.env.TZ;
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  if (name === undefined) delete process.env.TZ;
  else process.env.TZ = name;
}

test('native output.xml keeps observed case and keyword clocks, verdicts and unexecuted metadata', t => {
  zone(t, 'UTC');
  const events = read(report);
  const cases = events.filter(e => e.kind === 'functional-case');
  assert.deepEqual(cases.map(e => e.status), ['passed', 'failed', 'skipped']);
  assert.deepEqual(cases[1].steps.map(s => s.status), ['failed', 'not-run']);
  assert.deepEqual(events.filter(e => e.sampleKind === 'transaction').map(e => e.outcome), ['passed','failed_assertion']);
  assert.deepEqual(events.filter(e => e.sampleKind === 'step').map(e => [e.stepLabel,e.outcome]), [
    ['No Operation','passed'], ['Should Be Equal','failed_assertion'],
  ]);
  assert.equal(events[0].timestampMs, Date.parse('2026-12-13T23:24:48.817Z'));
  assert.equal(events[2].timestampMs, Date.parse('2026-12-13T23:24:48.818Z'));
  assert.equal(events[2].elapsedMs, 0.165);
  assert.ok(events.every(e => e.executor === 'robot' && e.scenarioId === 's' && e.scenarioRef === 'books'));
  assert.ok(events.every(e => e.timestampSource === (e.sampleKind === 'step' ? 'keyword' : 'case')));
  assert.ok(events.every(e => e.timestampZone === 'UTC' && e.evidenceAvailability === 'unavailable' && e.responseCode === undefined));
});

function minimal(start) {
  return `<robot schemaversion="5"><suite name="Books"><test name="Browse">
    <kw name="No time"><status status="PASS"/></kw>
    <status status="PASS" start="${start}"/></test></suite></robot>`;
}

test('unzoned inputs require an explicit valid TZ, gaps and folds require a source offset', t => {
  zone(t, undefined);
  assert.throws(() => read(report), /TZ/);
  const direct = [...importRobot(Buffer.from(minimal('2026-03-08T02:30:00+01:00')), 's')];
  assert.equal(direct.length, 2);
  assert.ok(direct.every(e => e.timestampMs === Date.parse('2026-03-08T01:30:00Z') && e.elapsedMs === null));
  assert.equal(direct[0].steps[0].timestampMs, undefined);
  assert.equal('scenarioRef' in direct[0], false);
  process.env.TZ = 'Invalid/Nonexistent';
  assert.throws(() => read(report), /TZ/);
  process.env.TZ = 'America/New_York';
  assert.throws(() => read(minimal('2026-03-08T02:30:00')), /ambiguous|nonexistent/i);
  assert.throws(() => read(minimal('2026-11-01T01:30:00')), /ambiguous|nonexistent/i);
  assert.equal(read(minimal('2026-03-08T03:30:00'))[0].timestampMs, Date.parse('2026-03-08T07:30:00Z'));
});

test('legacy native output preserves start/end precision and unknown failures', t => {
  zone(t, 'UTC');
  const [sample, result] = read(`<robot schemaversion="4"><suite name="Books"><test name="Read">
    <status status="FAIL" starttime="20261213 23:24:49.016" endtime="20261213 23:24:49.017">Failure</status>
    </test></suite></robot>`);
  assert.equal(sample.elapsedMs, 1);
  assert.equal(result.kind, 'replay-unclassified');
  assert.equal(result.failureObserved, true);
});

test('redacts private data in nested keyword metadata as well as result events', t => {
  zone(t, 'UTC');
  const events = read(report.replace('name="Books"', 'name="somebody@example.com"')
    .replace('name="Should Be Equal"', 'name="secret=hidden"')
    .replaceAll('actual != expected', 'token=hidden').replace('books.robot', '../../hidden'));
  assert.doesNotMatch(JSON.stringify(events), /hidden|somebody@example.com/);
  assert.equal(events.find(e => e.sampleKind === 'step' && e.outcome === 'failed_assertion').timestampSource, 'keyword');
});

test('incomplete, unsafe and inconsistent XML fails before any event escapes', t => {
  zone(t, 'UTC');
  for (const bad of [
    '', Buffer.from([255]), report.slice(0,-2), report + '<robot/>',
    '<!DOCTYPE robot [<!ENTITY x SYSTEM "file:///hidden">]>' + report,
    report.replace('schemaversion="5"', 'schemaversion="99"'),
    report.replace('id="s1-t2"', 'id="s1-t1"'),
    report.replace('2026-12-13T23:24:48.820038','2026-02-31T23:24:48.820038'),
    report.replace('start="2026-12-13T23:24:48.820038"', ''),
    report.replace('elapsed="0.000524"', 'elapsed="Infinity"'),
    report.replace('elapsed="0.000165"', 'elapsed="0x1"'),
    report.replace('pass="1"', 'pass="2"'), report.replace('fail="1"', 'fail="0"'),
    report.replace('</test>', '<status status="PASS"/></test>'),
    report.replace('<errors>', '<errors><msg level="ERROR">hidden</msg>'),
    report.replace('status="NOT RUN"', 'status="MAYBE"'),
  ]) assert.throws(() => importRobot(Buffer.from(bad),'s').next(), e => /Robot/.test(e.message) && !e.message.includes('hidden'));
});

const binary = process.env.MINIPERF_TEST_ROBOT;
// feature: executors/robot
test('real Robot schema 4 and 5 files agree with the live reader after the suite has gone', {
  timeout: 30000, skip: !binary && 'Requires Robot Framework',
}, async t => {
  zone(t, 'UTC');
  const cwd = await mkdtemp(join(tmpdir(), 'robot-import-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  await writeFile(join(cwd, 'books.robot'), `*** Test Cases ***
Browse
    No Operation
Assertion
    Should Be Equal    actual    expected
    Log    never
Skip
    Skip    ignored
`);
  const reports = [];
  for (const mode of [[], ['--legacyoutput']]) {
    const run = await promisify(execFile)(binary, ['--loglevel','DEBUG','--log','NONE','--report','NONE', ...mode,'books.robot'], {cwd, signal:t.signal})
      .then(() => 0, e => e.code);
    assert.equal(run, 1);
    reports.push(await readFile(join(cwd, 'output.xml'), 'utf8'));
  }
  await rm(join(cwd, 'books.robot'));
  const shape = e => [e.kind,e.label,e.stepLabel,e.status,e.outcome,e.timestampMs,e.elapsedMs];
  for (const xml of reports) {
    const live = caseEvents(readRobotCases(xml), {scenarioId:'s',scenarioRef:'books',executor:'robot'});
    assert.deepEqual(read(xml).map(shape), live.map(shape));
  }
});
