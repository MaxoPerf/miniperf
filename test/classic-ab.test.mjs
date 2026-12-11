import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classicExecutors } from '../dist/executors/classic.js';

test('ab rejects unsupported inputs before starting a process', async t => {
  const dir=await mkdtemp(join(tmpdir(),'classic-ab-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const context={signal:new AbortController().signal,emit:async()=>{},reportFailure:()=>{}};
  const instance=classicExecutors.ab.create({scenarioId:'s',artifactsDir:dir,scenario:{requests:[{url:'http://example.test',method:'POST'}]}},context);
  await assert.rejects(instance.prepare(context),/GET/);
});

test('ab executes loopback workload and reports a verified uniform failure population', {skip:!process.env.MINIPERF_AB_PATH}, async t => {
  const seen=[]; const server=createServer((req,res)=>{seen.push({url:req.url,header:req.headers['x-fixture']});res.writeHead(503,{'content-length':'5'});res.end('error');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dir=await mkdtemp(join(tmpdir(),'classic-ab-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const events=[]; const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
  const url=`http://127.0.0.1:${server.address().port}/fail`;
  const instance=classicExecutors.ab.create({scenarioId:'s',scenarioName:'checkout',artifactsDir:dir,iterations:2,concurrency:1,scenario:{requests:[{url,headers:{'X-Fixture':'yes'}}]}},ctx);
  try { await instance.prepare(ctx);await instance.startup(ctx);let done=false;for(let i=0;i<200&&!done;i++){done=await instance.check(ctx);if(!done)await new Promise(r=>setTimeout(r,20));}assert.equal(done,true);await instance.postProcess(ctx); }
  finally {await instance.shutdown(ctx);}
  assert.equal(seen.length,2); assert.equal(seen[0].header,'yes');
  const samples=events.filter(e=>e.kind==='observation'); assert.equal(samples.length,2);
  assert.ok(samples.every(e=>e.outcome==='failed_error_code' && e.responseCode===undefined && e.executor==='ab' && e.elapsedMs>=0 && e.scenarioId==='s'));
  assert.ok(events.some(e=>e.kind==='diagnostic' && /Non-2xx responses:\s*2/.test(e.message)));
});
