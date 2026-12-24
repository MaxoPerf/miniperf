// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {caseEvents,readJUnitCases,readPlaywrightCases,readTrxCases} from '../dist/executors/functional/readers.js';
import {ResultAggregator} from '../dist/results.js';

const ids=['pytest','playwright','mocha','newman','robot','junit','testng','nunit','xunit','selenium','apiritif','wdio'];
const identity=executor=>({scenarioId:'s',scenarioRef:'suite',executor});
test('all functional executors preserve observed verdict and timing distinctions',()=>{
 for(const executor of ids){
  const cases=[{label:'passed',status:'passed',timestampMs:1000,elapsedMs:0},{label:'assert',status:'failed',failureKind:'assertion',timestampMs:1000,elapsedMs:20},{label:'code',status:'failed',failureKind:'error-code',responseCode:'503',timestampMs:1000,elapsedMs:30},{label:'unknown',status:'broken',failureKind:'unknown',timestampMs:1000,elapsedMs:null}];
  const observations=caseEvents(cases,identity(executor)).filter(x=>x.kind==='observation' || x.kind==='replay-unclassified');
  assert.deepEqual(observations.map(x=>x.outcome),['passed','failed_assertion','failed_error_code','unclassified'],executor);
  assert.equal(observations[0].elapsedMs,0); assert.equal(observations[3].elapsedMs,null); assert.equal(observations[3].failureObserved,true);
  const a=new ResultAggregator();for(const x of observations) x.outcome==='unclassified'?a.addHistorical(x):a.add(x);
  assert.equal(a.snapshot({outcome:'all'}).knownFailures,3); assert.equal(a.snapshot({outcome:'passed'}).count,1); assert.equal(a.snapshot({outcome:'all'}).timingAvailable,false);
  assert.throws(()=>caseEvents([{label:'bad',status:'failed',failureKind:'error-code',timestampMs:1000,elapsedMs:1}],identity(executor)),/code/i);
 }
});
test('native readers distinguish omitted duration and preserve measured zero',()=>{
 const xml='<testsuite><testcase name="zero" time="0"/><testcase name="missing"/></testsuite>';
 assert.deepEqual(readJUnitCases(xml).map(x=>x.elapsedMs),[0,null]);
 const report={suites:[{specs:[{title:'case',tests:[{results:[{status:'passed',steps:[{title:'outer',duration:8,steps:[{title:'inner',duration:3}]}]}]}]}]}]};
 const parsed=readPlaywrightCases(JSON.stringify(report));assert.equal(parsed.cases[0].elapsedMs,null);
 const events=caseEvents(parsed.cases,identity('playwright'));assert.deepEqual(events.filter(x=>x.sampleKind==='step').map(x=>[x.stepLabel,x.elapsedMs]),[['outer',8],['outer > inner',3]]);
 const trx='<TestRun><Results><UnitTestResult testName="zero" duration="00:00:00.000" outcome="Passed"/><UnitTestResult testName="missing" outcome="Passed"/></Results></TestRun>';
 assert.deepEqual(readTrxCases(trx).map(x=>x.elapsedMs),[0,null]);
});

// feature: pluginContributions/executors
test('capability inventory covers exactly the registered functional executors',async()=>{
 const {readFile}=await import('node:fs/promises');const {functionalExecutors}=await import('../dist/executors/functional.js');
 const inventory=JSON.parse(await readFile(new URL('../docs/functional-capabilities.json',import.meta.url),'utf8'));
 assert.deepEqual(inventory.executors.map(x=>x.id).sort(),Object.keys(functionalExecutors).sort());
 for(const row of inventory.executors) assert.ok(row.mode && row.report && row.qualification && row.http_evidence && row.nested_steps);
});

test('native runtime errors do not become fabricated assertions',()=>{
 const xml='<testsuite><testcase name="runtime" time="1"><failure message="RuntimeError: boom">RuntimeError: boom</failure></testcase><testcase name="assertion" time="1"><failure message="assert False">assert False</failure></testcase></testsuite>';
 const events=caseEvents(readJUnitCases(xml),identity('pytest'));
 assert.equal(events.find(x=>x.label==='runtime' && x.kind==='replay-unclassified')?.failureObserved,true);
 assert.equal(events.find(x=>x.label==='assertion' && x.kind==='observation')?.outcome,'failed_assertion');
});

test('character references in native XML reports are read as characters',()=>{
 const junit='<testsuite><testcase name="a" time="1"><failure message="one&#10;two &#x26;amp; &amp;#10;">x&#13;&#10;y</failure></testcase></testsuite>';
 assert.equal(readJUnitCases(junit)[0].message,'one\ntwo &amp; &#10;');
 const trx='<TestRun><Results><UnitTestResult testName="a" outcome="Failed"><Output><ErrorInfo><Message>one&#10;two</Message></ErrorInfo></Output></UnitTestResult></Results></TestRun>';
 assert.equal(readTrxCases(trx)[0].message,'one\ntwo');
});
