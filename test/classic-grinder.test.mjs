// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {classicExecutors} from '../dist/executors/classic.js';

test('grinder requires an explicit native script',async t=>{const dir=await mkdtemp(join(tmpdir(),'grinder-'));t.after(()=>rm(dir,{recursive:true,force:true}));const ctx={signal:new AbortController().signal,emit:async()=>{},reportFailure:()=>{}};const task=classicExecutors.grinder.create({scenarioId:'s',artifactsDir:dir,scenario:{requests:['http://example.test']}},ctx);await assert.rejects(task.prepare(ctx),/native.*script/i);});

// feature: executors/grinder
test('native Grinder records passing and failed instrumented tests',{skip:!process.env.MINIPERF_GRINDER_HOME||!process.env.MINIPERF_GRINDER_JAVA,timeout:60000},async t=>{
 const paths=[];const server=createServer((req,res)=>{paths.push(req.url);res.writeHead(req.url==='/ok'?200:503,{'Content-Length':'2'});res.end('ok');});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const dir=await mkdtemp(join(process.env.MINIPERF_QUAL_TMP??tmpdir(),'grinder-'));t.after(()=>rm(dir,{recursive:true,force:true}));const origin=`http://127.0.0.1:${server.address().port}`;
 await writeFile(join(dir,'fixture.py'),`from net.grinder.script import Test\nfrom java.net import URL\ndef good():\n return URL("${origin}/ok").openConnection().getResponseCode()\ndef bad():\n code=URL("${origin}/bad").openConnection().getResponseCode()\n assert code == 200\na=Test(1,"passed").wrap(good)\nb=Test(2,"failed").wrap(bad)\nclass TestRunner:\n def __call__(self):\n  a()\n  b()\n`);
 const events=[];const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};const task=classicExecutors.grinder.create({scenarioId:'s',scenarioName:'ref',projectDir:dir,artifactsDir:dir,concurrency:1,iterations:1,scenario:{script:'fixture.py'}},ctx);
 try{await task.prepare(ctx);await task.startup(ctx);let done=false;for(let i=0;i<1200&&!done;i++){done=await task.check(ctx);if(!done)await new Promise(r=>setTimeout(r,25));}assert.equal(done,true);}finally{await task.shutdown(ctx);}
 assert.deepEqual(paths,['/ok','/bad']);assert.deepEqual(events.filter(e=>e.kind==='observation'&&e.outcome==='passed').map(e=>e.label),['passed']);assert.equal(events.filter(e=>e.kind==='replay-unclassified'&&e.failureObserved).length,1);
});
