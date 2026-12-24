// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseFunctionalReport} from '../dist/executors/functional/readers.js';
// feature: executors/playwright
test('native XML and Playwright JSON share case and observation semantics', () => {
  const identity = {scenarioId:'s',scenarioRef:'suite',executor:'pytest'};
  const xml = '<testsuites><testsuite timestamp="2026-01-01T00:00:00Z"><testcase classname="m" name="pass" time="0.125"/><testcase classname="m" name="bad" time="0.1"><failure message="assert"/></testcase><testcase classname="m" name="skip" time="0"><skipped/></testcase></testsuite></testsuites>';
  const events = parseFunctionalReport('junit-xml',xml,identity);
  assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>e.status),['passed','failed','skipped']);
  assert.equal(events.find(e=>e.kind==='observation').elapsedMs,125);
  assert.equal(events.filter(e=>e.kind==='observation').length,2);
  const report={suites:[{specs:[{title:'case',tests:[{results:[{status:'failed',duration:12,startTime:'2026-01-01T00:00:00Z',error:{message:'AssertionError: expected'}}]}]}]}]};
  const pw=parseFunctionalReport('playwright-json',JSON.stringify(report),{...identity,executor:'playwright'});
  assert.equal(pw.find(e=>e.kind==='observation').elapsedMs,12);
  assert.equal(pw.find(e=>e.kind==='functional-case').status,'failed');
  assert.throws(()=>parseFunctionalReport('junit-xml','not xml',identity));
});

test('functional adapters reject unsupported load rather than ignoring it', async () => {
  const {functionalExecutors} = await import('../dist/executors/functional.js');
  const ctx={signal:new AbortController().signal,emit:async()=>{},reportFailure:()=>{}};
  for(const settings of [{iterations:2},{iterations:0},{concurrency:0},{concurrency:1.5},{'hold-for':'30s'},{throughput:5}]) { assert.throws(()=>functionalExecutors.pytest.create({scenario:{script:'test.py'},settings},ctx),/unsupported/i); assert.throws(()=>functionalExecutors.pytest.create({scenario:{script:'test.py'},...settings},ctx),/unsupported/i); }
});

test('generated HTTP scenarios reject unimplemented semantics', async()=>{
 const {functionalExecutors}=await import('../dist/executors/functional.js'); const ctx={signal:new AbortController().signal,emit:async()=>{},reportFailure:()=>{}};
 const instance=await functionalExecutors.apiritif.create({scenario:{requests:['https://example.test/'],'think-time':'5s'}},ctx);
 try{await assert.rejects(instance.prepare(ctx),/unsupported/i);}finally{await instance.postProcess(ctx);}
});

test('generated Selenium rejects unsupported request actions', async()=>{
 const {functionalExecutors}=await import('../dist/executors/functional.js'); const ctx={signal:new AbortController().signal,emit:async()=>{},reportFailure:()=>{}};
 const instance=await functionalExecutors.selenium.create({scenario:{requests:[{url:'https://example.test/',actions:['click']}]}},ctx);
 try{await assert.rejects(instance.prepare(ctx),/Unsupported Selenium/);}finally{await instance.postProcess(ctx);}
 const labeled=await functionalExecutors.selenium.create({scenario:{requests:[{url:'https://example.test/',label:17}]}},ctx);try{await assert.rejects(labeled.prepare(ctx),/Invalid Selenium request label/);}finally{await labeled.postProcess(ctx);}
});
