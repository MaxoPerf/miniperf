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

test('sustained observations span an absent label and reset on an unavailable measurement', () => {
  const data = new ResultAggregator();
  const evaluator = new CriteriaEvaluator(['avg-ct of checkout>0 for 3s']);
  for (const [second, label, connectMs] of [[1,'checkout',10], [2,'checkout',undefined], [3,'checkout',10], [4,'elsewhere',5], [5,'checkout',10]]) {
    data.add({...sample('passed'), timestampMs: second * 1000, label, connectMs});
    const state = evaluator.observeSecond(second * 1000, data);
    assert.equal(state.unavailable.length, second === 2 || second === 4 ? 1 : 0);
    assert.equal(state.shouldStop, second === 5);
  }
});

test('a measured zero and an absent connect time give different cumulative verdicts', () => {
  for (const connectMs of [0, undefined]) {
    const data = new ResultAggregator();
    data.add({...sample('passed'), connectMs});
    const result = new CriteriaEvaluator(['avg-ct=0']).finish(data);
    assert.equal(result.failed, connectMs === 0);
    assert.equal(result.unavailable.length, connectMs === undefined ? 1 : 0);
  }
});

test('preserves literal labels and response code classes in mappings', () => {
  assert.equal(parseCriterion('hits of checkout>=2').label, 'checkout>');
  assert.equal(parseCriterion('hits of checkout >2').label, 'checkout ');
  assert.equal(parseCriterion('hits>=2').condition, '>=');
  const data = new ResultAggregator();
  for (const code of ['503','504','200','socket.timeout',']','-']) {
    data.add({...sample('passed'), label:'cart:mobile', responseCode:code});
  }
  for (const [glob, threshold] of [['50[3-4]',2],['[!45]??',1],['socket.*',1],['socket?timeout',1],['[]-]',2],['[9-2]',0],['*[.]timeout',1]]) {
    const evaluator = new CriteriaEvaluator([{subject:`rc${glob}`,label:'cart:mobile',condition:'==',threshold}]);
    assert.equal(evaluator.finish(data).triggered.length, 1, glob);
  }
});

test('normal YAML CLI keeps a labeled inclusive mapping intact', async t => {
  const {mkdtemp, writeFile, rm} = await import('node:fs/promises');
  const {spawnSync} = await import('node:child_process');
  const {tmpdir} = await import('node:os');
  const {join, resolve} = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(),'criterion-yaml-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,cart:mobile,503,unavailable,false\n');
  const base = `execution:
  - executor: external-results-loader
    data-file: input.jtl
reporting:
  - module: passfail
    criteria:
`;
  const yaml = base + `      - subject: "rc50[34]"
        label: cart:mobile
        condition: ">="
        threshold: 1
        message: Failed mobile checkout
`;
  await writeFile(join(dir,'config.yml'),yaml);
  const run = spawnSync(process.execPath,[resolve('dist/cli.js'),'-n','config.yml'],{cwd:dir,env:{...process.env,HOME:dir},encoding:'utf8',timeout:15000});
  assert.equal(run.status,3,run.stdout+run.stderr);
  assert.match(run.stdout+run.stderr,/Failed mobile checkout/);
});

test('the first live stop and the first deferred failure carry their own actions and descriptions', async () => {
  const {RunCriteria} = await import('../dist/run-criteria.js');
  const stops = [];
  const criteria = new RunCriteria({executions:[],services:[],reporting:[{module:'passfail',criteria:[
    'notice: hits>0 for 1s, stop as non-failed',
    'later stop: hits>0 for 1s',
    'avg-rt>5ms for 1s, continue as failed',
  ]}]}, verdict => stops.push([verdict.exitCode,verdict.message]));
  for (const second of [1,2]) {
    criteria.add({...sample('passed'),timestampMs:second*1000});
    criteria.closeSecond(second*1000);
  }
  assert.deepEqual(stops,[[0,'Notice: notice']]);
  assert.throws(()=>criteria.finish(),error=>error.exitCode===3 && error.message==='Failed: avg-rt>5ms for 2 sec');
});
