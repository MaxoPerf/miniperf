// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {importMocha,importMochaIsolated,readMochaCases} from '../dist/executors/import-mocha.js';
import {caseEvents} from '../dist/executors/functional/readers.js';
import {discoverMocha,selectedMochaArgs,selectedMochaResult} from '../dist/executors/functional/mocha-discovery.js';
import {functionalCommand} from '../dist/prerequisites/functional.js';

const identity={scenarioId:'scn-1',scenarioRef:'checkout',executor:'mocha'};
const encode=value=>Buffer.from(JSON.stringify(value));
const read=report=>[...importMocha(encode(report),identity.scenarioId,identity.scenarioRef)];
const isolated=report=>[...importMochaIsolated(encode(report),identity.scenarioId)];
const plain=events=>events.map(({timestampSource,evidenceAvailability,...event})=>event);

// Mocha 11.8.0 JSON reporter. Absolute paths and machine-specific stack frames removed.
const stats={suites:1,tests:4,passes:1,pending:1,failures:2,
  start:'2026-12-13T23:25:23.940Z',end:'2026-12-13T23:25:23.943Z',duration:3};
const tests=['pass','skip','throw','fail'].map((title,i)=>({
  title,fullTitle:'checkout '+title,file:'suite.cjs',currentRetry:0,...(i!==1&&{duration:i===3?1:0}),
  err:i===3?{name:'AssertionError',code:'ERR_ASSERTION',message:'1 == 2'}:i===2?{message:'password=private'}:{},
}));
const report={stats,tests,passes:[tests[0]],pending:[tests[1]],failures:tests.slice(2)};
test('Mocha suite clock, observed durations, pending and unclassified failures survive import',()=>{
  const events=read(report);
  assert.equal(events.length,7);
  assert.ok(events.every(e=>e.timestampSource==='suite'&&e.timestamp===Date.parse(stats.start)
    &&e.timestampMs===e.timestamp&&e.evidenceAvailability==='unavailable'));
  assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>[e.status,e.elapsedMs]),
    [['passed',0],['skipped',null],['failed',0],['failed',1]]);
  assert.deepEqual(events.filter(e=>e.sampleKind).map(e=>e.outcome),['passed','unclassified','failed_assertion']);
  assert.equal(events.find(e=>e.kind==='replay-unclassified').failureObserved,true);
  assert.doesNotMatch(JSON.stringify(events),/private|suite.cjs/);
});

test('Mocha supports zero epoch and missing duration without substituting a local clock or a passing verdict',()=>{
  const failed={fullTitle:'token=private',err:{code:'ERR_ASSERTION',stack:'Authorization: Bearer private',message:'cookie: private'}};
  const source={stats:{start:'1970-01-01T00:00:00Z',tests:1,passes:0,pending:0,failures:1},
    tests:[failed],passes:[],pending:[],failures:[failed]};
  const events=read(source);
  assert.equal(events[1].outcome,'failed_assertion');
  assert.ok(events.every(e=>e.elapsedMs===null&&e.timestamp===0));
  assert.doesNotMatch(JSON.stringify(events),/private/);
});

test('Mocha rejects missing clocks, incomplete or ambiguous verdicts and malformed records before emitting',()=>{
  for(const change of [
    {stats:{...stats,start:undefined}}, {stats:{...stats,start:'2026-02-31T12:00:00Z'}},
    {stats:{...stats,start:'2026-12-13T10:00:00'}},{stats:{...stats,tests:3}},{stats:{...stats,failures:1}},
    {passes:[]},{pending:[tests[0]]},{failures:[tests[2],tests[2]]},
    {failures:[tests[2],{...tests[3],fullTitle:'orphan hook'}]},
    {tests:[...tests.slice(0,3),{...tests[3],duration:-1}]},
    {tests:[...tests.slice(0,3),{...tests[3],err:{message:'different'}}]},
    {tests:[...tests.slice(0,3),tests[0]]},
  ])assert.throws(()=>importMocha(encode({...report,...change}),'s').next(),/^Error: .*Mocha/);
  const duplicate=Buffer.from(JSON.stringify(report).replace('"tests":4','"te\\u0073ts":1,"tests":4'));
  for(const bad of [duplicate,Buffer.from('{"private":'),Buffer.from([255]),Buffer.from('null'),Buffer.alloc(16*1024*1024+1)])
    assert.throws(()=>importMocha(bad,'s').next(),e=>/Mocha/.test(e.message)&&!e.message.includes('private'));
});

test('isolated case retains actual clock and removes credentials from labels, stacks and error messages',()=>{
  const sample={label:'password=private',status:'failed',failureKind:'assertion',timestampMs:0,elapsedMs:1.291,
    message:'authorization: Bearer private',stacktrace:'https://user:private@example.org/private'};
  const one={caseId:'a'.repeat(64),failures:1,sample};
  const events=isolated(one);
  assert.doesNotMatch(JSON.stringify(events),/private/);
  assert.ok(events.every(e=>e.timestamp===0&&e.timestampSource==='case'&&e.elapsedMs===1.291));
  assert.equal(events[1].outcome,'failed_assertion');
  for(const change of [{caseId:''},{failures:0},{sample:{...sample,timestampMs:null}},
    {sample:{...sample,elapsedMs:-1}},{sample:{...sample,status:'passed'}},{sample:{...sample,steps:[]}}])
    assert.throws(()=>isolated({...one,...change}),/Mocha/);
  assert.throws(()=>isolated(report),/Mocha/);
  assert.throws(()=>read(one),/Mocha/);
});

const command=process.env.MINIPERF_TEST_MOCHA;
test('real Mocha whole-suite and isolated reporter output match live case events',
  {skip:!command,timeout:30000},async t=>{
    const cwd=await mkdtemp(join(tmpdir(),'mocha-replay-'));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    const file=join(cwd,'suite.cjs'),output=join(cwd,'native.json');
    await writeFile(file,`describe('checkout',()=>{
      it('pass',()=>{});
      it('skip');
      it('throw',()=>{throw new Error('ordinary error')});
      it('fail',()=>{require('node:assert').equal(1,2)});
    });`);
    const run=async args=>{
      const invocation=functionalCommand('mocha',command,args);
      return promisify(execFile)(invocation.file,invocation.args,{cwd,signal:t.signal})
        .then(()=>0,error=>error.code);
    };
    assert.equal(await run(['--no-package','--no-config',file,'--reporter','json','--reporter-option','output='+output]),2);
    const raw=await readFile(output);
    const events=[...importMocha(raw,identity.scenarioId,identity.scenarioRef)];
    assert.deepEqual(plain(events),caseEvents(readMochaCases(JSON.parse(raw)),identity));
    assert.deepEqual(events.filter(e=>e.sampleKind).map(e=>e.outcome),['passed','unclassified','failed_assertion']);
    const selections=await discoverMocha(command,cwd,file,t.signal);
    assert.equal(selections.length,4);
    for(const selected of selections){
      await rm(output);
      const code=await run(selectedMochaArgs(file,cwd,selected));
      const data=await readFile(output);
      const expected=selectedMochaResult(JSON.parse(data),selected,code);
      assert.deepEqual(plain([...importMochaIsolated(data,identity.scenarioId,identity.scenarioRef)]),
        caseEvents([expected],identity));
    }
  });
