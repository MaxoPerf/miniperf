// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {XMLParser} from 'fast-xml-parser';
import {ResultAggregator} from '../dist/results.js';
import {createBuiltinReporter} from '../dist/services.js';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const parser = new XMLParser({ignoreAttributes:false,attributeNamePrefix:'',isArray:name=>name==='testcase'});
async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(),'junit-replay-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

for (const gated of [true,false]) test('JUnit retains a lone failed JTL label '+(gated?'with a failing criterion':'without criteria'),async t=>{
  const dir = await workspace(t);
  await writeFile(join(dir,'local.jtl'),'timeStamp,elapsed,label,responseCode,success\n1700000000000,50,Book,503,false\n');
  await writeFile(join(dir,'run.json'),JSON.stringify({
    settings:{'artifacts-dir':'out'},
    execution:[{executor:'external-results-loader','data-file':'local.jtl'}],
    reporting:['final-stats','junit-xml',...(gated?[{module:'passfail',criteria:['fail>0, continue as failed']}]:[])],
  }));
  const run = await promisify(execFile)(process.execPath,[cli,'-n','run.json'],{
    cwd:dir,env:{...process.env,HOME:dir,USERPROFILE:dir},signal:t.signal,timeout:15000,
  }).then(output=>({...output,code:0}),error=>error);
  const logs = run.stdout+run.stderr;
  assert.equal(run.code,gated?3:0,logs);
  assert.match(logs,/Samples count: 1, 100\.00% failures/);
  assert.doesNotMatch(logs,/No samples available for JUnit/);
  const {testsuite} = parser.parse(await readFile(join(dir,'out','xunit.xml'),'utf8')).testsuites;
  assert.equal(testsuite.tests,'1');
  const [book] = testsuite.testcase;
  assert.equal(book.name,'Book');
  assert.equal(book.classname,'sample_labels');
  assert.equal(book.error.type,'Error');
  assert.match(book.error['#text'],/status code is 503/);
  assert.equal(book.failure,undefined);
});

const base = {label:'Cart & payment',timestampMs:2000,scenarioId:'cart',executor:'fixture',sampleKind:'transaction',elapsedMs:50};
async function report(t,results) {
  const dir = await workspace(t);
  const options = {results,artifactsDir:dir,projectDir:dir,output:assert.fail};
  await createBuiltinReporter('junit-xml',{filename:'report.xml'},options).flush({});
  return parser.parse(await readFile(join(dir,'report.xml'),'utf8')).testsuites.testsuite.testcase;
}

test('JUnit separates assertion and generic errors with identical messages and preserves older diagnostic groups',async t=>{
  const results = new ResultAggregator();
  const error = {code:'503',message:'expected <ready>'};
  results.add({...base,timestampMs:1000,label:'ramp',outcome:'failed_assertion',error});
  results.add({...base,sampleKind:'request',label:'child',outcome:'failed_error_code',error});
  results.add({...base,label:'Account',outcome:'passed'});
  results.add({...base,outcome:'passed'});
  results.add({...base,outcome:'failed_assertion',error});
  results.addHistorical({...base,outcome:'unclassified',failureObserved:true,error});
  results.addHistorical({...base,timestampMs:3000,outcome:'unclassified',failureObserved:true,error});
  results.rampDurationMs=1000;
  const cases = await report(t,results);
  assert.deepEqual(cases.map(item=>item.name),['Account',base.label]);
  assert.equal(cases[0].error,undefined);
  assert.equal(cases[1].failure.message,error.message);
  assert.match(cases[1].failure['#text'],/total errors of this type: 1/);
  assert.equal(cases[1].error.message,error.message);
  assert.match(cases[1].error['#text'],/total errors of this type: 2/);
  const failures = [...results.failedTransactionGroups()];
  assert.deepEqual(failures.map(item=>item.label),['ramp',base.label]);
  assert.deepEqual(failures[1].errors,[{...error,count:3}]);
  assert.equal(failures[1].assertions.get(JSON.stringify([error.code,error.message])),1);
});

test('blended history preserves failure counts without inventing success for missing verdicts',async t=>{
  const results = new ResultAggregator();
  const row = {timestamp:1,scenario_id:'cart',executor:'legacy',label:'old',source_kind:'kpi',count:3};
  results.addHistoricalRows([row,{...row,label:'failed',succ:1,fail:2},{...row,label:'COMBINED',count:6}]);
  results.add({...base,outcome:'failed_assertion'});
  const cases = await report(t,results);
  assert.deepEqual(cases.map(item=>item.name),[base.label,'failed','old']);
  assert.equal(cases[0].failure.type,'Assertion Failure');
  assert.match(cases[1].error['#text'],/total errors of this type: 2/);
  assert.equal(cases[2].skipped.message,'Sample verdict unavailable');
});

// Bug: some cases have the time when they ended, and the report added their duration to it again.
test('the time of a JUnit suite counts from starts, also for cases with an end time',async t=>{
  for (const [name,cases] of Object.entries({
    ends:[{timestamp:1000,elapsedMs:0,timestampAtEnd:true},{timestamp:10000,elapsedMs:9000,timestampAtEnd:true}],
    starts:[{timestamp:1000,elapsedMs:0},{timestamp:1000,elapsedMs:9000}],
  })) {
    const dir = await workspace(t);
    const reporter = createBuiltinReporter('junit-xml',{filename:'report.xml'},{results:new ResultAggregator(),artifactsDir:dir,projectDir:dir,output:assert.fail});
    for (const [index,item] of cases.entries()) reporter.onSample({kind:'functional-case',executor:'selenium',label:'case '+index,status:'passed',...item});
    await reporter.flush({});
    assert.equal(parser.parse(await readFile(join(dir,'report.xml'),'utf8')).testsuites.testsuite.time,'9',name);
  }
});
