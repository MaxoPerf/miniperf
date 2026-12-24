// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {runJudge} from '../dist/journey/judge.js';
import {runJudgePrecheck} from '../dist/journey/judge-precheck.js';
import {compareBaseline} from '../dist/journey/judge-baseline.js';

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const surfaces={
  api:{kind:'api',status:200,body:'{"order":"A1","summary":"Order A1, total 42, arrives Friday"}'},
  browser:{kind:'browser',observation:{schemaVersion:1,observationId:'o1',pngBase64:png,viewport:{width:1,height:1},elements:[]}},
  load:{kind:'load',status:200,body:'{"order":"A1","summary":"Order A1, total 42, arrives Friday"}',sampledAt:1},
};
const judge={rubric:'names the order',threshold:0.8,baseline:{run:'latest',max_score_drop:0.05}};
const ctx=score=>({signal:new AbortController().signal,credentials:{},defaultJudge:{provider:'local'},
  createProvider:()=>({judge:async()=>({score,verdict:score>=0.5?'pass':'fail',reasoning:'r'})})});

// One pipeline, no per-surface code: precheck, judge, then the baseline comparison.
async function pipeline(evidence,score,prior){
  const pre=runJudgePrecheck(evidence,{});
  if(!pre.ok)return pre.code;
  const result=await runJudge(evidence,judge,ctx(score));
  if(result.outcome!=='passed')return result.outcome;
  const base=compareBaseline(result.score,judge.baseline,prior);
  return base.ok?'passed':base.code;
}

for(const [kind,evidence] of Object.entries(surfaces)){
  test(`${kind} evidence runs the same judge pipeline and receipts the rubric hash`,async()=>{
    assert.equal(await pipeline(evidence,0.9,0.92),'passed');
    assert.equal(await pipeline(evidence,0.5,undefined),'failed');
    const {receipt}=await runJudge(evidence,judge,ctx(0.9));
    assert.match(receipt.rubricHash,/^[0-9a-f]{64}$/);assert.equal(receipt.samples,1);
  });
}

// integration feature: errorCodes/score_regression
test('a score drop past the baseline limit is score_regression on every surface',async()=>{
  for(const evidence of Object.values(surfaces))assert.equal(await pipeline(evidence,0.82,0.95),'score_regression');
});

// integration feature: errorCodes/deterministic_precheck_failed
test('a failed deterministic key returns deterministic_precheck_failed',()=>{
  const pre=runJudgePrecheck(surfaces.api,{status:404});
  assert.equal(pre.ok,false);assert.equal(pre.code,'deterministic_precheck_failed');
});

test('miniperf check accepts one project with a judge block',()=>{
  const out=spawnSync(process.execPath,[resolve('dist/cli.js'),'check','examples/api/journey/judge.yaml'],{encoding:'utf8'});
  assert.equal(out.status,0,out.stdout+out.stderr);
});
