// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {playwrightOptions,attachPlaywrightSteps} from '../dist/executors/functional/playwright-options.js';
import {readPlaywrightCases} from '../dist/executors/functional/readers.js';
import {compileConfig} from '../dist/config.js';

const step=(title,steps=[],extra={})=>({title,category:'test.step',steps,startTime:new Date(1000),duration:15,...extra});
function read(mode,steps,status='passed',title='case'){
  const result={steps,status,startTime:new Date(100),duration:30,attachments:[]};
  attachPlaywrightSteps(result);
  for(const entry of result.attachments)entry.body=entry.body.toString('base64');
  return readPlaywrightCases(JSON.stringify({suites:[{specs:[{title,tests:[{results:[result]}]}]}]}),
    playwrightOptions({reportGranularity:mode,reportExcludePrefix:'skip:'},{}));
}
test('Playwright measurements respect ancestry, exclusions and attempt failures',()=>{
  const steps=[step('skip:setup',[step('internal')]),step('outer',[step('a'),step('b')])];
  for(const [mode,labels] of [['auto',['outer']],['test',['case']],['step',['outer']],['STEP_LEAF',['a','b']]]){
    assert.deepEqual(read(mode,steps).cases.map(c=>c.label),labels);
    assert.deepEqual(read(mode,steps,'failed').cases.map(c=>c.label),mode==='test'?labels:[...labels,'__untracked_failure__']);
    assert.equal(read(mode,steps,'passed','skip:case').cases.length,0);
    assert.equal(read(mode,steps,'skipped').cases.length,0);
  }
  assert.equal(read('auto',[steps[0]]).cases[0].label,'case');
  assert.equal(read('step',[]).cases.length,0);
  assert.equal(read('step-leaf',[step('outer',[step('skip:child')])]).cases[0].label,'outer');
  assert.equal(read('step-leaf',[step('outer',[step('skip',[],{annotations:[{type:'skip'}]})])]).cases.length,0);
  const failed=read('step',[step('inside',[],{error:{message:'AssertionError'}})],'failed');
  assert.equal(failed.cases.length,1);
  assert.equal(failed.cases[0].status,'failed');
  assert.equal(failed.cases[0].timestampMs,1000);
  assert.equal(failed.completed,true);
});
test('both spellings work through YAML and duplicate options fail',async()=>{
  const load=async keys=>(await compileConfig(['test.yaml'],{readSource:async()=>({path:'test.yaml',content:
    'execution: [{executor: playwright, scenario: sample}]\nscenarios:\n  sample:\n    script: sample.spec.js\n    '+keys})})).config.scenarios.sample;
  const a=await load('report-granularity: step-leaf\n    report-exclude-prefix: setup');
  const b=await load('reportGranularity: step-leaf\n    reportExcludePrefix: setup');
  assert.deepEqual(a,b);
  assert.deepEqual(playwrightOptions(a,{iterations:3,concurrency:2}).args,['--workers','2','--repeat-each','6']);
  await assert.rejects(load('reportGranularity: test\n    report-granularity: test'),/reportGranularity/);
  await assert.rejects(load('reportExcludePrefix: x\n    report-exclude-prefix: x'),/reportExcludePrefix/);
  for(const key of ['reportGranularity','report-granularity','reportExcludePrefix','report-exclude-prefix']){
    const invalid=await load(key+': 123');
    assert.throws(()=>playwrightOptions(invalid,{}),/Playwright report/);
  }
});

test('retry samples cannot hide an incomplete run or an unexpected pass',()=>{
  const attempt=status=>({startTime:new Date(100),duration:10,status});
  const run=(results,expectedStatus='passed',errors=[])=>readPlaywrightCases(JSON.stringify({
    errors,suites:[{specs:[{title:'retry',tests:[{expectedStatus,results}]}]}]
  }),playwrightOptions({reportGranularity:'test'},{}));
  const retries=[attempt('failed'),attempt('passed')];
  assert.deepEqual(run(retries).cases.map(c=>c.status),['failed','passed']);
  assert.equal(run(retries).completed,true);
  assert.equal(run(retries,'passed',[{message:'worker crashed'}]).completed,false);
  assert.equal(run(retries,'failed').completed,false);
  assert.equal(run([...retries,attempt('interrupted')]).completed,false);
  assert.throws(()=>run([{}]),/Invalid Playwright attempt/);
});

test('a dispatcher worker exit survives filtering but similar user failures remain measurable',()=>{
  const message='Error: worker process exited unexpectedly (code=null, signal=SIGKILL)';
  const run=(title,error)=>readPlaywrightCases(JSON.stringify({suites:[{specs:[{title,tests:[{
    results:[{status:'failed',duration:0,startTime:new Date(100),error}]
  }]}]}]}),playwrightOptions({reportGranularity:'test',reportExcludePrefix:'setup:'},{}));
  assert.throws(()=>run('setup: load',{message}),/worker process exited unexpectedly/);
  assert.equal(run('ordinary',{message,stack:'at user.spec.js:1'}).completed,true);
});
