// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {InferenceFailure} from '@maxoperf/miniperf-sdk';
import {runJudge} from '../dist/journey/judge.js';

const api={kind:'api',status:200,body:'{"order":"A1"}'};
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const browser={kind:'browser',observation:{schemaVersion:1,observationId:'o1',pngBase64:png,viewport:{width:1,height:1},elements:[]}};
const ok=score=>({score,verdict:score>=0.5?'pass':'fail',reasoning:'r'});
// Builds a createProvider seam that plays one scripted reply (or throw) per call.
function seam(script,seen=[]){
  let n=0;
  return {seen,createProvider:options=>{
    seen.push({options});
    return {async judge(rubric,text,image){
      seen.push({rubric,text,image});
      const next=await (typeof script==='function'?script(n++,options):script[n++]);
      if(next instanceof Error)throw next;
      return next;
    }};
  }};
}
const ctx=(s,extra={})=>({signal:new AbortController().signal,credentials:{},defaultJudge:{provider:'local'},...s,...extra});
const two={judges:[{provider:'local'},{provider:'byo'}]};

test('one judge, one sample passes on a score above the threshold',async()=>{
  const r=await runJudge(api,{rubric:'names order'},ctx(seam([ok(0.9)])));
  assert.equal(r.outcome,'passed');assert.equal(r.score,0.9);
  assert.equal(r.receipt.samples,1);assert.equal(r.receipt.judgesUsed,1);assert.match(r.receipt.rubricHash,/^[0-9a-f]{64}$/);
});
test('samples aggregate by mean and the threshold decides',async()=>{
  const r=await runJudge(api,{rubric:'x',samples:3,threshold:0.9},ctx(seam([ok(0.9),ok(0.7),ok(0.95)])));
  assert.ok(Math.abs(r.score-0.85)<1e-9);assert.equal(r.outcome,'failed');
});
test('majority vote: tie fails, clear majority passes',async()=>{
  assert.equal((await runJudge(api,{rubric:'x',...two},ctx(seam([ok(0.9),ok(0.1)])))).outcome,'failed');
  const three={rubric:'x',judges:[{provider:'local'},{provider:'local'},{provider:'local'}]};
  assert.equal((await runJudge(api,three,ctx(seam([ok(0.9),ok(0.9),ok(0.1)])))).outcome,'passed');
});
test('unanimous fails on one dissent, any passes on one yes',async()=>{
  assert.equal((await runJudge(api,{rubric:'x',...two,vote:'unanimous'},ctx(seam([ok(0.9),ok(0.1)])))).outcome,'failed');
  assert.equal((await runJudge(api,{rubric:'x',...two,vote:'any'},ctx(seam([ok(0.1),ok(0.9)])))).outcome,'passed');
});
test('cost budget stops before the second judge runs',async()=>{
  const s=seam([{...ok(0.9),usage:{inputTokens:1e6,outputTokens:0}},ok(0.9)]);
  const r=await runJudge(api,{rubric:'x',judges:[{provider:'anthropic',model:'claude-sonnet-5-5'},{provider:'local'}],budget:{max_cost_usd:0.01}},ctx(s));
  assert.equal(r.outcome,'budget_exhausted');assert.equal(r.receipt.judgesUsed,0);
  assert.equal(s.seen.filter(x=>x.rubric).length,1);
});
test('unknown cost under a cost cap fails closed',async()=>{
  const s=seam([{...ok(0.9),usage:{inputTokens:1e6,outputTokens:1e6}},ok(0.9)]);
  const r=await runJudge(api,{rubric:'x',judges:[{provider:'byo',model:'m'},{provider:'local'}],budget:{max_cost_usd:0.0001}},ctx(s));
  assert.equal(r.outcome,'budget_exhausted');assert.match(r.reasoning,/cost unknown, cannot enforce budget/);
  assert.equal(r.receipt.costUsd,undefined);assert.equal(s.seen.filter(x=>x.rubric).length,1);
});
test('a reply without usage under a cost cap fails closed',async()=>{
  const r=await runJudge(api,{rubric:'x',judges:[{provider:'anthropic',model:'claude-sonnet-5-5'}],budget:{max_cost_usd:1}},ctx(seam([ok(0.9)])));
  assert.equal(r.outcome,'budget_exhausted');assert.match(r.reasoning,/cost unknown/);
});
test('known price within the cap passes, over the cap stops',async()=>{
  const u={usage:{inputTokens:1000,outputTokens:0}};
  const j=[{provider:'anthropic',model:'claude-sonnet-5-5'}];
  const pass=await runJudge(api,{rubric:'x',judges:j,budget:{max_cost_usd:0.01}},ctx(seam([{...ok(0.9),...u}])));
  assert.equal(pass.outcome,'passed');assert.ok(Math.abs(pass.receipt.costUsd-0.003)<1e-9);
  const over=await runJudge(api,{rubric:'x',judges:j,budget:{max_cost_usd:0.001}},ctx(seam([{...ok(0.9),...u}])));
  assert.equal(over.outcome,'budget_exhausted');assert.match(over.reasoning,/cost budget exhausted/);
});
test('local provider is unaffected by a cost cap, and no cap means unknown cost is allowed',async()=>{
  assert.equal((await runJudge(api,{rubric:'x',budget:{max_cost_usd:0.0001}},ctx(seam([ok(0.9)])))).outcome,'passed');
  const r=await runJudge(api,{rubric:'x',judges:[{provider:'byo',model:'m'}]},ctx(seam([ok(0.9)])));
  assert.equal(r.outcome,'passed');assert.equal(r.receipt.costUsd,undefined);
});
test('time budget stops later samples',async()=>{
  const s=seam(async()=>{await new Promise(r=>setTimeout(r,60));return ok(0.9);});
  const r=await runJudge(api,{rubric:'x',samples:3,budget:{timeout_ms:40}},ctx(s));
  assert.equal(r.outcome,'budget_exhausted');assert.equal(s.seen.filter(x=>x.rubric).length,1);
});
test('a provider timeout under a time budget is budget_exhausted',async()=>{
  const r=await runJudge(api,{rubric:'x',budget:{timeout_ms:5000}},ctx(seam([new InferenceFailure('timeout')])));
  assert.equal(r.outcome,'budget_exhausted');
});
test('failure kinds map to their own outcome with no retry',async()=>{
  const cases={invalid_response:'judge_uncertain',refused:'judge_refused',unavailable:'judge_unavailable',rate_limited:'judge_unavailable'};
  for(const [code,outcome] of Object.entries(cases)){
    const s=seam([new InferenceFailure(code),ok(0.9)]);
    assert.equal((await runJudge(api,{rubric:'x'},ctx(s))).outcome,outcome);
    assert.equal(s.seen.filter(x=>x.rubric).length,1);
  }
});
test('a provider that cannot be constructed is judge_unavailable',async()=>{
  const r=await runJudge(api,{rubric:'x'},ctx({createProvider(){throw new InferenceFailure('invalid_request');}}));
  assert.equal(r.outcome,'judge_unavailable');
  assert.equal((await runJudge(api,{rubric:'x'},{signal:new AbortController().signal,credentials:{}})).outcome,'judge_unavailable');
});
test('browser evidence sends the screenshot as the image, never in the text',async()=>{
  const s=seam([ok(0.9)]);
  await runJudge(browser,{rubric:'x'},ctx(s));
  const call=s.seen.find(x=>x.rubric);
  assert.equal(call.image,png);assert.ok(!call.text.includes(png));
});
test('oversized evidence is judge_unavailable before any provider call',async()=>{
  const s=seam([ok(0.9)]);
  const r=await runJudge({...api,body:'x'.repeat(70000)},{rubric:'x'},ctx(s));
  assert.equal(r.outcome,'judge_unavailable');assert.equal(s.seen.length,0);
});

test('the real provider transport returns a verdict from a controlled endpoint',async t=>{
  const server=createServer(async(req,res)=>{
    for await(const _ of req);
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({judge:ok(0.95)})}}],usage:{prompt_tokens:3,completion_tokens:2}}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const r=await runJudge(api,{rubric:'names order',judges:[{provider:'local',model:'native'}]},
    {signal:new AbortController().signal,credentials:{},endpoint:'http://127.0.0.1:'+server.address().port+'/v1'});
  assert.equal(r.outcome,'passed');assert.equal(r.score,0.95);assert.equal(r.receipt.costUsd,0);
});
