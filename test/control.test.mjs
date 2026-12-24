// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { CohortController } from '../dist/control.js';

async function until(predicate, timeout=3000) {
  const end=Date.now()+timeout;
  while (!predicate()) { if(Date.now()>end) throw Error('Timed out waiting for target observation'); await new Promise(resolve=>setTimeout(resolve,5)); }
}
async function barrier(t) {
  const calls=[];
  const server=createServer((req,res)=>{ const url=new URL(req.url,'http://fixture'); calls.push({worker:url.searchParams.get('worker'), item:Number(url.searchParams.get('item')), state:Number(url.searchParams.get('state')), release:()=>{if(!res.writableEnded) res.end('ok');}}); });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>{ for(const call of calls) call.release(); server.closeAllConnections(); server.close(); });
  return {calls, url:`http://127.0.0.1:${server.address().port}`};
}
const command=(revision,kind,extra={})=>({runId:'run',sessionId:'session',revision,previousRevision:revision-1,correlationId:`c${revision}`,kind,deadlineMs:1000,...extra});

test('grows and drains actual workers, preserves state, pauses, resumes and assigns finite work once', async t=>{
  const target=await barrier(t);
  const controller=new CohortController({runId:'run',sessionId:'session',runnerId:'r1',scenarioId:'s1',cases:[0,1,2,3,4,5,6],throughputUnit:'iterations/s',execute:async(item,ctx)=>{ctx.state.count=(ctx.state.count??0)+1; await fetch(`${target.url}/?worker=${ctx.workerId}&item=${item}&state=${ctx.state.count}`,{signal:ctx.signal});}});
  controller.start(2); await until(()=>target.calls.length===2);
  const first=target.calls[0].worker;
  assert.equal((await controller.command(command(1,'concurrency',{target:4}))).status,'applied');
  await until(()=>target.calls.length===4);
  assert.equal(new Set(target.calls.map(c=>c.worker)).size,4);
  const down=controller.command(command(2,'concurrency',{target:1})); let settled=false; down.then(()=>{settled=true;});
  await until(()=>controller.snapshot().draining===3); assert.equal(settled,false);
  for(const call of target.calls.slice(1,4)) call.release();
  assert.equal((await down).status,'applied');
  assert.deepEqual(controller.snapshot().workers.map(w=>w.id),[first]);
  const pause=controller.command(command(3,'pause')); await until(()=>controller.snapshot().paused);
  target.calls[0].release(); assert.equal((await pause).status,'applied');
  await new Promise(resolve=>setTimeout(resolve,30)); assert.equal(target.calls.length,4);
  assert.equal((await controller.command(command(4,'resume'))).status,'applied');
  for(let n=5;n<=7;n++){await until(()=>target.calls.length===n); target.calls[n-1].release();}
  await controller.finished;
  assert.deepEqual(target.calls.map(c=>c.item).sort((a,b)=>a-b),[0,1,2,3,4,5,6]);
  assert.ok(target.calls.slice(4).every(c=>c.worker===first));
  assert.deepEqual(target.calls.filter(c=>c.worker===first).map(c=>c.state),[1,2,3,4]);
  assert.equal(controller.snapshot().throughputUnit,'iterations/s');
});

test('fences sessions, coalesces retries and reports timeout without killing in-flight work', async t=>{
  const target=await barrier(t); const persisted=[];
  const controller=new CohortController({runId:'run',sessionId:'session',runnerId:'r1',scenarioId:'s1',cases:[0,1,2],throughputUnit:'requests/s',persistRevision:async revision=>{persisted.push(revision);},execute:async(item,ctx)=>{await fetch(`${target.url}/?worker=${ctx.workerId}&item=${item}&state=1`,{signal:ctx.signal});}});
  controller.start(2); await until(()=>target.calls.length===2);
  assert.equal((await controller.command(command(1,'concurrency',{target:1,sessionId:'old',correlationId:'old-command'}))).status,'rejected');
  const cmd=command(1,'concurrency',{target:1,deadlineMs:25});
  const [a,b]=await Promise.all([controller.command(cmd),controller.command(cmd)]);
  assert.equal(a.status,'timeout'); assert.deepEqual(a,b); assert.deepEqual(persisted,[1]);
  assert.equal(controller.snapshot().busy,2);
  assert.equal((await controller.command({...cmd,target:2})).status,'rejected');
  assert.equal((await controller.command(command(2,'pause',{previousRevision:0,correlationId:'stale'}))).status,'rejected');
  target.calls[1].release(); await until(()=>controller.snapshot().draining===0);
  const stop=controller.command(command(2,'stop')); await until(()=>controller.snapshot().stopped); target.calls[0].release();
  assert.equal((await stop).status,'applied'); await controller.finished;
  assert.equal(target.calls.length,2);
});

test('reports unsupported or wrong-scope controls and handles a force stop', async t=>{
  const target=await barrier(t);
  const controller=new CohortController({runId:'run',sessionId:'session',runnerId:'r1',scenarioId:'s1',cases:[0,1],throughputUnit:'iterations/s',execute:async(item,ctx)=>{await fetch(`${target.url}/?worker=${ctx.workerId}&item=${item}&state=1`,{signal:ctx.signal});}});
  controller.start(1); await until(()=>target.calls.length===1);
  const wrong=await controller.command(command(1,'concurrency',{target:2,selector:{runnerId:'other'},correlationId:'wrong'})); assert.equal(wrong.status,'rejected');
  const unsupported=await controller.command(command(1,'native-control',{correlationId:'native'})); assert.equal(unsupported.status,'rejected'); assert.equal(unsupported.mechanism,'unsupported');
  const force=await controller.command(command(1,'stop',{mode:'force'}));
  assert.equal(force.status,'applied',force.message); await controller.finished;
  assert.equal(controller.snapshot().failed,1); assert.equal(target.calls.length,1);
});

test('superseded drain yields partial and persistence failures never change admission', async t=>{
  const target=await barrier(t); let fail=true;
  const controller=new CohortController({runId:'run',sessionId:'session',runnerId:'r1',scenarioId:'s1',cases:[0,1,2],throughputUnit:'iterations/s',persistRevision:async()=>{if(fail) throw Error('unavailable')},execute:async(item,ctx)=>{await fetch(`${target.url}/?worker=${ctx.workerId}&item=${item}&state=1`,{signal:ctx.signal});}});
  controller.start(2); await until(()=>target.calls.length===2);
  assert.equal((await controller.command(command(1,'pause',{correlationId:'persist-fail'}))).status,'rejected');
  assert.equal(controller.snapshot().revision,0); assert.equal(controller.snapshot().paused,false); fail=false;
  const down=controller.command(command(1,'concurrency',{target:1})); await until(()=>controller.snapshot().draining===1);
  const pause=controller.command(command(2,'pause')); assert.equal((await down).status,'partial');
  target.calls[0].release(); target.calls[1].release(); assert.equal((await pause).status,'applied');
  const stop=controller.command(command(3,'stop')); assert.equal((await stop).status,'applied'); await controller.finished;
});

test('fleet receipts distinguish partial coverage and upward-rounded targets', async()=>{
  const {runnerTarget, aggregateReceipts}=await import('../dist/control.js');
  assert.equal(runnerTarget(5,2),3); assert.equal(runnerTarget(0,3),1);
  assert.throws(()=>runnerTarget(1,0));
  const receipt={runId:'run',sessionId:'session',revision:1,correlationId:'c1',status:'applied',observed:{runnerId:'one'}};
  assert.equal(aggregateReceipts(['one','two'],[receipt]).status,'partial');
  assert.equal(aggregateReceipts(['one'],[receipt]).status,'applied');
  assert.equal(aggregateReceipts(['one'],[{...receipt,status:'timeout'}]).status,'partial');
});

test('exposes operation failures and does not retry their assigned cases', async()=>{
  const attempted=[];
  const controller=new CohortController({runId:'run',sessionId:'session',runnerId:'r1',scenarioId:'s1',cases:['bad','ok'],throughputUnit:'cases/s',execute:async(value)=>{attempted.push(value); if(value==='bad') throw Error('operation failed');}});
  controller.start(1); await controller.finished;
  assert.deepEqual(attempted,['bad','ok']);
  assert.equal(controller.snapshot().failed,1);
  assert.match(controller.failures[0].error.message,/operation failed/);
});

test('retirement waits for native cleanup and retries failure without acknowledging early', async()=>{
 let tries=0;let release;const cleanup=new Promise(resolve=>{release=resolve});const persisted=[];
 const controller=new CohortController({runId:'run',sessionId:'session',runnerId:'r1',scenarioId:'s1',createWork:i=>i,throughputUnit:'iterations/s',persistRevision:async revision=>persisted.push(revision),execute:async(_,ctx)=>{await new Promise(resolve=>ctx.signal.addEventListener('abort',resolve,{once:true}));},retire:async ctx=>{assert.equal(ctx.signal.aborted,true);tries++;if(tries===1)throw Error('cleanup transient');await cleanup;}});
 controller.start(1);const stop=await controller.command(command(1,'stop',{mode:'force',deadlineMs:30}));assert.equal(stop.status,'timeout');assert.equal(controller.snapshot().workers.length,1);assert.equal(controller.snapshot().retirementFailures,1);assert.deepEqual(persisted,[1]);assert.equal((await controller.command(command(1,'stop',{mode:'force',deadlineMs:30}))).status,'timeout');
 await until(()=>tries>=2);release();await controller.finished;assert.equal(controller.snapshot().workers.length,0);assert.equal(tries,2);
});

test('finite cohort is not complete until native retirement finishes',async()=>{
 let release;const cleanup=new Promise(resolve=>{release=resolve});let entered=false;
 const controller=new CohortController({runId:'run',sessionId:'session',runnerId:'r1',scenarioId:'s1',cases:['one'],throughputUnit:'cases/s',execute:async()=>{},retire:async()=>{entered=true;await cleanup;}});
 controller.start(1);await until(()=>entered);assert.equal(controller.snapshot().complete,false);let done=false;controller.finished.then(()=>{done=true});await new Promise(r=>setTimeout(r,20));assert.equal(done,false);release();await controller.finished;assert.equal(controller.snapshot().complete,true);
});

test('exact runner allocation preserves zero, odd and large totals',async()=>{
  const {exactRunnerTarget}=await import('@maxoperf/miniperf');
  for(const total of [0,1,3,7,100,Number.MAX_SAFE_INTEGER]){
    for(let count=1;count<=32;count++){
      const values=Array.from({length:count},(_,i)=>exactRunnerTarget(total,count,i));
      assert.equal(values.reduce((a,b)=>a+b),total);
      assert.ok(Math.max(...values)-Math.min(...values)<=1);
    }
  }
  for(const args of [[-1,2,0],[1,0,0],[3,2,2],[4,2,-1],[1,2,.5]])assert.throws(()=>exactRunnerTarget(...args));
});

test('a force stop escalates a pending graceful stop and aborts the stuck workers', async t=>{
  const target=await barrier(t);
  const controller=new CohortController({runId:'run',sessionId:'session',runnerId:'r1',scenarioId:'s1',cases:[0,1],throughputUnit:'iterations/s',execute:async(item,ctx)=>{await fetch(`${target.url}/?worker=${ctx.workerId}&item=${item}&state=0`,{signal:ctx.signal}).catch(()=>{});}});
  controller.start(1); await until(()=>target.calls.length===1);
  const graceful=controller.command(command(1,'stop',{mode:'graceful',deadlineMs:60000}));
  await until(()=>controller.snapshot().stopped);
  assert.equal((await controller.command(command(2,'pause'))).status,'rejected');
  const force=await controller.command(command(2,'stop',{mode:'force',correlationId:'force'}));
  assert.equal(force.status,'applied',force.message);
  assert.equal((await controller.command(command(3,'stop',{mode:'force',correlationId:'force2'}))).status,'rejected');
  await controller.finished; await graceful;
});
