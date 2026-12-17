import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {startJourneyCoordinator} from '@maxoperf/miniperf';
import {connectShared} from '../dist/journey/coordinator.js';

const unix={timeout:10000,skip:process.platform==='win32'};
async function fixture(t,authorize){
  const directory=await mkdtemp(resolve('.hub-'));
  const runId='same-run-id',runnerIds=['west','east'];
  const hub=await startJourneyCoordinator({directory,runId,runnerIds,authorize});
  t.after(async()=>{
    await hub.close();
    await rm(directory,{force:true,recursive:true});
  });
  const controllers=[new AbortController(),new AbortController()];
  const worker=(index,initial={},digest='a'.repeat(64),override={})=>
    connectShared({path:hub.path,token:hub.tokens[index]},{
      runId,runnerId:runnerIds[index],partition:{index,count:2},...override,
    },digest,initial,controllers[index].signal);
  return {hub,worker,controllers};
}
test('a disconnect cancels peer waits, closes the run and never replays a queue operation',unix,async t=>{
  const {hub,worker,controllers}=await fixture(t);
  const [a,b]=await Promise.all([worker(0),worker(1)]);
  const waiting=assert.rejects(b.apply({action:'pop',name:'private-items',timeoutMs:60000}),/coordinator/);
  await b.apply({action:'snapshot'});
  controllers[0].abort();
  await waiting;
  assert.ok(a.signal.aborted&&b.signal.aborted);
  await assert.rejects(worker(1),/coordinator/);
  await Promise.all([hub.close(),hub.close()]);
  await assert.rejects(stat(hub.path),{code:'ENOENT'});
});
test('a run rejects mismatched frozen revisions or shared defaults before admission',unix,async t=>{
  for(const [initial,digest] of [[{x:2},'a'.repeat(64)],[{x:1},'b'.repeat(64)]]){
    const {worker}=await fixture(t);
    await Promise.all([
      assert.rejects(worker(0,{x:1}),/coordinator/),
      assert.rejects(worker(1,initial,digest),/coordinator/),
    ]);
  }
});
test('worker membership is single use and bound to run, identity and partition',unix,async t=>{
  const {worker}=await fixture(t);
  for(const override of [{runId:'other'},{runnerId:'east'},{partition:{index:0,count:3}}]){
    await assert.rejects(worker(0,{},undefined,override),/coordinator/);
  }
  const [a,b]=await Promise.all([worker(0),worker(1)]);
  await assert.rejects(worker(1),/coordinator/);
  await a.finish();
  await assert.rejects(worker(0),/coordinator/);
  assert.equal(await b.apply({action:'increment',name:'count',by:1}),1);
  await b.finish();
});
test('identical run names do not share data across coordinators and burst reads reuse snapshots',unix,async t=>{
  const left=await fixture(t),right=await fixture(t);
  const [a,b,c,d]=await Promise.all([left.worker(0),left.worker(1),right.worker(0),right.worker(1)]);
  const snapshot={action:'snapshot'};
  const data='x'.repeat(60000);
  for(let i=0;i<8;i++)await a.apply({action:'publish',name:'field'+i,value:data});
  const reads=await Promise.all(Array.from({length:200},()=>b.apply(snapshot)));
  assert.equal(reads[0].field7,data);
  assert.ok(reads.every(value=>value===reads[0]));
  assert.deepEqual(await d.apply(snapshot),{});
  await c.apply({action:'increment',name:'count',by:2});
  assert.deepEqual(await d.apply(snapshot),{count:2});
  assert.equal((await b.apply(snapshot)).count,undefined);
  await a.apply({action:'increment',name:'count',by:3});
  assert.equal((await b.apply(snapshot)).count,3);
  assert.equal(reads[0].count,undefined);
  await Promise.all([a,b,c,d].map(peer=>peer.finish()));
});

test('a stalled policy that ignores cancellation cannot hold a roster open',unix,async t=>{
  let pending;
  const {worker}=await fixture(t,({runnerId},signal)=>{
    if(runnerId==='east')return true;
    pending=signal;
    return new Promise(()=>{});
  });
  await Promise.all([0,1].map(i=>assert.rejects(worker(i),/coordinator/)));
  assert.equal(pending.aborted,true);
});

test('authorization requires a literal true',unix,async t=>{
  const {worker}=await fixture(t,async()=>({allowed:true}));
  await Promise.all([0,1].map(i=>assert.rejects(worker(i),/coordinator/)));
});
