// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import {LdjsonWriter} from '../dist/ldjson.js';

// TASK-1912 AC3: accelerated 2 hour run (7,200 simulated seconds, 25 samples per second, 180,000 samples).
// Buffer is capped at 100 samples: it only completes if flushing drains per second. File size and heap stay bounded
// by seconds, not by sample volume, and the merged totals are exact.
test('two simulated hours stay bounded in rows, file size and heap and keep exact totals',{timeout:280000},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'ldjson-long-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const w=await LdjsonWriter.create({directory,maxBufferedSamples:100,flushIntervalMs:3600000});
  const seconds=7200,per=25,base=1_700_000_000;
  const heap0=(()=>{v8.setFlagsFromString('--expose-gc');vm.runInNewContext('gc')();return process.memoryUsage().heapUsed;})();let heapMax=0,failed=0;const heaps=[];v8.setFlagsFromString('--expose-gc');const gc=vm.runInNewContext('gc');gc();
  for(let s=0;s<seconds;s++){
    for(let i=0;i<per;i++){
      const bad=i%5===0;if(bad)failed++;
      await w.add({timestampMs:(base+s)*1000+i,scenarioId:'scn-abc1234567',scenarioRef:'cart',executor:'fixture',label:'checkout',
        sampleKind:'transaction',outcome:bad?'failed_assertion':'passed',elapsedMs:bad?400:40});
    }
    await w.flushBefore((base+s+1)*1000);
    if(s%1800===0){gc();const h=process.memoryUsage().heapUsed-heap0;heapMax=Math.max(heapMax,h);heaps.push(h);}
  }
  await w.finalize();
  const rows=(await readFile(w.kpiPath,'utf8')).split('\n').filter(Boolean).map(l=>JSON.parse(l));
  const all=rows.filter(r=>r.label==='checkout'&&r.outcome==='all');
  assert.equal(all.length,seconds);
  assert.equal(all.reduce((n,r)=>n+r.count,0),seconds*per);
  assert.equal(rows.filter(r=>r.label==='checkout'&&r.outcome==='passed').reduce((n,r)=>n+r.count,0),seconds*per-failed);
  assert.ok(rows.length<=seconds*6,`rows ${rows.length}`);
  const size=(await stat(w.kpiPath)).size;
  assert.ok(size/seconds<3000,`bytes per simulated second ${size/seconds}`);
  assert.ok(heapMax<64*1024*1024,`heap growth ${heapMax}`);
});

// TASK-1956 AC6: a fast file holds more samples than the buffer within 60 seconds, or within one second.
test('an import denser than the buffer writes every sample once',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'ldjson-dense-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const w=await LdjsonWriter.create({directory,maxBufferedSamples:100,flushIntervalMs:3600000});
  const add=timestampMs=>w.add({timestampMs,scenarioId:'scn-abc1234567',scenarioRef:'cart',executor:'external-results-loader',label:'Cart',sampleKind:'transaction',outcome:'passed',elapsedMs:25});
  for(let i=0;i<400;i++)await add(1000000+i*50);  // 20 per second for 20 seconds
  for(let i=0;i<250;i++)await add(1020000+i);     // 250 in one second
  await w.finalize();
  const rows=(await readFile(w.kpiPath,'utf8')).trim().split('\n').map(line=>JSON.parse(line)).filter(r=>r.label==='Cart'&&r.outcome==='all');
  assert.equal(rows.reduce((n,r)=>n+r.count,0),650);
  assert.equal(new Set(rows.map(r=>r.timestamp)).size,rows.length);
});
