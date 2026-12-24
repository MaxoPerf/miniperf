// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:net';
import { ActiveControlRegistry } from '../dist/controls/registry.js';
import { serveControlIpc } from '../dist/controls/ipc.js';

async function call(path, payload) {return await new Promise((resolve,reject)=>{let response='';const socket=connect(path);socket.on('connect',()=>socket.write(payload));socket.on('data',data=>response+=data);socket.on('error',reject);socket.on('end',()=>resolve(JSON.parse(response)));});}
test('authenticated local control IPC fences scope and routes registered actor',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'control-ipc-')); t.after(()=>rm(dir,{recursive:true,force:true})); const path=join(dir,'control.sock');
 const registry=new ActiveControlRegistry({runId:'run',sessionId:'session'}); registry.registerNative('worker',{runnerId:'r',scenarioId:'s'},{capabilities:[{kind:'pause'}],apply:async()=>({status:'applied',observed:{paused:true}})});
 const server=await serveControlIpc(registry,{path,token:'secret-for-local-control',runId:'run',runnerId:'r'}); t.after(()=>server.close()); assert.equal((await stat(path)).mode & 0o777,0o600);
 const targets=await call(path,JSON.stringify({id:'1',token:'secret-for-local-control',op:'targets'})+'\n'); assert.equal(targets.targets[0].actorId,'worker');
 const cmd={runId:'run',sessionId:'session',revision:1,previousRevision:0,correlationId:'c1',kind:'pause'};
 const result=await call(path,JSON.stringify({id:'2',token:'secret-for-local-control',op:'command',actorId:'worker',command:cmd})+'\n'); assert.equal(result.receipt.status,'applied');
 assert.ok((await call(path,JSON.stringify({id:'3',token:'wrong',op:'targets'})+'\n')).error);
 assert.ok((await call(path,JSON.stringify({id:'4',token:'secret-for-local-control',op:'command',actorId:'worker',command:{...cmd,runId:'other'}})+'\n')).error);
 assert.ok((await call(path,'{bad json}\n')).error);
 await server.close(); await assert.rejects(stat(path));
});
test('refuses existing socket paths and unbounded requests',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'control-ipc-'));t.after(()=>rm(dir,{recursive:true,force:true})); const path=join(dir,'control.sock'); await writeFile(path,'do-not-delete');
 const registry=new ActiveControlRegistry({runId:'run',sessionId:'session'});const options={path,token:'secret-for-local-control',runId:'run',runnerId:'r'};
 await assert.rejects(serveControlIpc(registry,options)); assert.equal(await readFile(path,'utf8'),'do-not-delete');
 await rm(path); const server=await serveControlIpc(registry,options);t.after(()=>server.close());
 assert.ok((await call(path,'x'.repeat(65537)+'\n')).error);
});

test('disconnect cancels queued requests before they can change native state',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'control-ipc-'));t.after(()=>rm(dir,{recursive:true,force:true}));const path=join(dir,'control.sock');
 const registry=new ActiveControlRegistry({runId:'run',sessionId:'session'});let release;let calls=0;
 registry.registerNative('worker',{runnerId:'r',scenarioId:'s'},{capabilities:[{kind:'pause'}],apply:async()=>{calls++;await new Promise(r=>{release=r});return {status:'applied',observed:{paused:true}};}});
 const server=await serveControlIpc(registry,{path,token:'secret-for-local-control',runId:'run',runnerId:'r'});t.after(()=>server.close());
 const command=revision=>({runId:'run',sessionId:'session',revision,previousRevision:revision-1,correlationId:`c${revision}`,kind:'pause'});
 const first=call(path,JSON.stringify({id:'1',token:'secret-for-local-control',op:'command',actorId:'worker',command:command(1)})+'\n');
 while(!release) await new Promise(r=>setTimeout(r,5));
 const socket=connect(path); await new Promise(resolve=>socket.once('connect',resolve)); socket.write(JSON.stringify({id:'2',token:'secret-for-local-control',op:'command',actorId:'worker',command:command(2)})+'\n');
 await new Promise(r=>setTimeout(r,20)); socket.destroy(); await new Promise(r=>setTimeout(r,20)); release();
 assert.equal((await first).receipt.status,'applied');await new Promise(r=>setTimeout(r,30));assert.equal(calls,1);
});

test('authenticated IPC target read refreshes the actual native snapshot',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'control-ipc-'));t.after(()=>rm(dir,{recursive:true,force:true}));const path=join(dir,'control.sock');let vus=2;
 const registry=new ActiveControlRegistry({runId:'run',sessionId:'session'});registry.registerNative('worker',{runnerId:'r',scenarioId:'s'},{capabilities:[{kind:'concurrency',direction:'increase-only'}],snapshot:async()=>({vus}),apply:async()=>({status:'rejected',observed:{vus}})});
 const server=await serveControlIpc(registry,{path,token:'secret-for-local-control',runId:'run',runnerId:'r'});t.after(()=>server.close());
 let response=await call(path,JSON.stringify({id:'1',token:'secret-for-local-control',op:'targets'})+'\n');assert.equal(response.targets[0].observed.vus,2);vus=4;response=await call(path,JSON.stringify({id:'2',token:'secret-for-local-control',op:'targets'})+'\n');assert.equal(response.targets[0].observed.vus,4);
});
