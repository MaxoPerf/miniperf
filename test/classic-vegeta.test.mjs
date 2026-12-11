import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {classicExecutors} from '../dist/executors/classic.js';

test('vegeta rejects concurrency as a misleading rate override',async t=>{const dir=await mkdtemp(join(tmpdir(),'vegeta-'));t.after(()=>rm(dir,{recursive:true,force:true}));const ctx={signal:new AbortController().signal,emit:async()=>{},reportFailure:()=>{}};const instance=classicExecutors.vegeta.create({scenarioId:'s',artifactsDir:dir,concurrency:2,throughput:2,'hold-for':'1s',scenario:{requests:['http://example.test']}},ctx);await assert.rejects(instance.prepare(ctx),/concurrency/i);});

test('actual vegeta produces scoped success and response failure observations', {skip:!process.env.MINIPERF_VEGETA_PATH},async t=>{
 let hits=0;const server=createServer((_req,res)=>{hits++;res.writeHead(hits===1?200:503,{'Content-Length':'2'});res.end('ok');});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const dir=await mkdtemp(join(tmpdir(),'vegeta-'));t.after(()=>rm(dir,{recursive:true,force:true}));const events=[];const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
 const instance=classicExecutors.vegeta.create({scenarioId:'s',scenarioName:'ref',artifactsDir:dir,throughput:2,'hold-for':'1s',scenario:{requests:[`http://127.0.0.1:${server.address().port}/case`]}},ctx);
 try{await instance.prepare(ctx);await instance.startup(ctx);let done=false;for(let n=0;n<400&&!done;n++){done=await instance.check(ctx);if(!done)await new Promise(r=>setTimeout(r,20));}assert.equal(done,true);}finally{await instance.shutdown(ctx);}
 assert.equal(hits,2);const samples=events.filter(e=>e.kind==='observation');assert.equal(samples.length,2);assert.deepEqual(samples.map(e=>e.outcome),['passed','failed_error_code']);assert.deepEqual(samples.map(e=>e.responseCode),['200','503']);assert.equal(samples[1].error.code,'503');assert.ok(samples.every(e=>e.evidenceAvailability==='unavailable'));
});
