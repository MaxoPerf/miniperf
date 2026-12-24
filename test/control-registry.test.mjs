// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { ActiveControlRegistry, FileRevisionStore } from '../dist/controls/registry.js';

test('native controls operate a loopback target, route by actor, persist and notify',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'control-store-')); t.after(()=>rm(dir,{recursive:true,force:true}));
 let rate=1; const server=createServer((req,res)=>{const u=new URL(req.url,'http://fixture'); rate=Number(u.searchParams.get('rate')); res.end(JSON.stringify({rate}));}); server.listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>server.close());
 const store=new FileRevisionStore(dir); const registry=new ActiveControlRegistry({runId:'run',sessionId:'session',store}); const events=[]; registry.subscribe(event=>events.push(event));
 registry.registerNative('worker',{runnerId:'r',scenarioId:'s'},{capabilities:[{kind:'throughput',unit:'requests/s'}],apply:async(command,signal)=>{const result=await fetch(`http://127.0.0.1:${server.address().port}/?rate=${command.target}`,{signal});return {status:'applied',observed:await result.json()};}});
 assert.equal(registry.targets()[0].revision,undefined); await registry.refreshRevisions(); assert.equal(registry.targets()[0].revision,0); assert.deepEqual(registry.targets()[0].capabilities,[{kind:'throughput',unit:'requests/s'}]);
 const cmd={runId:'run',sessionId:'session',revision:1,previousRevision:0,correlationId:'c1',kind:'throughput',target:7,unit:'requests/s'};
 const [one,two]=await Promise.all([registry.command('worker',cmd),registry.command('worker',cmd)]); assert.deepEqual(one,two); assert.equal(one.status,'applied'); assert.equal(rate,7); assert.equal(one.observed.rate,7); assert.equal(events.length,1); assert.equal(registry.targets()[0].observed.rate,7);
 assert.equal((await registry.command('worker',{...cmd,correlationId:'bad',revision:2,previousRevision:1,unit:'iterations/s'})).status,'rejected');
 const resumed=new ActiveControlRegistry({runId:'run',sessionId:'session',store}); resumed.registerNative('worker',{runnerId:'r',scenarioId:'s'},{capabilities:[{kind:'throughput',unit:'requests/s'}],apply:async()=>({status:'applied',observed:{rate}})});
 assert.equal((await resumed.command('worker',{...cmd,correlationId:'stale'})).status,'rejected');
 assert.equal((await resumed.command('worker',{...cmd,revision:2,previousRevision:1,correlationId:'c2'})).status,'applied');
 assert.equal(registry.history('worker').length,2);
});

test('revision file compare-and-set fences concurrent writers and old sessions',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'control-store-')); t.after(()=>rm(dir,{recursive:true,force:true}));
 const a=new FileRevisionStore(dir), b=new FileRevisionStore(dir);
 const result=await Promise.allSettled([a.advance('actor','run','session',0,1),b.advance('actor','run','session',0,1)]);
 assert.equal(result.filter(x=>x.status==='fulfilled').length,1);
 await assert.rejects(a.advance('actor','run','other',1,2));
 assert.equal((await a.read('actor')).revision,1);
});

test('native timeout aborts the handler and yields an honest receipt',async()=>{
 let aborted=false; const registry=new ActiveControlRegistry({runId:'run',sessionId:'session'});
 registry.registerNative('worker',{runnerId:'r',scenarioId:'s'},{capabilities:[{kind:'pause'}],apply:(_,signal)=>new Promise((_,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(Error('aborted'));},{once:true}))});
 const receipt=await registry.command('worker',{runId:'run',sessionId:'session',revision:1,previousRevision:0,correlationId:'timeout',kind:'pause',deadlineMs:10});
 assert.equal(receipt.status,'timeout'); assert.equal(aborted,true); assert.equal(registry.history().length,1);
});

test('native snapshot enables the first control from observed state',async()=>{
 const registry=new ActiveControlRegistry({runId:'run',sessionId:'session'});let observed={vus:2};
 registry.registerNative('worker',{runnerId:'r',scenarioId:'s'},{capabilities:[{kind:'concurrency',direction:'increase-only'}],snapshot:async()=>observed,apply:async command=>({status:'applied',observed:{vus:command.target}})});
 await registry.refreshRevisions();await registry.refreshSnapshots();assert.equal(registry.targets()[0].observed.vus,2);
 const receipt=await registry.command('worker',{runId:'run',sessionId:'session',revision:1,previousRevision:0,correlationId:'c',kind:'concurrency',target:3});assert.equal(receipt.observed.vus,3);
});

test('bounded native snapshots never restore removed actors or overwrite newer receipts',async()=>{
 const registry=new ActiveControlRegistry({runId:'run',sessionId:'session'});let complete;
 registry.registerNative('worker',{runnerId:'r',scenarioId:'s'},{capabilities:[{kind:'concurrency'}],snapshot:()=>new Promise(r=>{complete=r}),apply:async()=>({status:'applied',observed:{vus:3}})});
 await registry.refreshRevisions();const pending=registry.refreshSnapshots(30);await new Promise(r=>setImmediate(r));
 const receipt=await registry.command('worker',{runId:'run',sessionId:'session',revision:1,previousRevision:0,correlationId:'c',kind:'concurrency',target:3});assert.equal(receipt.status,'applied');complete({vus:1});await pending;assert.equal(registry.targets()[0].observed.vus,3);
 const blocked=registry.refreshSnapshots(30);await blocked;assert.equal(registry.targets()[0].observed,undefined);assert.match(registry.targets()[0].observationError,/timed out/i);
 const last=registry.refreshSnapshots(30);await new Promise(r=>setImmediate(r));registry.unregister('worker');complete({vus:5});await last;assert.equal(registry.targets().length,0);
});

test('a non-cooperative snapshot cannot accumulate overlapping requests',async()=>{
 const registry=new ActiveControlRegistry({runId:'run',sessionId:'session'});let calls=0;
 registry.registerNative('worker',{runnerId:'r',scenarioId:'s'},{capabilities:[],snapshot:()=>{calls++;return new Promise(()=>{})},apply:async()=>({status:'rejected',observed:{}})});
 await registry.refreshSnapshots(10);await registry.refreshSnapshots(10);await registry.refreshSnapshots(10);assert.equal(calls,1);assert.match(registry.targets()[0].observationError,/still running/);
});

test('cohort capabilities are explicitly filtered and cannot be invoked when hidden', async()=>{
 const {CohortController}=await import('../dist/control.js');
 const cohort=new CohortController({runId:'run',sessionId:'session',runnerId:'r',scenarioId:'s',createWork:i=>i,throughputUnit:'iterations/s',execute:async(_,ctx)=>new Promise(resolve=>ctx.signal.addEventListener('abort',resolve,{once:true}))});
 const registry=new ActiveControlRegistry({runId:'run',sessionId:'session'});cohort.start(1);registry.registerCohort('actor',cohort,['concurrency','pause','resume','stop']);
 assert.deepEqual(registry.targets()[0].capabilities.map(c=>c.kind),['concurrency','pause','resume','stop']);
 const rejected=await registry.command('actor',{runId:'run',sessionId:'session',revision:1,previousRevision:0,correlationId:'props',kind:'properties',value:{x:1}});assert.equal(rejected.status,'rejected');assert.equal(cohort.snapshot().revision,0);
 const receipt=await registry.command('actor',{runId:'run',sessionId:'session',revision:1,previousRevision:0,correlationId:'stop',kind:'stop',mode:'force',deadlineMs:1000});assert.equal(receipt.status,'applied');await cohort.finished;
});

test('cohort revisions persist before effects and stale retries do not mutate a restarted actor',async t=>{
 const {CohortController}=await import('../dist/control.js');const dir=await mkdtemp(join(tmpdir(),'cohort-revision-'));t.after(()=>rm(dir,{recursive:true,force:true}));const store=new FileRevisionStore(dir);
 const make=()=>new CohortController({runId:'run',sessionId:'session',runnerId:'r',scenarioId:'s',createWork:i=>i,throughputUnit:'iterations/s',execute:async()=>{}});
 const first=make(),registry=new ActiveControlRegistry({runId:'run',sessionId:'session',store});registry.registerCohort('actor',first,['pause','stop']);await registry.refreshRevisions();first.start(0);
 const pause={runId:'run',sessionId:'session',revision:1,previousRevision:0,correlationId:'pause',kind:'pause'};assert.equal((await registry.command('actor',pause)).status,'applied');assert.equal((await store.read('actor')).revision,1);
 const second=make(),restarted=new ActiveControlRegistry({runId:'run',sessionId:'session',store});restarted.registerCohort('actor',second,['pause','stop']);await restarted.refreshRevisions();second.start(0);assert.equal(second.snapshot().revision,1);
 assert.equal((await restarted.command('actor',pause)).status,'rejected');assert.equal(second.snapshot().paused,false);
 const stop={runId:'run',sessionId:'session',revision:2,previousRevision:1,correlationId:'stop',kind:'stop'};assert.equal((await restarted.command('actor',stop)).status,'applied');await second.finished;
 const stopFirst={...stop,correlationId:'first-stop'};assert.equal((await registry.command('actor',stopFirst)).status,'rejected');assert.equal(first.snapshot().stopped,false);
});

test('cohort store failure leaves revision and admission unchanged before a fresh retry',async t=>{
 const {CohortController}=await import('../dist/control.js');const {writeFile,unlink}=await import('node:fs/promises');const dir=await mkdtemp(join(tmpdir(),'cohort-persist-'));t.after(()=>rm(dir,{recursive:true,force:true}));const store=new FileRevisionStore(dir);
 const cohort=new CohortController({runId:'run',sessionId:'session',runnerId:'r',scenarioId:'s',createWork:i=>i,throughputUnit:'iterations/s',execute:async()=>{}});const registry=new ActiveControlRegistry({runId:'run',sessionId:'session',store});registry.registerCohort('actor',cohort,['pause','stop']);await registry.refreshRevisions();cohort.start(0);
 const lock=join(dir,`${Buffer.from('actor').toString('base64url')}.json.lock`);await writeFile(lock,'held');const cmd={runId:'run',sessionId:'session',revision:1,previousRevision:0,correlationId:'failed',kind:'pause'};
 assert.equal((await registry.command('actor',cmd)).status,'rejected');assert.equal(cohort.snapshot().revision,0);assert.equal(cohort.snapshot().paused,false);await unlink(lock);
 assert.equal((await registry.command('actor',{...cmd,correlationId:'retry'})).status,'applied');assert.equal((await store.read('actor')).revision,1);
 assert.equal((await registry.command('actor',{...cmd,revision:2,previousRevision:1,correlationId:'stop',kind:'stop'})).status,'applied');await cohort.finished;
});

test('registry refuses to combine cohort persistence with a second revision store',async t=>{
 const {CohortController}=await import('../dist/control.js');const dir=await mkdtemp(join(tmpdir(),'cohort-persist-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cohort=new CohortController({runId:'run',sessionId:'session',runnerId:'r',scenarioId:'s',cases:[],throughputUnit:'cases/s',execute:async()=>{},persistRevision:async()=>{}});
 const registry=new ActiveControlRegistry({runId:'run',sessionId:'session',store:new FileRevisionStore(dir)});registry.registerCohort('actor',cohort,['stop']);await assert.rejects(registry.refreshRevisions(),/revision store/);
});
