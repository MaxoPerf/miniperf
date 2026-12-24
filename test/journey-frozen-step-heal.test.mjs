// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {run,opts,pinnedStep} from './helpers-heal-run.mjs';

const assertion={assert:{css:'#confirmation',text:'Order placed'}};
const frozenFails=r=>{
  assert.equal(r.ok,false);
  assert.match(String(r.error),/\(frozen\)/);
  assert.equal(r.calls.length,0,'a frozen step must make zero provider calls');
};

// covers: a step pinned frozen at step level never sends its intent to the provider
test('step-level ai.mode frozen blocks the provider on a broken locator',opts,async t=>{
  frozenFails(await run(t,{scenario:{steps:[pinnedStep({mode:'frozen'},true),assertion]}}));
});
test('step-level mode frozen outside ai blocks the provider',opts,async t=>{
  frozenFails(await run(t,{scenario:{steps:[pinnedStep({mode:'frozen'},false),assertion]}}));
});
test('project-level frozen mode blocks the provider',opts,async t=>{
  frozenFails(await run(t,{top:{ai:{mode:'frozen'}}}));
});
test('the frozen refusal names the step and says how to proceed',opts,async t=>{
  const r=await run(t,{scenario:{steps:[{...pinnedStep({mode:'frozen'},true),label:'Pay now'},assertion]}});
  frozenFails(r);
  assert.match(String(r.error),/step "Pay now" is frozen.*Repair the locator and recompile, or remove mode: frozen/);
  assert.equal(r.rows.filter(row=>row.heal).length,0);
});
// covers: non-frozen neighbours still heal through rungs 3-4 exactly as before
test('a non-frozen step still escalates to the provider',opts,async t=>{
  const r=await run(t,{scenario:{steps:[pinnedStep({mode:'auto'},true),assertion]}});
  assert.ok(r.ok,String(r.error));
  assert.equal(r.calls.length,1);
});
