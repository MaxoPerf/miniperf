// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { robotLoad } from '../dist/executors/functional/robot-iterations.js';

const exec = promisify(execFile), cli = resolve('dist/cli.js');
const native = {skip:!process.env.MINIPERF_TEST_ROBOT && 'Set MINIPERF_TEST_ROBOT to the native Robot executable',timeout:240000};
// integration feature: executionKeys/iterations
test('Robot load accepts complete iterations and positive hold durations',()=>{
  assert.deepEqual(robotLoad({iterations:'3'}),{iterations:3,holdSeconds:0});
  assert.deepEqual(robotLoad({iterations:0}),{iterations:1,holdSeconds:0});
  assert.deepEqual(robotLoad({'hold-for':'1s100ms'}),{iterations:0,holdSeconds:1.1});
  assert.throws(()=>robotLoad({iterations:-1}),/non-negative/);
  assert.throws(()=>robotLoad({'hold-for':Number.MAX_VALUE}),/finite/);
});

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'robot-repeat-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  // A module counter distinguishes three in-process runs from three fresh native processes.
  await writeFile(join(dir,'Counter.py'),`import json, os, time
from pathlib import Path
sequence = 0

def stop_at_second():
    if sequence == 2:
        os._exit(0)

def record_iteration():
    global sequence
    sequence += 1
    with Path(__file__).with_name('receipts.jsonl').open('a') as out:
        out.write(json.dumps([sequence, os.getpid(), time.time()]) + '\\n')
`);
  await writeFile(join(dir,'suite.robot'),`*** Settings ***
Library    Counter.py
*** Test Cases ***
Assertion
    Record Iteration
    Sleep    250ms
    Fail    intended
`);
  await writeFile(join(dir,'partial.robot'),(await readFile(join(dir,'suite.robot'),'utf8')).replace('    Sleep','    Stop At Second\n    Sleep'));
  await writeFile(join(dir,'slow.robot'),(await readFile(join(dir,'suite.robot'),'utf8')).replace('250ms','1.2s'));
  async function run(name,load={},criterion,tags,script='suite.robot') {
    const artifacts=join(dir,name);
    const config={settings:{'artifacts-dir':artifacts,'check-interval':'50ms'},modules:{robot:{command:process.env.MINIPERF_TEST_ROBOT}},
      execution:[{executor:'robot',scenario:'suite',...load}],scenarios:{suite:{script,...(tags && {tags})}},
      reporting:criterion ? [{module:'passfail',criteria:[criterion]}] : []};
    await rm(join(dir,'receipts.jsonl'),{force:true});
    await writeFile(join(dir,'config.json'),JSON.stringify(config));
    let exit=0, output='';
    try { await exec(process.execPath,[cli,'-n','--quiet','config.json'],{cwd:dir,timeout:65000,signal:t.signal}); }
    catch (error) {exit=error.code;output=error.stdout+error.stderr;}
    const source=await readFile(join(dir,'receipts.jsonl'),'utf8').catch(error=>{if(error.code!=='ENOENT')throw error;return '';});
    const receipts=source.trim() ? source.trim().split('\n').map(JSON.parse) : [];
    const inspected=JSON.parse((await exec(process.execPath,[cli,'inspect',artifacts],{signal:t.signal})).stdout);
    return {name,exit,output,counts:receipts.map(r=>r[0]),workers:new Set(receipts.map(r=>r[1])).size,
      started:receipts.map(r=>r[2]),samples:inspected.summary.count,failures:inspected.summary.knownFailures};
  }
  return run;
}

test('native Robot CLI repeats in one interpreter and keeps completed assertion exits separate from criteria',native,async t=>{
  const run=await fixture(t), results=[];
  for(const [name,load,criterion,expected,count] of [
    ['normal',{},undefined,0,1],['criterion',{},'fail>0',3,1],['iterations',{iterations:3},undefined,0,3],
    ['both',{iterations:2,'hold-for':'1m'},undefined,0,2],
  ]) {
    const r=await run(name,load,criterion);results.push(r);
    assert.equal(r.exit,expected,r.output);
    assert.deepEqual(r.counts,Array.from({length:count},(_,i)=>i+1));
    assert.equal(r.workers,1);assert.equal(r.samples,count);assert.equal(r.failures,count);
  }
  const timed=await run('duration',{'hold-for':'1.1s'});
  assert.equal(timed.exit,0,timed.output);assert.ok(timed.samples>0 && timed.samples===timed.counts.length);
  assert.deepEqual(timed.counts,Array.from({length:timed.samples},(_,i)=>i+1));
  assert.equal(timed.workers,1);assert.equal(timed.samples,timed.failures);
  const slow=await run('long-iteration',{'hold-for':'100ms'},undefined,undefined,'slow.robot');
  assert.equal(slow.exit,0,slow.output);
  assert.deepEqual(slow.counts,[1]);
  assert.equal(slow.samples,1);
  assert.equal(slow.failures,1);
  const partial=await run('partial',{iterations:3},undefined,undefined,'partial.robot');
  assert.equal(partial.exit,1);
  assert.deepEqual(partial.counts,[1,2]);
  assert.equal(partial.samples,1);
  const empty=await run('empty',{iterations:3},undefined,'excluded');
  assert.equal(empty.exit,1);assert.equal(empty.samples,0);assert.deepEqual(empty.counts,[]);
  if(process.env.MINIPERF_ROBOT_ITERATION_RECEIPT) {
    const summary=({name,exit,counts,workers,samples,failures})=>({name,exit,counts,workers,samples,failures});
    await writeFile(process.env.MINIPERF_ROBOT_ITERATION_RECEIPT,JSON.stringify([...results,timed,slow,partial,empty].map(summary),null,2)+'\n');
  }
});

test('native Robot global failure criterion stops a long hold after published iterations',native,async t=>{
  const run=await fixture(t), r=await run('stop',{'hold-for':'3m'},'fail>0 for 1s');
  assert.equal(r.exit,3,r.output);assert.ok(r.samples>=1 && r.samples===r.failures);
  assert.ok(r.counts.length>=r.samples,JSON.stringify(r));
  assert.equal(r.workers,1);
  const observedSpan=r.started.at(-1)-r.started[0];
  assert.ok(observedSpan<120,'criterion must stop a live hold before its duration expires');
  if(process.env.MINIPERF_ROBOT_STOP_RECEIPT) await writeFile(process.env.MINIPERF_ROBOT_STOP_RECEIPT,JSON.stringify({
    holdSeconds:180,criterion:'fail>0 for 1s',exit:r.exit,startedIterations:r.counts.length,publishedCases:r.samples,
    failures:r.failures,workers:r.workers,firstToLastStartSeconds:observedSpan,
  },null,2)+'\n');
});
