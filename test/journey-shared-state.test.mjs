// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stringify} from 'yaml';
import {parseProject} from '../dist/journey/project.js';
import {executeProject} from '../dist/journey/engine.js';
import {SharedState} from '../dist/journey/variables.js';

test('a participant leaving a barrier rejects its peers and leaves the name reusable immediately', async () => {
  const state=new SharedState();
  const departing=new AbortController(), peer=new AbortController();
  const queue=state.pop('phase',500);
  const variable=state.wait('phase',500);
  const previous=Promise.allSettled([
    state.barrier('phase',3,500,departing.signal),
    state.barrier('phase',3,500,peer.signal),
  ]);
  departing.abort(Error('private cancellation detail'));
  // The next group can have an entirely different size. Old waiters cannot count towards it.
  const next=await Promise.allSettled([state.barrier('phase',2,500),state.barrier('phase',2,500)]);
  state.push('phase',42);
  state.publish('phase',false);
  assert.equal(await queue,42);
  assert.equal(await variable,false);
  const [a,b]=await previous;
  assert.equal(a.reason,departing.signal.reason);
  assert.match(b.reason.message,/barrier:phase/i);
  assert.doesNotMatch(b.reason.message,/private/);
  assert.deepEqual(next.map(r=>r.status),['fulfilled','fulfilled']);
  assert.equal(getEventListeners(peer.signal,'abort').length,0);
});

test('one timeout removes every participant of that barrier generation', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const state=new SharedState();
  const peer=new AbortController();
  const previous=Promise.allSettled([
    state.barrier('phase',3,10),state.barrier('phase',3,500,peer.signal),
  ]);
  t.mock.timers.tick(10);
  assert.equal(getEventListeners(peer.signal,'abort').length,0);
  const [a,b]=await previous;
  assert.match(a.reason.message,/timed out/);
  assert.match(b.reason.message,/barrier:phase/i);
  await state.barrier('phase',1,10);
});

test('FIFO skips an aborted user even when a producer runs earlier in the abort listener list', async () => {
  const state=new SharedState();
  const departing=new AbortController();
  departing.signal.addEventListener('abort',()=>state.push('jobs',{id:1}),{once:true});
  const results=Promise.allSettled([
    state.pop('jobs',500,departing.signal),state.pop('jobs',500),state.pop('jobs',500),
  ]);
  departing.abort();
  state.push('jobs',{id:2});
  state.push('jobs',{id:3});
  const [gone,first,second]=await results;
  assert.equal(gone.status,'rejected');
  assert.equal(gone.reason,departing.signal.reason);
  assert.deepEqual([first.value,second.value,await state.pop('jobs',500)],[{id:1},{id:2},{id:3}]);
});

test('overdue waiters cannot take a queue item or release a barrier before delayed timers run',async t=>{
  let now=0;
  t.mock.method(performance,'now',()=>now);
  const state=new SharedState();
  const queue=Promise.allSettled([state.pop('same',10),state.pop('same',500)]);
  const waiting=state.barrier('same',2,10);
  const broadcast=state.wait('same',10);
  now=20;
  const barrier=Promise.allSettled([waiting,state.barrier('same',2,10)]);
  const variable=Promise.allSettled([broadcast]);
  state.push('same',1);
  state.push('same',2);
  state.publish('same',3);
  assert.deepEqual((await queue).map(r=>r.status),['rejected','fulfilled']);
  assert.deepEqual((await barrier).map(r=>r.status),['rejected','rejected']);
  assert.equal((await variable)[0].status,'rejected');
  assert.equal(await state.pop('same',10),2);
  assert.equal(await state.wait('same',10),3);
  await state.barrier('same',1,10);
});

test('invalid wait bounds cannot consume a stored item, read a value or complete a barrier',async()=>{
  const state=new SharedState();
  state.push('same',false);
  state.publish('same',null);
  for(const ms of [0,-1,1.5,2147483648,Infinity]) {
    await assert.rejects(state.pop('same',ms),/timeout/i);
    await assert.rejects(state.wait('same',ms),/timeout/i);
    await assert.rejects(state.barrier('same',1,ms),/timeout/i);
  }
  assert.equal(await state.pop('same',50),false);
  assert.equal(await state.wait('same',50),null);
});

test('a single run abort clears every independent wait and preserves the cancellation reason',async()=>{
  const controller=new AbortController();
  const {signal}=controller;
  const state=new SharedState();
  const waits=Promise.allSettled(Array.from({length:96},(_,i)=>{
    if (i%3===0) return state.wait('jobs',500,signal);
    if (i%3===1) return state.pop('jobs',500,signal);
    return state.barrier('jobs',33,500,signal);
  }));
  controller.abort();
  for(const result of await waits) {
    assert.equal(result.status,'rejected');
    assert.equal(result.reason,signal.reason);
  }
  assert.equal(getEventListeners(signal,'abort').length,0);
  state.push('jobs',7);
  assert.equal(await state.pop('jobs',500),7);
  await state.barrier('jobs',1,500);
});

test('four virtual users consume every queued job exactly once across consecutive barrier generations', async t=>{
  const directory=await mkdtemp(join(tmpdir(),'shared-jobs-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const meet={barrier:{name:'jobs',count:4,timeout:'2s'}};
  const steps=[
    {if:'user.id == 1',then:[{repeat:3,steps:[
      {push:{queue:'jobs',value:{id:'${loop.number}',round:'${iteration.id}'}}}
    ]}],else:[
      {pop:{queue:'jobs',timeout:'2s'},save:'job'},
      {assert:'job.round == iteration.id'},
      {increment:{name:'seen${job.id}'}}
    ]},
    meet,
    {assert:'shared.seen1 == iteration.id && shared.seen2 == iteration.id && shared.seen3 == iteration.id'},
    structuredClone(meet)
  ];
  const plan=parseProject(stringify({
    execution:[{scenario:'handoff',concurrency:4,iterations:5}],scenarios:{handoff:{steps}}
  }),join(directory,'journey.yaml'));
  const {signal}=new AbortController();
  const result=await executeProject(plan,{directory,signal});
  assert.equal(result.completed,20);
  assert.equal(result.failed,0);
  assert.equal(getEventListeners(signal,'abort').length,0);
});

test('shared defaults obey the same limits before any user starts',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'shared-defaults-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const plan=parseProject(stringify({
    variables:{shared:{seed:'x'.repeat(65535)}},
    execution:[{scenario:'handoff'}],scenarios:{handoff:{steps:[{assert:true}]}}
  }),join(directory,'journey.yaml'));
  let started=false;
  await assert.rejects(executeProject(plan,{directory,signal:t.signal,onExecutionStart:()=>{started=true;}}),/capacity/);
  assert.equal(started,false);
});

test('a later user failure releases local readers and preserves the original error',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'shared-failure-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const plan=parseProject(stringify({
    execution:[{scenario:'handoff',concurrency:2}],scenarios:{handoff:{steps:[
      {if:'user.id == 1',then:[{await:{variable:'missing',timeout:'2s'}}],else:[{assert:false}]},
    ]}}
  }),join(directory,'journey.yaml'));
  const outcomes=[];
  const sample=row=>{if(row.sampleKind==='step')outcomes.push(row.outcome);};
  await assert.rejects(executeProject(plan,{directory,signal:t.signal,sample}),/Assertion failed/);
  // The reader was cut off by the failure of the other user, so it has no result of its own.
  assert.deepEqual(outcomes,['failed_assertion']);
});
