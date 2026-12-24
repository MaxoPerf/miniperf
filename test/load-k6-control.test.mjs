// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createK6Control } from '../dist/executors/load/k6-control.js';
import { ActiveControlRegistry } from '../dist/controls/registry.js';
const binary=process.env.MINIPERF_NATIVE_K6_BINARY;
async function until(fn,timeout=10000){const end=Date.now()+timeout;while(!fn()){if(Date.now()>end)throw Error('Target observation timed out');await new Promise(r=>setTimeout(r,20));}}
const cmd=(revision,kind,extra={})=>({runId:'run',sessionId:'session',revision,previousRevision:revision-1,correlationId:`c${revision}`,kind,deadlineMs:3000,...extra});
test('native externally-controlled k6 changes VUs and pauses at safe boundaries',{skip:!binary && 'Set MINIPERF_NATIVE_K6_BINARY to the pinned real k6 executable'},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'real-k6-control-')); t.after(()=>rm(dir,{recursive:true,force:true}));
 const active=[];let closed=0; const server=createServer((req,res)=>{const u=new URL(req.url,'http://fixture');let done=false;res.on('close',()=>{if(!done)closed++});active.push({worker:u.searchParams.get('vu'),iteration:Number(u.searchParams.get('iteration')),isActive:()=>!done,release:()=>{if(!done){done=true;res.end('ok')}}});});
 server.listen(0,'127.0.0.1'); await once(server,'listening');t.after(()=>{active.forEach(x=>x.release());server.closeAllConnections();server.close();});
 const reservation=createServer(); reservation.listen(0,'127.0.0.1'); await once(reservation,'listening'); const port=reservation.address().port; await new Promise(resolve=>reservation.close(resolve));
 const path=join(dir,'work.js');await writeFile(path,`import http from 'k6/http'; export const options={scenarios:{live:{executor:'externally-controlled',vus:2,maxVUs:4,duration:'1m'}}}; let iteration=0; export default function(){iteration++;http.get('http://127.0.0.1:${server.address().port}/?vu='+__VU+'&iteration='+iteration,{timeout:'30s'});}`);
 const process=spawn(binary,['run','--quiet','--address',`127.0.0.1:${port}`,path],{stdio:'ignore'}); t.after(async()=>{if(process.exitCode===null && process.signalCode===null){const exited=once(process,'close'); process.kill('SIGKILL'); await exited;}});
 await until(()=>active.length===2); const limited=await createK6Control({origin:`http://127.0.0.1:${port}`,maxVUs:4,externallyControlled:true});
 assert.deepEqual(limited.capabilities,[{kind:'concurrency',direction:'increase-only'}]); assert.equal((await limited.apply(cmd(1,'concurrency',{target:1}),new AbortController().signal)).status,'rejected'); assert.equal(closed,0);
 const controller=await createK6Control({origin:`http://127.0.0.1:${port}`,maxVUs:4,externallyControlled:true,waitForIdle:async signal=>{while(active.some(x=>x.isActive())){signal.throwIfAborted();await new Promise(r=>setTimeout(r,10));}}});
 const registry=new ActiveControlRegistry({runId:'run',sessionId:'session'}); registry.registerNative('k6',{runnerId:'r',scenarioId:'s'},controller); registry.registerNative('limited',{runnerId:'r',scenarioId:'s'},limited);
 await registry.refreshRevisions();await registry.refreshSnapshots();assert.equal(registry.targets().find(target=>target.actorId==='limited').observed.vus,2);
 assert.equal((await registry.command('limited',cmd(1,'concurrency',{target:4}))).status,'applied'); await until(()=>active.length===4);
 assert.equal((await registry.command('k6',cmd(1,'concurrency',{target:4}))).status,'applied'); await until(()=>active.length===4);
 const shrink=registry.command('k6',cmd(2,'concurrency',{target:1,deadlineMs:1500})); await new Promise(r=>setTimeout(r,150)); assert.equal(closed,0);
 active.forEach(x=>x.release()); const receipt=await shrink; assert.equal(receipt.status,'applied'); assert.equal(closed,0);
 await until(()=>active.length>4); assert.ok(active.slice(0,4).some(x=>x.worker===active[4].worker)); assert.equal(active[4].iteration,2); const pause=registry.command('k6',cmd(3,'pause')); await new Promise(r=>setTimeout(r,100)); active.forEach(x=>x.release()); assert.equal((await pause).status,'applied');
 const count=active.length; await new Promise(r=>setTimeout(r,200)); assert.equal(active.length,count);
 assert.equal((await registry.command('k6',cmd(4,'resume'))).status,'applied'); await until(()=>active.length>count);
 assert.equal(registry.history('k6').length,4);
});

test('requires a loopback origin, compatible scenario, and an independent drain observer',async t=>{
 await assert.rejects(createK6Control({origin:'http://0.0.0.0:6565',maxVUs:4,externallyControlled:true}),/loopback/);
 await assert.rejects(createK6Control({origin:'http://127.0.0.1:6565',maxVUs:4}),/externally-controlled/);
 let patches=0; const server=createServer((req,res)=>{if(req.method==='PATCH') patches++; res.setHeader('content-type','application/json'); res.end(JSON.stringify({data:{attributes:{running:true,vus:4,'vus-max':4,paused:false}}}));}); server.listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>server.close());
 const control=await createK6Control({origin:`http://127.0.0.1:${server.address().port}`,maxVUs:4,externallyControlled:true});
 assert.deepEqual(control.capabilities,[{kind:'concurrency',direction:'increase-only'}]);
 const result=await control.apply(cmd(1,'concurrency',{target:1}),new AbortController().signal);
 assert.equal(result.status,'rejected');assert.match(result.reason,/observer/);assert.equal(patches,0);
});

test('native snapshot reads current VUs and rejects a stopped or malformed endpoint',async t=>{
 let running=true, vus=2;const server=createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({data:{attributes:{running,vus,'vus-max':4,paused:false}}}));});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
 const control=await createK6Control({origin:`http://127.0.0.1:${server.address().port}`,maxVUs:4,externallyControlled:true});assert.equal((await control.snapshot(new AbortController().signal)).vus,2);
 vus=3;assert.equal((await control.snapshot(new AbortController().signal)).vus,3);running=false;await assert.rejects(control.snapshot(new AbortController().signal),/no longer running/);
});
