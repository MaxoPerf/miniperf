// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as turn} from 'node:timers/promises';
import {journeyPool} from '../dist/journey/pool.js';

function fixture(slots,initial) {
  const stop=new AbortController(),running=new Map(),started=[];
  const pacer={signal:stop.signal,deadline:performance.now()+60_000,snapshot:()=>({paused:false}),
    control:{capabilities:[],apply:async()=>({status:'applied'})}};
  const pool=journeyPool(pacer,[...Array(slots).keys()],initial,(slot,_first,retire,admit)=>new Promise((resolve,reject)=>{
    running.set(slot,()=>{running.delete(slot);reject(Error('slot '+slot+' failed'));});
    retire.addEventListener('abort',()=>{running.delete(slot);resolve();});
    started.push(slot);
    admit();
  }));
  const done=pool.run().then(()=>'ended',error=>error.message);
  return {stop,running,started,done,
    async fail(slot){running.get(slot)();await turn();},
    resize:target=>pool.control.apply({kind:'concurrency',target},new AbortController().signal),
    live:()=>[...running.keys()].sort()};
}

test('scaling down after a failure runs the target on healthy slots',{timeout:5000},async()=>{
  const {running,started,done,fail,resize,live,stop}=fixture(3,3);
  await fail(0);
  assert.deepEqual(live(),[1,2],'a failure alone starts nothing');
  const receipt=await resize(1);
  assert.deepEqual([receipt.status,receipt.observed.active,live()],['applied',1,[1]]);
  assert.deepEqual(started,[0,1,2]);
  stop.abort();
  assert.equal(await done,'slot 0 failed');
  assert.equal(running.size,0);
});

test('a resize uses a spare slot for a failed one and reports partial without one',{timeout:5000},async()=>{
  const {done,fail,resize,live,stop}=fixture(3,2);
  await fail(0);
  assert.deepEqual(live(),[1]);
  assert.equal((await resize(2)).status,'applied');
  assert.deepEqual(live(),[1,2]);
  const full=await resize(3);
  assert.deepEqual([full.status,full.observed.active,full.reason],['partial',2,'Failed virtual users are not restarted']);
  stop.abort();
  assert.equal(await done,'slot 0 failed');
});

test('a resize with every slot failed ends the run',{timeout:5000},async()=>{
  const {done,fail,resize}=fixture(2,2);
  await resize(1);
  await fail(0);
  assert.equal(await done,'slot 0 failed');
  assert.equal((await resize(2)).status,'rejected');
});
