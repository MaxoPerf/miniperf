// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {run,opts,pinnedStep} from './helpers-heal-run.mjs';

test('a stale locator escalates to the provider and the AI heal is receipted',opts,async t=>{
  const r=await run(t,{});
  assert.ok(r.ok,String(r.error));
  assert.equal(r.calls.length,1);
  const heals=r.rows.filter(row=>row.heal);
  assert.equal(heals.length,1);
  assert.equal(heals[0].heal.axis,'ai');
  assert.deepEqual(heals[0].heal.from,{by:'css',value:'#gone'});
  assert.deepEqual(heals[0].heal.to,{instruction:'Click checkout'});
});

test('an uncertain provider fails the step loudly with no heal',opts,async t=>{
  const r=await run(t,{provider:'uncertain'});
  assert.equal(r.ok,false);
  assert.match(String(r.error),/missing actionable target/);
  assert.equal(r.rows.filter(row=>row.heal).length,0);
});

test('scenario-level frozen mode is enforced on browser steps: no provider call',opts,async t=>{
  const r=await run(t,{scenario:{ai:{mode:'frozen'}}});
  assert.equal(r.ok,false);
  assert.match(String(r.error),/\(frozen\)/);
  assert.equal(r.calls.length,0);
});

test('ai_fallback false on a step blocks the provider',opts,async t=>{
  const r=await run(t,{scenario:{steps:[pinnedStep({ai_fallback:false},true)]}});
  assert.equal(r.ok,false);
  assert.match(String(r.error),/ai_fallback forbidden/);
  assert.equal(r.calls.length,0);
});

test('heal forbidden on a step blocks the provider',opts,async t=>{
  const r=await run(t,{scenario:{steps:[pinnedStep({heal:'forbidden'},true)]}});
  assert.equal(r.ok,false);
  assert.match(String(r.error),/heal forbidden/);
  assert.equal(r.calls.length,0);
});

test('narrow uncertainty escalates to the full agent, which performs the step with the intent text',opts,async t=>{
  const r=await run(t,{provider:'narrow-uncertain',scenario:{steps:[pinnedStep({heal:{max_attempts:2}},true),{assert:{css:'#confirmation',text:'Order placed'}}]}});
  assert.ok(r.ok,String(r.error));
  assert.equal(r.calls.length,2);
  assert.match(r.calls[0],/Click checkout/);
  const heals=r.rows.filter(row=>row.heal);
  assert.equal(heals.length,1);
  assert.equal(heals[0].heal.attempt,2);
  assert.equal(heals[0].heal.axis,'ai');
});
