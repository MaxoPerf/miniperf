// tier: integration
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {resolve} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';

const run=(...args)=>promisify(execFile)(process.execPath,['scripts/benchmark-journeys.mjs',...args],{timeout:45000});

test('journey benchmark rejects target and load overrides before starting any work',async()=>{
  await assert.rejects(run('https://example.invalid','100000'),error=>error.code===1 && /takes no arguments/.test(error.stderr));
});

test('journey benchmark reconciles native admissions, real loopback requests and drained iterations',async()=>{
  const {stdout}=await run();
  assert.doesNotMatch(stdout,/localhost|127\.0\.0\.1|\/home\/|\.ldjson/);
  const {points,control,firstSaturatedUsers}=JSON.parse(stdout);
  assert.deepEqual(control,{status:503,admitted:1,requests:1,completed:0,errors:1});
  assert.deepEqual(points.map(row=>row.users),[1,4,16,64]);
  for(const row of points){
    assert.equal(row.targetPerSecond,row.users*50);
    assert.ok(row.admitted>0 && row.admitted<=row.targetPerSecond*row.durationMs/1000+1);
    assert.ok(row.activeUsers>0 && row.activeUsers<=row.users);
    assert.equal(row.requests,row.admitted);
    assert.equal(row.completed,row.admitted);
    assert.equal(row.errors,0);
    assert.ok(row.elapsedMs>=row.durationMs);
    assert.equal(row.admittedPerSecond,row.admitted*1000/row.durationMs);
    assert.equal(row.completedPerSecond,row.completed*1000/row.elapsedMs);
    assert.ok(row.peakHeapUsedBytes<=row.peakRssBytes && row.peakRssBytes<4e9);
    assert.ok(row.loopDelayMaxMs>=row.loopDelayP99Ms && row.loopDelayMaxMs<row.durationMs);
  }
  // The scheduler must actually deliver: one user at 50/s cannot be saturated, and it admits at least half its target.
  const [one]=points;
  assert.ok(one.admitted>=one.targetPerSecond*one.durationMs/1000*0.5,'one user admitted '+one.admitted);
  assert.equal(firstSaturatedUsers,points.find(row=>row.saturated)?.users??null);
});

test('interrupting the benchmark removes the in-progress sample directory',async t=>{
  const cwd=await mkdtemp(resolve('.benchmark-stop-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const job=promisify(execFile)(process.execPath,[resolve('scripts/benchmark-journeys.mjs')],{cwd,timeout:10000});
  const stopped=assert.rejects(job);
  for(let i=0;i<100 && !(await readdir(cwd)).length;i++)await delay(20);
  assert.ok((await readdir(cwd)).length,'expected a running benchmark');
  assert.ok(job.child.kill('SIGTERM'));
  await stopped;
  assert.deepEqual(await readdir(cwd),[]);
});
