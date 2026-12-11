import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {classicExecutors} from '../dist/executors/classic.js';

test('tsung rejects unsupported generated methods',async t=>{const dir=await mkdtemp(join(tmpdir(),'tsung-'));t.after(()=>rm(dir,{recursive:true,force:true}));const ctx={signal:new AbortController().signal,emit:async()=>{},reportFailure:()=>{}};const task=classicExecutors.tsung.create({scenarioId:'s',artifactsDir:dir,concurrency:1,'hold-for':'1s',scenario:{requests:[{url:'http://example.test',method:'POST'}]}},ctx);await assert.rejects(task.prepare(ctx),/GET/i);});

test('actual Tsung emits HTTP protocol observations from generated session',{skip:!process.env.MINIPERF_TSUNG_PATH,timeout:60000},async t=>{
 const paths=[];const server=createServer((req,res)=>{paths.push(req.url);res.writeHead(req.url==='/ok'?200:503,{'Content-Length':'2'});res.end('ok');});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const dir=await mkdtemp(join(process.env.MINIPERF_QUAL_TMP??tmpdir(),'tsung-'));t.after(()=>rm(dir,{recursive:true,force:true}));const events=[];const {ResultAggregator}=await import('../dist/results.js');const aggregate=new ResultAggregator();const ctx={signal:new AbortController().signal,emit:async e=>{events.push(e);if(e.kind==='observation')aggregate.add(e);},reportFailure:()=>{}};const origin=`http://127.0.0.1:${server.address().port}`;
 const task=classicExecutors.tsung.create({scenarioId:'s',scenarioName:'ref',artifactsDir:dir,concurrency:1,'hold-for':'1s',scenario:{requests:[`${origin}/ok`,`${origin}/bad`]}},ctx);
 try{await task.prepare(ctx);await task.startup(ctx);let done=false;for(let i=0;i<1000&&!done;i++){done=await task.check(ctx);if(!done)await new Promise(r=>setTimeout(r,25));}assert.equal(done,true);}finally{await task.shutdown(ctx);}
 assert.deepEqual(paths,['/ok','/bad']);const samples=events.filter(e=>e.kind==='observation');assert.equal(samples.length,2);assert.deepEqual(samples.map(e=>e.outcome),['passed','failed_error_code']);assert.equal(samples[1].error.code,'503');assert.equal(aggregate.snapshot({sampleKind:'request'}).count,2);assert.ok(samples.every(e=>e.elapsedMs>=0&&Number.isSafeInteger(e.timestampMs)&&e.evidenceAvailability==='unavailable'));
});
