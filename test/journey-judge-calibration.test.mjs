// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runCalibration} from '../dist/journey/judge-baseline.js';

const corpus=JSON.parse(await readFile(new URL('./fixtures/judge-calibration/corpus.json',import.meta.url),'utf8'));

test('calibration reports the deliberate disagreement and per-judge drift for two judges',async()=>{
  const scoreOf=(provider,body)=>corpus.find(c=>c.judge.judges[0].provider===provider&&c.evidence.body===body).mockScore;
  const ctx={signal:new AbortController().signal,credentials:{},
    createProvider:options=>({async judge(_rubric,text){
      const score=scoreOf(options.provider,JSON.parse(text).body);
      return {score,verdict:score>=0.5?'pass':'fail',reasoning:'mock'};
    }})};
  const report=await runCalibration(corpus.map(({mockScore,...c})=>c),ctx);
  assert.equal(report.cases,5);
  assert.equal(report.disagreements.length,1);
  assert.deepEqual(report.disagreements[0],{case:'empty cart (local, deliberate disagreement)',golden:'fail',judged:'pass',scoreDelta:0.85});
  const {local,byo}=report.perJudgeDrift;
  assert.ok(Math.abs(local.agreementRate-2/3)<1e-9);
  assert.equal(byo.agreementRate,1);
  assert.ok(Math.abs(local.meanScoreDelta-(-0.05+0.1+0.85)/3)<1e-9);
  assert.ok(Math.abs(byo.meanScoreDelta-(-0.2+0.2)/2)<1e-9);
});
