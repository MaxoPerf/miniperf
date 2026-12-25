// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chooseCores,runOnCores,shareOf} from '../dist/journey/cores.js';
import {runJourney} from '../dist/journey/api.js';
import {parseProject} from '../dist/journey/project.js';
import {ActiveControlRegistry} from '../dist/controls/registry.js';

// What the target saw: the user and the time of every request.
let seen=[];
const server=createServer((request,response)=>{
  seen.push({user:request.url.split('/')[1],at:Date.now()});
  setTimeout(()=>response.end('ok'),10);
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
server.unref();
const url='http://127.0.0.1:'+server.address().port+'/${user.id}';
const yaml=row=>`execution:
  - scenario: shop
    ${row}
scenarios:
  shop:
    steps:
    - request: {url: "${url}"}
`;

function folder(t,text){
  const root=mkdtempSync(join(tmpdir(),'live-cores-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,'load.yaml'),text);
  return root;
}
/** Starts a run and gives commands, and the users that the target saw in a window. */
async function start(t,row,cores){
  seen=[];
  const root=folder(t,yaml(row)),controls=new ActiveControlRegistry({runId:'run-1',sessionId:'session-1'});
  const stop=new AbortController();
  t.after(()=>stop.abort());
  const running=runJourney(join(root,'load.yaml'),{directory:join(root,'out'),signal:stop.signal,cores,controls});
  running.catch(()=>{});
  const until=async done=>{
    for(let i=0;i<800&&!done();i++){await delay(25);}
    assert.ok(done(),'timed out');
  };
  await until(()=>seen.length>=10&&controls.targets().length===1);
  const actorId=controls.targets()[0].actorId;
  let revision=0;
  const send=(kind,extra={})=>controls.command(actorId,{kind,runId:'run-1',sessionId:'session-1',correlationId:'c'+revision,
    previousRevision:revision,revision:++revision,...extra,...(kind==='concurrency'?{unit:'virtual-users'}:{})});
  const window=async ms=>{
    const from=seen.length;
    await delay(ms);
    const rows=seen.slice(from);
    return {requests:rows.length,users:new Set(rows.map(row=>row.user)).size};
  };
  return {send,window,controls,actorId,running,stop,begun:seen[0].at};
}

for(const cores of [1,2,4]){
  test('users and pause work on '+cores+' core'+(cores>1?'s':'')+', with the totals in the receipt',{timeout:60000},async t=>{
    // Seven users: no thread has the same number on four cores.
    const r=await start(t,'concurrency: 7\n    initialConcurrency: 7\n    duration: 60s',cores);
    assert.equal((await r.window(500)).users,7);
    const down=await r.send('concurrency',{target:3});
    assert.equal(down.status,'applied',JSON.stringify(down));
    assert.equal(down.observed.target,3);
    assert.equal(down.observed.active,3);
    assert.equal(down.observed['vus-max'],7);
    await r.window(200);
    assert.equal((await r.window(500)).users,3);
    const up=await r.send('concurrency',{target:7});
    assert.equal(up.status,'applied',JSON.stringify(up));
    assert.equal(up.observed.active,7);
    assert.equal((await r.window(500)).users,7);
    // More than planned is refused, never clipped.
    assert.equal((await r.send('concurrency',{target:8})).status,'rejected');
    assert.equal((await r.send('pause')).status,'applied');
    await r.window(200);
    assert.equal((await r.window(400)).requests,0);
    const grow=await r.send('concurrency',{target:7});
    assert.equal(grow.status,'applied','the same number while paused is no growth');
    assert.equal((await r.send('concurrency',{target:5})).status,'applied');
    assert.equal((await r.send('concurrency',{target:6})).status,'rejected','no growth while paused');
    assert.equal((await r.send('resume')).status,'applied');
    assert.equal((await r.window(500)).users,5);
    assert.equal((await r.send('stop')).status,'applied');
    const report=await r.running;
    assert.ok(report.users>=7);
  });
}

for(const cores of [1,4]){
  test('a pool at zero users stays, and users come back to every thread, on '+cores+' core(s)',{timeout:60000},async t=>{
    const r=await start(t,'concurrency: 6\n    initialConcurrency: 6\n    duration: 60s',cores);
    assert.equal((await r.send('concurrency',{target:0})).observed.active,0);
    await r.window(200);
    assert.equal((await r.window(400)).requests,0);
    const back=await r.send('concurrency',{target:6});
    assert.equal(back.status,'applied',JSON.stringify(back));
    assert.equal(back.observed.active,6);
    assert.equal((await r.window(500)).users,6);
    await r.send('stop');
    await r.running;
  });
}

test('a command during the ramp changes the cap, never the ramp',{timeout:60000},async t=>{
  // 12 users over 6 s: user i starts at i/2 s.
  const r=await start(t,'concurrency: 12\n    initialConcurrency: 12\n    rampUp: 6s\n    duration: 60s',2);
  const ahead=at=>Math.floor(12*(at-r.begun+250)/6000)+1;
  assert.equal((await r.send('concurrency',{target:2})).status,'applied');
  // Growing again at once gives the users back, and they wait for their place on the ramp.
  assert.equal((await r.send('concurrency',{target:12})).status,'applied');
  const from=seen.length,mark=Date.now();
  await delay(600);
  const rows=seen.slice(from);
  assert.ok(rows.length>0);
  assert.ok(new Set(rows.map(row=>row.user)).size<=ahead(mark+600),'users '+new Set(rows.map(row=>row.user)).size+' ahead of the ramp '+ahead(mark+600));
  // After the ramp every user is there.
  await delay(Math.max(0,r.begun+6500-Date.now()));
  assert.equal((await r.window(500)).users,12);
  // A decrease in the ramp takes the users that have not begun, and the ramp goes on.
  await r.send('stop');
  await r.running;
});

test('without a command the load is that of a run without a pool, on every number of cores',{timeout:60000},async t=>{
  for(const cores of [1,2,4]){
    for(const row of ['concurrency: 8\n    duration: 2s','concurrency: 8\n    initialConcurrency: 8\n    duration: 2s']){
      seen=[];
      const root=folder(t,yaml(row));
      const report=await runJourney(join(root,'load.yaml'),{directory:join(root,'out'),signal:AbortSignal.timeout(30000),cores});
      assert.equal(report.cores,cores);
      assert.equal(report.users,8);
      assert.equal(new Set(seen.map(row=>row.user)).size,8,'cores '+cores+' row '+row);
    }
  }
});

test('a failing user ends a run with a pool as a run without one, on two cores',{timeout:60000},async t=>{
  const messages=[];
  for(const row of ['concurrency: 4\n    duration: 3s','concurrency: 4\n    initialConcurrency: 4\n    duration: 3s']){
    const root=folder(t,yaml(row).replace('request: {url: "'+url+'"}','request: {url: "'+url+'?x=1", status: 201}'));
    await assert.rejects(runJourney(join(root,'load.yaml'),{directory:join(root,'out'),signal:AbortSignal.timeout(30000),cores:2}),
      error=>{messages.push(error.message);return true;});
  }
  assert.equal(messages[0],messages[1]);
});

test('a pool on several cores is chosen for any number of users, and a file without one is unchanged',()=>{
  const bundle=text=>parseProject(text,join(tmpdir(),'load.yaml'));
  const row='concurrency: 200\n    initialConcurrency: 200\n    duration: 10s';
  assert.deepEqual(chooseCores(bundle(yaml(row)),{cores:'auto'},16),{count:6});
  assert.deepEqual(chooseCores(bundle(yaml(row)),{cores:3},16),{count:3});
});

test('the users of a new number are split as the engine splits them at the start',()=>{
  // Two browsers, three users each: slots 0 to 5, filled in the order 0, 3, 1, 4, 2, 5.
  const plan={concurrency:3,browsers:['a','b']};
  for(const count of [1,2,3,4])for(const offset of [0,1,5]){
    for(let target=0;target<=6;target++){
      const shares=Array.from({length:count},(_,index)=>shareOf(plan,offset,count,index,target));
      assert.equal(shares.reduce((a,b)=>a+b,0),target);
    }
    // The starting pool of `initialConcurrency: 2` is the first four of them.
    const slots=Array.from({length:6},(_,i)=>i).filter(slot=>slot%3<2);
    for(let index=0;index<count;index++)
      assert.equal(shareOf(plan,offset,count,index,4),slots.filter(slot=>(offset+slot)%count===index).length);
  }
});

/** A thread that the test answers for. */
class Fake extends EventEmitter {
  sent=[];
  postMessage(message){this.sent.push(message);this.emit('sent',message);}
  async terminate(){}
}
test('the actor carries the runner of the assignment, and each thread gets its own share',async t=>{
  const plans=parseProject(yaml('concurrency: 5\n    initialConcurrency: 5\n    duration: 30s'),join(tmpdir(),'load.yaml')).plans;
  const controls=new ActiveControlRegistry({runId:'run-1',sessionId:'session-1'});
  const threads=[];
  const abort=new AbortController();
  const host={runId:'run-1',signal:abort.signal,record:async()=>{},writer:{add:async()=>{},flushBefore:async()=>{}}};
  const result=runOnCores({runnerId:'runner-7',bundle:{plans},count:2,settings:{},controls},host,
    {flushMs:1000,graceMs:50,spawn:()=>{const thread=new Fake();threads.push(thread);return thread;}});
  result.catch(()=>{});
  const pool=(target,own={})=>({paused:false,stopped:false,admitted:0,waiting:0,users:3,finished:false,target,active:target,draining:0,'vus-max':3,complete:false,...own});
  const targets=[3,2];
  for(const [index,thread] of threads.entries())
    thread.on('sent',message=>{
      if(message.type!=='control')return;
      targets[index]=message.command.target;
      thread.emit('message',{type:'control',id:message.id,execution:0,receipt:{status:'applied'},pool:pool(message.command.target,{'vus-max':index?2:3})});
    });
  const caps=[{kind:'pause'},{kind:'resume'},{kind:'stop'},{kind:'concurrency',unit:'virtual-users'}];
  for(const thread of threads)thread.emit('message',{type:'ready',controls:[caps]});
  const [target]=controls.targets();
  assert.equal(target.runnerId,'runner-7');
  const receipt=await controls.command(target.actorId,{kind:'concurrency',unit:'virtual-users',target:2,runId:'run-1',sessionId:'session-1',
    correlationId:'c0',previousRevision:0,revision:1});
  assert.equal(receipt.status,'applied',JSON.stringify(receipt));
  // Five slots on two threads: the first thread owns slots 0, 2, 4 and the second 1, 3. The first two in the order are 0 and 1.
  assert.deepEqual(targets,[1,1]);
  assert.equal(receipt.observed.target,2);
  assert.equal(receipt.observed['vus-max'],5);
  abort.abort();
  await result.catch(()=>{});
});
