// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {importFunctional} from '../dist/executors/import-functional.js';
import {parseFunctionalReport} from '../dist/executors/functional/readers.js';

const identity={scenarioId:'run-1',scenarioRef:'cart',executor:'external-results-loader'};
const xml='junit-xml',json='playwright-json';
const read=(data,format)=>[...importFunctional(Buffer.from(data),identity.scenarioId,identity.scenarioRef,format)];
const start='2026-12-13T23:09:10.295234+00:00';

// Recorded with pytest 9 --junitxml and Playwright 1.59 --reporter=json.
// Machine paths and unrelated configuration, source snippets and IDs are omitted.
const pytest=`<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" errors="0" failures="1" skipped="1" tests="3" time="0.023" timestamp="${start}"><testcase classname="test_cart" name="test_pass" time="0.001" /><testcase classname="test_cart" name="test_fail" time="0.001"><failure message="assert 1 == 2">&gt;   def test_fail(): assert 1==2
                     ^^^^^^^^^^^
E   assert 1 == 2

test_cart.py:3: AssertionError</failure></testcase><testcase classname="test_cart" name="test_skip" time="0.000"><skipped type="pytest.skip" message="offline">test_cart.py:4: offline</skipped></testcase></testsuite></testsuites>`;
const playwright=JSON.stringify({suites:[{title:'cart.spec.js',file:'cart.spec.js',specs:[
  {title:'first',tests:[{expectedStatus:'passed',status:'expected',results:[{
    workerIndex:0,status:'passed',duration:8,retry:0,steps:[{title:'verify',duration:4}],
    startTime:'2026-12-13T23:09:12.381Z',attachments:[]}]}]},
  {title:'second',tests:[{expectedStatus:'passed',status:'unexpected',results:[{
    workerIndex:0,status:'failed',duration:6,error:{message:'Error: expect(received).toBe(expected)'},
    startTime:'2026-12-13T23:09:12.416Z',attachments:[{name:'error-context',path:'error-context.md'}]}]}]},
  {title:'third',tests:[{expectedStatus:'skipped',status:'skipped',results:[{
    workerIndex:-1,status:'skipped',duration:0,startTime:'2026-12-13T23:09:12.446Z',attachments:[]}]}]},
]}],errors:[],stats:{expected:1,skipped:1,unexpected:1,flaky:0}});

for(const [format,report] of [[xml,pytest],[json,playwright]])test(format+' import matches live case and sample output',()=>{
  const events=read(report,format);
  assert.deepEqual(events.map(({timestampSource,evidenceAvailability,...event})=>event),
    parseFunctionalReport(format,report,format===xml?identity:{...identity,executor:'playwright'}));
  assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>e.status),['passed','failed','skipped']);
  assert.deepEqual(events.filter(e=>e.sampleKind==='transaction').map(e=>e.outcome),['passed','failed_assertion']);
  assert.ok(events.every(e=>e.evidenceAvailability==='unavailable'));
  assert.ok(events.every(e=>e.timestampSource===(format===xml?'suite':'case')));
  if(format===xml)assert.equal(events[0].timestamp,Date.parse(start));
  else assert.equal(events.find(e=>e.stepLabel==='verify').elapsedMs,4);
});

test('JUnit keeps supplied case timing, nested suite timing, null durations and broken outcomes',()=>{
  const later='2026-12-14T01:03:00+01:00';
  const data=Buffer.from(`<testsuites timestamp="${start}"><testsuite><testsuite>
    <testcase name="first" timestamp="${later}"><error message="setup"/></testcase>
    <testcase name="second" time="0"/></testsuite></testsuite></testsuites>`);
  const events=[...importFunctional(data,'s',undefined,xml)];
  assert.deepEqual(events.map(e=>[e.timestampSource,e.timestampMs,e.elapsedMs]),[
    ['case',Date.parse(later),null],['case',Date.parse(later),null],
    ['suite',Date.parse(start),0],['suite',Date.parse(start),0]]);
  assert.ok(events.every(e=>!Object.hasOwn(e,'scenarioRef')));
  assert.equal(events[1].kind,'replay-unclassified');
  assert.equal(events[1].failureObserved,true);
});

const pw=(result,additional={})=>JSON.stringify({suites:[{specs:[{
  title:'read',tests:[{results:[result]}]}]}],...additional});
const good={status:'passed',startTime:start};
test('Playwright final attempt owns the verdict. Missing duration stays unavailable',()=>{
  const report=JSON.parse(pw(good));
  report.suites[0].specs[0].tests[0].results.unshift({...good,status:'failed',duration:5});
  const events=read(JSON.stringify(report),json);
  assert.equal(events.length,2);
  assert.equal(events[1].elapsedMs,null);
  assert.equal(events[1].outcome,'passed');
});

test('Playwright step duration can be unavailable and measured navigation timings survive',()=>{
  const body=Buffer.from(JSON.stringify({responseCode:'201',connectMs:1,latencyMs:5,bytes:15})).toString('base64');
  const sample=read(pw({...good,steps:[{title:'open'}],attachments:[{name:'miniperf-navigation-metrics',body}]}),json);
  assert.equal(sample[2].elapsedMs,null);
  assert.deepEqual([sample[1].responseCode,sample[1].connectMs,sample[1].latencyMs,sample[1].bytes],['201',1,5,15]);
});

test('remove credentials from every emitted field and ignore referenced evidence paths',()=>{
  const first=read(pytest.replace('test_cart','user@example.org').replace('test_pass','password=hidden')
    .replace('assert 1 == 2','assert token=hidden').replace('AssertionError','AssertionError Bearer hidden'),xml);
  const second=read(pw({...good,status:'failed',error:{message:'AssertionError: Authorization: Bearer hidden',
    stack:'https://user:hidden@example.org/path/hidden'},steps:[{title:'cookie: hidden',duration:1}],
    attachments:[{name:'trace',path:'../../hidden'}]}).replace('read','token=hidden'),json);
  assert.doesNotMatch(JSON.stringify([...first,...second]),/hidden|user@example.org/);
});

test('invalid XML and missing timestamps fail before emitting any case',()=>{
  for(const data of [
    '', '<testsuite/>',pytest.replace('tests="3"','tests="4"'),pytest.slice(0,-1),pytest.replace(start,'not-a-timestamp'),
    pytest.replace(start,'2026-02-31T12:00:00Z'),pytest.replace(start,'2026-02-11T12:00:00'),
    pytest.replace('time="0.001"','time=""'),pytest.replace('time="0.001"','time="-1"'),
    '<!DOCTYPE testsuites [<!ENTITY x SYSTEM "file:///hidden">]>'+pytest,
    '<testsuites><testsuite><testcase name="untimed"/></testsuite></testsuites>',
    Buffer.from([255,254,123,125]),
  ])assert.throws(()=>importFunctional(Buffer.from(data),'s',undefined,xml).next(),/JUnit/);
});

test('invalid Playwright input and suite errors cannot certify success or leak details',()=>{
  for(const data of ['{"hidden":','{}','{"suites":[]}',pw(null),pw({}),pw({status:'passed'}),
    pw(good,{stats:{expected:2,unexpected:0,skipped:0,flaky:0}}),
    pw(good,{stats:{expected:0,unexpected:1,skipped:0,flaky:0}}),
    pw({...good,error:{message:'hidden'}}),pw({...good,status:'invalid'}),pw({...good,duration:'5'}),pw({...good,duration:-1}),
    pw({...good,steps:[{title:'bad',duration:-1}]}),pw(good,{errors:[{message:'hidden'}]}),
    pw({...good,attachments:[{name:'miniperf-navigation-metrics',body:Buffer.from('hidden').toString('base64')}]})]){
    assert.throws(()=>read(data,json),e=>/Playwright/.test(e.message)&&!e.message.includes('hidden'));
  }
  assert.throws(()=>read(Buffer.alloc(16*1024*1024+1),json),/16 MiB/);
});
