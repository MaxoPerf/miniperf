// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,utimes,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {compareBaseline,readPriorScore,judgeScoreRow} from '../dist/journey/judge-baseline.js';
import {outcomeWriter} from '../dist/journey/outcomes.js';

const spec={run:'latest',max_score_drop:0.05};
const key={project:'p',scenario:'s',step:'1'};

test('no prior score passes',()=>assert.deepEqual(compareBaseline(0.1,spec,undefined),{ok:true}));
// feature: errorCodes/score_regression
test('a drop exactly at the limit passes, one tick over regresses',()=>{
  assert.deepEqual(compareBaseline(0.65,spec,0.7),{ok:true});
  assert.deepEqual(compareBaseline(0.6,{...spec,max_score_drop:0.1},0.7),{ok:true});
  const over=compareBaseline(0.649,spec,0.7);
  assert.equal(over.ok,false);assert.equal(over.code,'score_regression');assert.ok(over.drop>0.05);
  assert.deepEqual(compareBaseline(0.6,spec,0.7).code,'score_regression');
});
test('an improvement or flat score passes',()=>{
  assert.deepEqual(compareBaseline(0.9,spec,0.7),{ok:true});
  assert.deepEqual(compareBaseline(0.7,spec,0.7),{ok:true});
});
test('missing, corrupt or empty prior files give no baseline',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'jb-'));
  try{
    const current=join(dir,'journey-outcomes.1.jsonl');
    assert.equal(readPriorScore(key,current,'latest'),undefined);
    await writeFile(join(dir,'journey-outcomes.jsonl'),'{"kind":"judge","judgeKey":"p/s/1","judgeSc');
    assert.equal(readPriorScore(key,current,'latest'),undefined);
    assert.equal(readPriorScore(key,current,'nope.jsonl'),undefined);
    assert.equal(readPriorScore(key,join(dir,'missing-dir','x.jsonl'),'latest'),undefined);
  }finally{await rm(dir,{recursive:true});}
});
test('latest reads the newest other run in the outcome stream; a named run reads that file',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'jb-'));
  try{
    const row=(k,s)=>JSON.stringify({...judgeScoreRow(k,s)})+'\n';
    await writeFile(join(dir,'journey-outcomes.jsonl'),row(key,0.5)+row({...key,step:'2'},0.2));
    await writeFile(join(dir,'journey-outcomes.1.jsonl'),row(key,0.6)+row(key,0.8)+'garbage\n');
    await utimes(join(dir,'journey-outcomes.jsonl'),new Date(1000),new Date(1000));
    await utimes(join(dir,'journey-outcomes.1.jsonl'),new Date(2000),new Date(2000));
    const current=join(dir,'journey-outcomes.2.jsonl');
    assert.equal(readPriorScore(key,current,'latest'),0.8);
    assert.equal(readPriorScore({...key,step:'2'},current,'journey-outcomes.jsonl'),0.2);
    assert.equal(readPriorScore({...key,step:'9'},current,'latest'),undefined);
  }finally{await rm(dir,{recursive:true});}
});
test('outcomeWriter appends judge rows to the same stream without notifying outcome observers',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'jb-'));
  try{
    const seen=[];
    const w=outcomeWriter(join(dir,'maxoperf-kpis.ldjson'),e=>seen.push(e));
    await w.record(judgeScoreRow(key,0.77));
    await w.close();
    assert.equal(seen.length,0);
    assert.equal(readPriorScore(key,join(dir,'journey-outcomes.1.jsonl'),'journey-outcomes.jsonl'),0.77);
  }finally{await rm(dir,{recursive:true});}
});
