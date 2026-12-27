// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {completeSample,measuredFields,settleMs} from '../dist/kpi-complete.js';

const event = (extra = {}) => ({kind:'observation',timestamp:1000,scenarioId:'s',executor:'jmeter',label:'a',sampleKind:'transaction',
  outcome:'passed',elapsedMs:5,responseCode:'200',...extra});

test('the last gauge above zero is carried to later samples of the same executor and scenario',()=>{
  const gauges = new Map();
  const first = completeSample(event({concurrency:4,partitionId:'p'}),gauges);
  const later = completeSample(event({timestamp:2000,concurrency:0}),gauges);
  const other = completeSample(event({timestamp:2000,scenarioId:'t',concurrency:0}),gauges);
  assert.deepEqual([first.concurrency,first.partitionId],[4,'p']);
  assert.deepEqual([later.concurrency,later.partitionId],[4,'p']);
  assert.deepEqual([other.concurrency,other.partitionId],[1,'users']);
});

test('a sample without a gauge counts one user inside the settle window and none after it',()=>{
  const gauges = new Map();
  assert.equal(completeSample(event({timestamp:5000}),gauges).concurrency,1);
  assert.equal(completeSample(event({timestamp:5000+settleMs-1}),gauges).concurrency,1);
  const late = completeSample(event({timestamp:5000+settleMs}),gauges);
  assert.equal(late.concurrency,undefined);
  assert.equal(late.partitionId,'users');
});

test('missing fields become zero, except for an answered passed sample of an executor that measures the field',()=>{
  const fields = ['bytes','latencyMs','connectMs'];
  const executors = ['apiritif','jmeter','locust','siege','tsung','k6','gatling','playwright'];
  for (const executor of executors) for (const field of fields) {
    const measures = measuredFields[field].includes(executor);
    const passed = completeSample(event({executor}),new Map());
    assert.equal(field in passed && passed[field] === undefined,measures,`${executor} ${field} passed`);
    if (!measures) assert.equal(passed[field],0);
    for (const extra of [{outcome:'failed_assertion'},{responseCode:undefined},{responseCode:'0'}])
      assert.equal(completeSample(event({executor,...extra}),new Map())[field],0,`${executor} ${field} unanswered`);
    assert.equal(completeSample(event({executor,[field]:7}),new Map())[field],7);
  }
  assert.deepEqual(measuredFields.bytes,['apiritif','jmeter','locust','siege','tsung','k6']);
  assert.deepEqual(measuredFields.latencyMs,['apiritif','jmeter','k6']);
  assert.deepEqual(measuredFields.connectMs,['jmeter','k6']);
});

test('a failed transaction without an error gets one and a failed step does not',()=>{
  const bare = completeSample(event({outcome:'failed_error_code'}),new Map());
  assert.deepEqual(bare.error,{code:'',message:'The tool reported a failed request without details'});
  assert.equal(completeSample(event({outcome:'failed_error_code',sampleKind:'step'}),new Map()).error,undefined);
  assert.deepEqual(completeSample(event({outcome:'failed_assertion',error:{code:'x',message:'m'}}),new Map()).error,{code:'x',message:'m'});
  const clean = completeSample(event({outcome:'failed_assertion',error:{code:'x',message:'\u001b[31mboom\u001b[0m'}}),new Map());
  assert.equal(clean.error.message,'boom');
});

test('an unclassified replay sample becomes an observation',()=>{
  const base = event({kind:'replay-unclassified',outcome:'unclassified',outcomeAvailability:'none'});
  const passed = completeSample(base,new Map());
  assert.deepEqual([passed.kind,passed.outcome,passed.error],['observation','passed',undefined]);
  assert.ok(!('outcomeAvailability' in passed) && !('failureObserved' in passed));
  const failed = completeSample({...base,failureObserved:true,responseCode:'503'},new Map());
  assert.deepEqual([failed.kind,failed.outcome,failed.error],['observation','failed_assertion',{code:'503',message:'unknown error'}]);
  assert.ok(!('failureObserved' in failed));
});
