// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {classicExecutors} from '../dist/executors/classic.js';

test('external executes a command as argv and reports unavailable sample evidence',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'external-'));t.after(()=>rm(dir,{recursive:true,force:true}));const events=[];const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
 const script='require("node:fs").writeFileSync("out.txt", "called")';const cmdline=`"${process.execPath}" -e '${script}'`;
 const task=classicExecutors.external.create({scenarioId:'s',projectDir:dir,artifactsDir:dir,iterations:1,cmdline,scenario:{}},ctx);
 try{await task.prepare(ctx);await task.startup(ctx);let done=false;for(let i=0;i<200&&!done;i++){done=await task.check(ctx);if(!done)await new Promise(r=>setTimeout(r,20));}assert.equal(done,true);}finally{await task.shutdown(ctx);}
 assert.equal(await readFile(join(dir,'out.txt'),'utf8'),'called');assert.ok(events.some(e=>e.kind==='diagnostic'&&/unavailable/.test(e.message)));assert.equal(events.filter(e=>e.kind==='observation').length,0);
});

test('external rejects shell control syntax and reports nonzero exit',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'external-'));t.after(()=>rm(dir,{recursive:true,force:true}));const ctx={signal:new AbortController().signal,emit:async()=>{},reportFailure:()=>{}};
 const bad=classicExecutors.external.create({scenarioId:'s',projectDir:dir,artifactsDir:dir,cmdline:'echo a; touch nope',scenario:{}},ctx);await assert.rejects(bad.prepare(ctx),/shell/i);
 const task=classicExecutors.external.create({scenarioId:'s',projectDir:dir,artifactsDir:dir,cmdline:`"${process.execPath}" -e 'process.exit(7)'`,scenario:{}},ctx);
 try{await task.prepare(ctx);await task.startup(ctx);await assert.rejects(async()=>{for(let i=0;i<200;i++){if(await task.check(ctx))break;await new Promise(r=>setTimeout(r,20));}},/exited 7/);}finally{await task.shutdown(ctx);}
});

// feature: executors/external
test('external runs the managed-style curl command against loopback',async t=>{
 const {createServer}=await import('node:http');let hits=0;const server=createServer((_req,res)=>{hits++;res.writeHead(200,{'Content-Length':'2'});res.end('ok');});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const dir=await mkdtemp(join(tmpdir(),'external-'));t.after(()=>rm(dir,{recursive:true,force:true}));const events=[];const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
 const task=classicExecutors.external.create({scenarioId:'s',projectDir:dir,artifactsDir:dir,iterations:1,cmdline:`curl -sfS http://127.0.0.1:${server.address().port}/get -o /dev/null`,scenario:{}},ctx);
 try{await task.prepare(ctx);await task.startup(ctx);let done=false;for(let i=0;i<200&&!done;i++){done=await task.check(ctx);if(!done)await new Promise(r=>setTimeout(r,20));}assert.equal(done,true);}finally{await task.shutdown(ctx);}
 assert.equal(hits,1);assert.ok(events.some(e=>e.kind==='diagnostic'&&/unavailable/.test(e.message)));
});
