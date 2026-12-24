// tier: integration
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { readAbExchanges } from '../dist/executors/classic/ab-exchange.js';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSchedule } from '../dist/scheduler.js';
import { classicExecutors } from '../dist/executors/classic.js';

test('ab rejects unsupported inputs before starting a process', async t => {
  const dir=await mkdtemp(join(tmpdir(),'classic-ab-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const context={signal:new AbortController().signal,emit:async()=>{},reportFailure:()=>{}};
  const instance=classicExecutors.ab.create({scenarioId:'s',artifactsDir:dir,scenario:{requests:[{url:'http://example.test',method:'POST'}]}},context);
  await assert.rejects(instance.prepare(context),/GET/);
  const transactions=[{transaction:'nested',do:[{url:'http://example.test',method:'POST'},'http://example.test/get']}];
  const nested=classicExecutors.ab.create({scenarioId:'s',artifactsDir:dir,scenario:{requests:transactions}},context);
  await assert.rejects(nested.prepare(context),/GET/);
});

// feature: executors/ab
test('ab executes loopback workload and reports a verified uniform failure population', {skip:!process.env.MINIPERF_AB_PATH}, async t => {
  const seen=[]; const server=createServer((req,res)=>{seen.push({url:req.url,header:req.headers['x-fixture']});res.writeHead(503,{'content-length':'5'});res.end('error');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dir=await mkdtemp(join(tmpdir(),'classic-ab-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const events=[]; const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
  const url=`http://127.0.0.1:${server.address().port}/fail`;
  const instance=classicExecutors.ab.create({scenarioId:'s',scenarioName:'checkout',artifactsDir:dir,iterations:2,concurrency:2,scenario:{requests:[{transaction:'store',do:[{url,label:'catalog',headers:{'X-Fixture':'yes'}},url+'/ignored']}]}},ctx);
  try { await instance.prepare(ctx);await instance.startup(ctx);let done=false;for(let i=0;i<200&&!done;i++){done=await instance.check(ctx);if(!done)await new Promise(r=>setTimeout(r,20));}assert.equal(done,true);await instance.postProcess(ctx); }
  finally {await instance.shutdown(ctx);}
  assert.equal(seen.length,4); assert.ok(seen.every(hit=>hit.header==='yes' && hit.url==='/fail'));
  assert.ok(events.some(e=>e.severity==='warning' && /first request/.test(e.message)));
  const samples=events.filter(e=>e.kind==='observation'); assert.equal(samples.length,4);
  assert.ok(samples.every(e=>e.label==='catalog' && e.scenarioRef==='checkout' && e.concurrency===2 && e.partitionId===samples[0].partitionId));
  assert.ok(samples[0].partitionId);
  assert.ok(samples.every(e=>e.outcome==='failed_error_code' && e.responseCode===undefined && e.executor==='ab' && e.elapsedMs>=0 && e.scenarioId==='s'));
  assert.ok(events.some(e=>e.kind==='diagnostic' && /Non-2xx responses:\s*4/.test(e.message)));
});

test('ab passes rounded timeout, chooses duration over count and keeps timing-only samples scoped',
  {skip:process.platform==='win32'}, async t=>{
    const dir=await mkdtemp(join(tmpdir(),'ab-flags-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const path=join(dir,'capture-argv');
    await writeFile(path,`#!/usr/bin/env node
const fs=require('node:fs'),args=process.argv.slice(2);
fs.writeFileSync('../args.json',JSON.stringify(args));
fs.writeFileSync(args[args.indexOf('-g')+1],'starttime\\tseconds\\tctime\\tdtime\\tttime\\twait\\ndate\\t123\\t2\\t4\\t6\\t3\\n');
`,{mode:0o700});
    const partitions=new Set();
    for(const [load,flag,n] of [[{iterations:5},'-n','10'],[{iterations:10000000,'hold-for':'1001ms'},'-t','2']]) {
      const events=[];
      const context={signal:t.signal,emit:async e=>events.push(e),reportFailure:assert.fail};
      const module=classicExecutors.ab.create({
        artifactsDir:dir,scenarioId:'s',moduleSettings:{path},concurrency:2,...load,
        scenario:{timeout:'2300ms',requests:['http://localhost/one','http://localhost/two']},
      },context);
      await runSchedule([{modules:[module]}],{context,signal:t.signal,checkIntervalMs:10});
      const args=JSON.parse(await readFile(join(dir,'args.json'),'utf8'));
      assert.equal(args.at(-1),'http://localhost/one');
      assert.equal(args.includes(flag==='-n'?'-t':'-n'),false);
      for(const [key,value] of [[flag,n],['-c','2'],['-s','3']]){
        assert.ok(args.includes(key));
        assert.equal(args[args.indexOf(key)+1],value);
      }
      const sample=events.find(e=>e.kind==='replay-unclassified');
      assert.deepEqual([sample.timestampMs,sample.connectMs,sample.elapsedMs,sample.latencyMs],[123000,2,6,3]);
      assert.equal(sample.concurrency,2);
      assert.ok(sample.partitionId);
      partitions.add(sample.partitionId);
      assert.equal(sample.outcomeAvailability,'unavailable');
      assert.equal(sample.responseCode,undefined);
      assert.equal(sample.bytes,undefined);
    }
    assert.equal(partitions.size,2);
  });

test('instrumented ab preserves configured concurrency even for unattributable responses',async t=>{
  const scope={label:'catalog',scenarioId:'shop',executor:'ab',url:'http://localhost/',
    capture:false,concurrency:2,partitionId:'worker-a'};
  const rows=[];
  const data=Buffer.from('MPAB1\t1\t1000\t5\t0\t4\t200\t0\t0\nMPAB1\t2\t1001\t4\t1\t3\t0\t1\t0\n');
  await readAbExchanges(Readable.from([data]),scope,{signal:t.signal,emit:async row=>rows.push(row)});
  assert.deepEqual(rows.map(row=>[row.kind,row.concurrency,row.partitionId]),[
    ['observation',2,'worker-a'],['replay-unclassified',2,'worker-a'],
  ]);
});
