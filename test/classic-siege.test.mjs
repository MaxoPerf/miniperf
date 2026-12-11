import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {classicExecutors} from '../dist/executors/classic.js';
import {siegeReportLines} from '../dist/executors/classic/siege.js';

test('recognizes the paired native first-run notice and preserves other stdout for validation', () => {
  const home='/tmp/first use';
  const notice='New configuration template added to '+home+'/.siege';
  const guide='Run siege -C to view the current settings in that file';
  const row='   0,HTTP/1.1,200,  0.00,      2,http://127.0.0.1/probe,0,2026-12-11 03:29:32';
  const colored='\x1b[0;34m'+row+'\x1b[0m';
  assert.deepEqual(siegeReportLines([notice,guide,colored].join('\r\n'),home),[row]);
  assert.deepEqual(siegeReportLines(colored,home),[row]);
  assert.deepEqual(siegeReportLines([notice,row].join('\n'),home),[notice,row]);
  assert.deepEqual(siegeReportLines([notice,guide,row].join('\n'),'/tmp/someone'),[notice,guide,row]);
});

test('siege refuses unsupported native request properties', async t => {
  const dir=await mkdtemp(join(tmpdir(),'siege-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const ctx={signal:new AbortController().signal,emit:async()=>{},reportFailure:()=>{}};
  const task=classicExecutors.siege.create({scenarioId:'s',artifactsDir:dir,iterations:1,scenario:{requests:[{url:'http://example.test',method:'POST'}]}},ctx);
  await assert.rejects(task.prepare(ctx),/unsupported/i);
});

test('native siege CSV records preserve observed status and timing', {skip:!process.env.MINIPERF_SIEGE_PATH}, async t => {
  const seen=[];const server=createServer((req,res)=>{seen.push(req.url);res.writeHead(503,{'Content-Length':'2'});res.end('no');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dir=await mkdtemp(join(tmpdir(),'siege-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};const events=[];
  const task=classicExecutors.siege.create({scenarioId:'s',scenarioName:'ref',artifactsDir:dir,iterations:1,concurrency:1,scenario:{requests:[`http://127.0.0.1:${server.address().port}/failure`]}},ctx);
  try {await task.prepare(ctx);await task.startup(ctx);let done=false;for(let i=0;i<200&&!done;i++){done=await task.check(ctx);if(!done)await new Promise(r=>setTimeout(r,20));}assert.equal(done,true);}
  finally{await task.shutdown(ctx);}
  assert.deepEqual(seen,['/failure']);const sample=events.find(e=>e.kind==='observation');assert.equal(sample.outcome,'failed_error_code');assert.equal(sample.error.code,'503');assert.ok(sample.timestampMs>0);assert.ok(sample.elapsedMs>=0);assert.equal(sample.evidenceAvailability,'unavailable');
});

test('native siege distinguishes successful and failed responses on one URL', {skip:!process.env.MINIPERF_SIEGE_PATH}, async t => {
  let hits=0;const server=createServer((_req,res)=>{hits++;res.writeHead(hits===1?200:503,{'Content-Length':'2'});res.end('ok');});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dir=await mkdtemp(join(tmpdir(),'siege-'));t.after(()=>rm(dir,{recursive:true,force:true}));const events=[];const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
  const task=classicExecutors.siege.create({scenarioId:'s',artifactsDir:dir,iterations:2,concurrency:1,scenario:{requests:[`http://127.0.0.1:${server.address().port}/case`]}},ctx);
  try {await task.prepare(ctx);await task.startup(ctx);let done=false;for(let i=0;i<200&&!done;i++){done=await task.check(ctx);if(!done)await new Promise(r=>setTimeout(r,20));}assert.equal(done,true);}
  finally{await task.shutdown(ctx);}
  assert.equal(hits,2);assert.deepEqual(events.filter(e=>e.kind==='observation').map(e=>[e.outcome,e.responseCode]),[['passed','200'],['failed_error_code','503']]);
});
