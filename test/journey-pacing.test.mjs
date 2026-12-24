// tier: unit
import {mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {executeProject} from '../dist/journey/engine.js';
import {parseProject} from '../dist/journey/project.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {createPacer, parsePacing} from '../dist/journey/pacing.js';

function pacer(row, users=1, signal=new AbortController().signal) {
  return createPacer(parsePacing(row),users,signal);
}

test('normalizes duration and hold-after-ramp with an optional iteration ceiling',()=>{
  assert.deepEqual(parsePacing({}),{iterations:1,rampMs:0,durationMs:null,arrivalRate:null});
  assert.deepEqual(parsePacing({'ramp-up':'1m30s','hold-for':0.25,arrivalRate:2.5}),
    {iterations:null,rampMs:90000,durationMs:90250,arrivalRate:2.5});
  assert.deepEqual(parsePacing({'ramp-up':'20ms',duration:1,iterations:3}),
    {iterations:3,rampMs:20,durationMs:1000,arrivalRate:null});
  assert.equal(parsePacing({'ramp-up':'1s'}).iterations,1);
});

test('rejects invalid limits before starting any users',()=>{
  for(const row of [{duration:1,'hold-for':1},{'hold-for':0},{duration:0},{'ramp-up':''},
    {'ramp-up':-1},{'ramp-up':2,duration:1},{duration:'never'},{duration:1e30},
    {iterations:null},{iterations:0},{iterations:1.5},{iterations:'1'},
    {arrivalRate:0},{arrivalRate:null},{arrivalRate:Infinity},{arrivalRate:'2'}])
    assert.throws(()=>parsePacing(row),/duration|hold-for|ramp-up|iterations|arrivalRate/);
  assert.throws(()=>pacer({},0),/users/);
});

test('fixed iterations apply to each user and fresh plans are independent',async()=>{
  for(let run=0;run<2;run++) {
    const {admit}=pacer({iterations:2},3);
    await Promise.all([0,1,2].map(async id=>{
      assert.equal(await admit(id,1),true);
      assert.equal(await admit(id,2),true);
      assert.equal(await admit(id,3),false);
    }));
    await assert.rejects(admit(3,1),/user/);
    await assert.rejects(admit(0,0),/iteration/);
  }
});

test('ramp does not put a late user ahead of an earlier one',async()=>{
  const start=performance.now();
  const {admit}=pacer({'ramp-up':'80ms',arrivalRate:500},2);
  const order=[];
  await Promise.all([1,0].map(async i=>{
    assert.equal(await admit(i,1),true);
    order.push(i);
  }));
  assert.deepEqual(order,[0,1]);
  assert.ok(performance.now()-start>=39);
});

test('arrival budget is shared, FIFO, and bounded to one pending request per user',async()=>{
  const start=performance.now();
  const {admit}=pacer({arrivalRate:40},4);
  const order=[];
  const jobs=[0,1,2,3].map(async i=>{
    assert.equal(await admit(i,1),true);
    order.push(i);
  });
  await assert.rejects(admit(3,1),/pending/);
  await Promise.all(jobs);
  assert.deepEqual(order,[0,1,2,3]);
  assert.ok(performance.now()-start>=74);
});

test('deadline drains active work and releases long rate waits without aborting',async()=>{
  const {signal}=new AbortController();
  const {admit}=pacer({duration:'50ms',arrivalRate:0.1},2,signal);
  assert.equal(await admit(0,1),true);
  const active=delay(60,'completed',{signal});
  assert.equal(await admit(1,1),false);
  assert.equal(await active,'completed');
  assert.equal(await admit(0,2),false);
  assert.equal(signal.aborted,false);
  assert.equal(getEventListeners(signal,'abort').length,0);
});

test('abort interrupts ramp, rate and queued waits without surviving timers',async()=>{
  for(const config of [{'ramp-up':'10d'},{arrivalRate:0.0000001}]) {
    const controller=new AbortController();
    const {admit}=pacer(config,32,controller.signal);
    await admit(0,1);
    const jobs=Array.from({length:31},(_,i)=>admit(i+1,1));
    await delay(5);
    controller.abort();
    for(const result of await Promise.allSettled(jobs)) {
      assert.equal(result.status,'rejected');
      assert.equal(result.reason.name,'AbortError');
    }
    await assert.rejects(admit(0,2),{name:'AbortError'});
    assert.equal(getEventListeners(controller.signal,'abort').length,0);
  }
});

// feature: executionKeys/duration
test('zero-work duration runs yield to cancellation',async()=>{
  const controller=new AbortController();
  const {admit}=pacer({duration:2},1,controller.signal);
  const timer=setImmediate(()=>controller.abort());
  try {
    await assert.rejects(async()=>{
      for(let i=1;await admit(0,i);i++) {}
    },{name:'AbortError'});
  } finally {clearImmediate(timer);}
});

test('fixed count and deadline use the first limit reached',async()=>{
  const {admit}=pacer({duration:'1d',iterations:1});
  assert.equal(await admit(0,1),true);
  assert.equal(await admit(0,2),false);
  const timed=pacer({'hold-for':'5ms',iterations:3});
  await delay(15);
  assert.equal(await timed.admit(0,1),false);
});

test('YAML plans share one rate across the browser matrix and reset on rerun',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.pacing-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const plan=parseProject(`
execution:
  - scenario: shop
    concurrency: 2
    iterations: 2
    rampUp: 10ms
    arrivalRate: 50
scenarios:
  shop:
    browsers: [chrome, firefox]
    steps:
      - assert: "iteration.id <= 2"
`,join(root,'shop.yaml'));
  for(const name of ['first','second']) {
    const start=performance.now();
    const result=await executeProject(plan,{directory:join(root,name),signal:new AbortController().signal});
    assert.equal(result.users,4);
    assert.equal(result.completed,8);
    assert.equal(result.failed,0);
    assert.ok(performance.now()-start>=139);
  }
});

test('partition ramp uses global slots even when the previous execution rotated ownership',async()=>{
  const start=performance.now();
  const {admit}=createPacer(parsePacing({'ramp-up':'500ms'}),2,new AbortController().signal,
    undefined,{first:1,stride:2,total:5,start});
  const times=await Promise.all([0,1].map(async index=>{
    assert.equal(await admit(index,1),true);
    return performance.now()-start;
  }));
  assert.ok(times[0]>=99 && times[1]>=299);
});

test('a late partition skips missed rate slots instead of catching up',async()=>{
  const now=performance.now();
  const {admit}=createPacer(parsePacing({arrivalRate:2,duration:'4s'}),1,new AbortController().signal,
    undefined,{first:0,stride:2,total:2,start:now-1550});
  assert.equal(await admit(0,1),true);
  assert.ok(performance.now()-now>=449);
  assert.equal(await admit(0,2),true);
  assert.ok(performance.now()-now>=1449);
});

test('a stalled partition with waiting users skips missed rate slots',async()=>{
  const {admit}=createPacer(parsePacing({arrivalRate:50,duration:3}),4,new AbortController().signal,
    undefined,{first:0,stride:2,total:8,start:performance.now()});
  const admitted=[];
  await Promise.all([0,1,2,3].map(async user=>{
    for(let iteration=1;iteration<=4;iteration++){
      await admit(user,iteration);
      admitted.push(performance.now());
      if(admitted.length===1){const end=performance.now()+500;while(performance.now()<end);}
    }
  }));
  const early=admitted.filter(at=>at-admitted[0]<600).length;
  assert.ok(early<=8,'a backlog of '+early);
});

test('native camelCase timing keys preserve the existing schedule and reject duplicate aliases',()=>{
  const current={rampUp:'2s',holdFor:'10s',arrivalRate:5};
  assert.deepEqual(parsePacing(current),parsePacing({'ramp-up':'2s','hold-for':'10s',arrivalRate:5}));
  assert.equal(parsePacing(current).durationMs,12000);
  assert.throws(()=>parsePacing({...current,'ramp-up':'2s'}),/rampUp.*ramp-up/);
  assert.throws(()=>parsePacing({...current,'hold-for':'1m'}),/holdFor.*hold-for/);
  assert.throws(()=>parsePacing({...current,duration:'10s'}),/duration.*holdFor/);
});

test('a stalled event loop does not move the arrival schedule: missed slots are caught up',async()=>{
  const {admit}=pacer({duration:'1s',arrivalRate:100},4);
  let count=0;
  setTimeout(()=>{for(const end=performance.now()+300;performance.now()<end;);},200);
  await Promise.all([0,1,2,3].map(async id=>{for(let i=1;await admit(id,i);i++)count++;}));
  assert.ok(count>=95&&count<=101,'admitted '+count+' of 100 target');
});

test('a pause is idle time: resuming does not replay the paused slots',async()=>{
  const {admit,control}=pacer({duration:'1s',arrivalRate:100},4);
  let count=0;
  setTimeout(()=>control.apply({kind:'pause'},new AbortController().signal),200);
  setTimeout(()=>control.apply({kind:'resume'},new AbortController().signal),500);
  await Promise.all([0,1,2,3].map(async id=>{for(let i=1;await admit(id,i);i++)count++;}));
  assert.ok(count<=75,'admitted '+count);
});
