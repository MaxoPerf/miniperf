// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {createPytestCaseCohort} from '../dist/executors/functional/cohort.js';
test('isolated pytest cases grow and drain without duplicate admissions', {skip:!process.env.MINIPERF_TEST_PYTEST && 'Set MINIPERF_TEST_PYTEST'}, async()=>{
 const waiting=[],counts={};const server=createServer((req,res)=>{const id=req.url.slice(1); counts[id]=(counts[id]??0)+1; waiting.push(res);});await new Promise(r=>server.listen(0,'127.0.0.1',r));const dir=await mkdtemp(join(tmpdir(),'functional-cases-'));
 try { const file=join(dir,'test_cases.py');await writeFile(file,`from urllib.request import urlopen\ndef test_a(): urlopen('http://127.0.0.1:${server.address().port}/a').read()\ndef test_b(): urlopen('http://127.0.0.1:${server.address().port}/b').read()\n`);
 const events=[], context={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
 const c=await createPytestCaseCohort({script:file,projectDir:dir,command:process.env.MINIPERF_TEST_PYTEST,isolated:true,runId:'r',sessionId:'s',runnerId:'n',scenarioId:'scenario',context});c.start(1);
 const until=async fn=>{const deadline=Date.now()+15000;while(!fn()){if(Date.now()>deadline)throw Error('deadline');await new Promise(r=>setTimeout(r,25));}};
 await until(()=>waiting.length===1);const grow=await c.command({runId:'r',sessionId:'s',revision:1,previousRevision:0,correlationId:'grow',kind:'concurrency',target:2});assert.equal(grow.status,'applied');await until(()=>waiting.length===2);
 const drain=c.command({runId:'r',sessionId:'s',revision:2,previousRevision:1,correlationId:'drain',kind:'concurrency',target:1,deadlineMs:10000});await until(()=>c.snapshot().draining===1);let settled=false;void drain.then(()=>{settled=true});await new Promise(r=>setTimeout(r,100));assert.equal(settled,false,'drain waits for the in-flight case');waiting.forEach(res=>res.end('ok'));const receipt=await drain;assert.ok(['applied','partial'].includes(receipt.status));await c.finished;
 assert.deepEqual(counts,{a:1,b:1});assert.equal(events.filter(x=>x.kind==='observation').length,2);assert.equal(c.failures.length,0);
 } finally {waiting.forEach(res=>res.end());await rm(dir,{recursive:true,force:true});await new Promise(r=>server.close(r));}
});

test('isolated case mode requires authoritative run scope', async()=>{
 const {functionalExecutors}=await import('../dist/executors/functional.js'); const context={signal:new AbortController().signal,emit:async()=>{},reportFailure:()=>{}};
 await assert.rejects(async()=>functionalExecutors.pytest.create({scenario:{script:'test.py'},moduleSettings:{caseIsolation:true}},context),/scope/i);
});

test('isolated case mode registers live controls through the host lifecycle', {skip:!process.env.MINIPERF_TEST_PYTEST && 'Set MINIPERF_TEST_PYTEST'}, async()=>{
 const {functionalExecutors}=await import('../dist/executors/functional.js'); const dir=await mkdtemp(join(tmpdir(),'functional-host-')); let release; const server=createServer((req,res)=>{release=()=>res.end('ok')});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try{await writeFile(join(dir,'test_case.py'),`from urllib.request import urlopen\ndef test_one(): urlopen('http://127.0.0.1:${server.address().port}/').read()\n`);let control;const events=[];const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{},registerControl:r=>{control=r}};
 const module=await functionalExecutors.pytest.create({scenario:{script:'test_case.py'},projectDir:dir,runId:'r',sessionId:'s',runnerId:'n',scenarioId:'x',moduleSettings:{command:process.env.MINIPERF_TEST_PYTEST,caseIsolation:true}},ctx);
 try{await module.prepare(ctx);await module.startup(ctx);assert.ok(control.capabilities.some(x=>x.kind==='pause'));const deadline=Date.now()+10000;while(!release){if(Date.now()>deadline)throw Error('case did not start');await new Promise(r=>setTimeout(r,25));}const pending=control.apply({runId:'r',sessionId:'s',revision:1,previousRevision:0,correlationId:'pause',kind:'pause'},ctx.signal);let settled=false;void pending.then(()=>{settled=true});await new Promise(r=>setTimeout(r,100));assert.equal(settled,false);release();const receipt=await pending;assert.equal(receipt.status,'applied');while(!await module.check(ctx))await new Promise(r=>setTimeout(r,25));assert.equal(events.filter(x=>x.kind==='observation').length,1);} finally{release?.();await module.shutdown(ctx);await module.postProcess?.(ctx);}
 }finally{await rm(dir,{recursive:true,force:true});await new Promise(r=>server.close(r));}
});

test('isolated case discovery resolves IDs from a parent pytest root', {skip:!process.env.MINIPERF_TEST_PYTEST && 'Set MINIPERF_TEST_PYTEST'}, async()=>{
 const {mkdir}=await import('node:fs/promises');const root=await mkdtemp(join(tmpdir(),'functional-root-'));const project=join(root,'project');await mkdir(project);
 try{await writeFile(join(root,'pytest.ini'),'[pytest]\n');await writeFile(join(project,'test_case.py'),'def test_one(): assert True\n');const events=[],ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
 const c=await createPytestCaseCohort({script:'test_case.py',projectDir:project,command:process.env.MINIPERF_TEST_PYTEST,isolated:true,runId:'r',sessionId:'s',runnerId:'n',scenarioId:'x',context:ctx});c.start(1);await c.finished;assert.equal(c.failures.length,0);assert.equal(events.filter(x=>x.kind==='observation').length,1);
 }finally{await rm(root,{recursive:true,force:true});}
});
