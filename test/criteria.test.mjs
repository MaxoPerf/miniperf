import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ResultAggregator } from '../dist/results.js';
import { CriteriaEvaluator, parseCriterion } from '../dist/criteria.js';
const sample=(outcome,elapsedMs=10)=>({timestampMs:1000,scenarioId:'s',executor:'x',label:'checkout',sampleKind:'transaction',outcome,elapsedMs});
function population(outcomes, timestampMs=1000) { const result=new ResultAggregator(); for(const outcome of outcomes) result.add({...sample(outcome), timestampMs}); return result; }

test('cumulative criterion evaluates the complete unfiltered population at finish',()=>{
 const a=population([...Array(19).fill('passed'),'failed_error_code']);
 const c=new CriteriaEvaluator(['fail>4%']);
 assert.equal(c.observeSecond(1000,a).failed,false);
 assert.equal(a.snapshot({outcome:'passed'}).count,19);
 const result=c.finish(a); assert.equal(result.failed,true); assert.equal(result.shouldStop,true);
 assert.equal(result.triggered.length,1);
});
test('closed second prevents premature sample trigger and handles live windows',()=>{
 const first=population(['failed_error_code',...Array(19).fill('passed')]);
 const c=new CriteriaEvaluator(['fail>50% for 1s, stop as non-failed']);
 assert.equal(c.observeSecond(1000,first).shouldStop,false);
 const second=population(['failed_error_code'],2000);
 // each call represents a completed second, not one arrival from an open second
 assert.equal(c.observeSecond(2000,second).shouldStop,true);
 assert.equal(c.state().failed,false);
 assert.throws(()=>c.observeSecond(2000,second),/increasing/);
});
test('within sums count metrics and over requires a full window',()=>{
 const one=population(['passed','passed']);
 const c=new CriteriaEvaluator(['hits>=4 within 2s, continue as failed','hits>=4 over 2s, continue as non-failed']);
 assert.equal(c.observeSecond(1000,one).triggered.length,0);
 const state=c.observeSecond(2000,population(['passed','passed'],2000));
 assert.equal(state.triggered.length,2); assert.equal(state.failed,true); assert.equal(state.shouldStop,false);
});
test('parses time and bytes and refuses unsupported or absent measurements',()=>{
 assert.equal(parseCriterion('avg-rt of checkout>100ms for 1m').threshold,0.1);
 assert.equal(parseCriterion('bytes>1kb').threshold,1024);
 assert.throws(()=>parseCriterion('mystery>1'),/subject/);
 const a=population(['passed']);
 const c=new CriteriaEvaluator(['avg-lt>1ms']);
 assert.equal(c.finish(a).triggered.length,0);
 assert.equal(c.state().unavailable.length,1);
});

test('supports compound durations, byte units, and object configuration',()=>{
 assert.equal(parseCriterion('avg-rt>1m30s').threshold,90);
 assert.equal(parseCriterion('bytes>2MiB').threshold,2097152);
 const c=new CriteriaEvaluator([{subject:'fail', condition:'>', threshold:'4%', logic:'for', timeframe:'2s', label:'checkout', stop:false, fail:true}]);
 assert.equal(c.observeSecond(1000,population(['failed_error_code'])).triggered.length,0);
 const state=c.observeSecond(2000,population(['failed_error_code'],2000));
 assert.equal(state.failed,true); assert.equal(state.shouldStop,false);
});

test('reports passing, triggered and unavailable criteria separately',()=>{
 const c=new CriteriaEvaluator(['failure-rate: fail>4%','avg-rt>1s','avg-lt>1ms']);
 c.finish(population(['failed_error_code']));
 assert.deepEqual(c.reports().map(r=>[r.name,r.triggered,r.fail,r.unavailable]),[
  ['failure-rate',true,true,false], ['avg-rt>1',false,true,false], ['avg-lt>0.001',false,true,true],
 ]);
});
