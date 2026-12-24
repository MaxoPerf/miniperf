// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveWithFallback} from '../dist/journey/heal.js';

const targets=[{by:'testId',value:'a'},{by:'testId',value:'b'}];
const heal={maxAttempts:2,confidence:0.8,reviewDiff:true};
const ctx=(extra={})=>({isAssert:false,fail:m=>new Error(m),...extra});
const ai=(label,confidence=0.9)=>async()=>({element:label,to:{by:'text',value:label},confidence,reason:label+' picked'});

// covers: ladder order intent -> semantic_locator -> narrow_llm -> full_agent
test('rung 1 resolves with no heal event',async()=>{
  const events=[];
  const r=await resolveWithFallback({targets,pinned:async()=>({element:'e',index:0})},{heal},ctx({onHeal:e=>events.push(e)}));
  assert.equal(r.element,'e');
  assert.equal(r.heal,undefined);
  assert.deepEqual(events,[]);
});
test('rung 2 emits one deterministic event naming from and to',async()=>{
  const events=[];
  const r=await resolveWithFallback({targets,pinned:async()=>({element:'e',index:1})},{heal},ctx({onHeal:e=>events.push(e)}));
  assert.equal(events.length,1);
  assert.deepEqual(r.heal,events[0]);
  assert.equal(events[0].axis,'deterministic');
  assert.equal(events[0].attempt,1);
  assert.deepEqual(events[0].from,targets[0]);
  assert.deepEqual(events[0].to,targets[1]);
  assert.match(events[0].detectedAt,/^\d{4}-\d\d-\d\dT/);
});
test('rung 3 then 4 run in order and first success wins',async()=>{
  const order=[];
  const ladder={targets,pinned:async()=>undefined,
    narrow:async n=>{order.push('narrow'+n);return undefined;},
    full:async n=>{order.push('full'+n);return ai('full',0.95)();}};
  const r=await resolveWithFallback(ladder,{heal},ctx());
  assert.deepEqual(order,['narrow1','full2']);
  assert.equal(r.element,'full');
  assert.equal(r.heal.axis,'ai');
  assert.equal(r.heal.attempt,2);
  assert.equal(r.heal.confidence,0.95);
});
test('narrow success never reaches full',async()=>{
  let full=0;
  const r=await resolveWithFallback({targets,pinned:async()=>undefined,narrow:ai('narrow'),full:async()=>{full++;}},{heal},ctx());
  assert.equal(r.element,'narrow');
  assert.equal(full,0);
});
test('attempts never exceed heal.maxAttempts',async()=>{
  let calls=0;
  const rung=async()=>{calls++;};
  await assert.rejects(resolveWithFallback({targets,pinned:async()=>undefined,narrow:rung,full:rung},
    {heal:{...heal,maxAttempts:1}},ctx()),/missing actionable target/);
  assert.equal(calls,1);
});
test('a below-threshold answer is rejected and counts as an attempt',async()=>{
  await assert.rejects(resolveWithFallback({targets,pinned:async()=>undefined,narrow:ai('x',0.1),full:ai('y',0.2)},{heal},ctx()),
    /missing actionable target/);
});
test('ai_fallback false stops after rung 2 with zero provider calls',async()=>{
  let calls=0;
  const rung=async()=>{calls++;};
  await assert.rejects(resolveWithFallback({targets,pinned:async()=>undefined,narrow:rung,full:rung},
    {aiFallback:false,heal},ctx()),/ai_fallback forbidden/);
  assert.equal(calls,0);
});
test('frozen and heal forbidden never call a provider',async()=>{
  let calls=0;
  const rung=async()=>{calls++;};
  for(const policy of [{frozen:true,heal},{heal:'forbidden'}])
    await assert.rejects(resolveWithFallback({targets,pinned:async()=>undefined,narrow:rung,full:rung},policy,ctx()),/missing actionable target/);
  assert.equal(calls,0);
});
test('frozen wins over an explicit ai_fallback true and names the step',async()=>{
  let calls=0;
  const rung=async()=>{calls++;};
  await assert.rejects(resolveWithFallback({targets,pinned:async()=>undefined,narrow:rung,full:rung},{frozen:true,aiFallback:true,step:'Pay now',heal},ctx()),
    /\(frozen\): step "Pay now" is frozen .*recompile, or remove mode: frozen/);
  await assert.rejects(resolveWithFallback({targets,pinned:async()=>undefined,narrow:rung,full:rung},{frozen:true,aiFallback:false,heal},ctx()),/\(frozen\): this step is frozen/);
  assert.equal(calls,0);
});
test('frozen still replays pinned alternatives',async()=>{
  const r=await resolveWithFallback({targets,pinned:async()=>({element:'e',index:1})},{frozen:true,heal},ctx());
  assert.equal(r.heal.axis,'deterministic');
});
test('heal forbidden refuses a pinned alternative that replaces the first locator',async()=>{
  await assert.rejects(resolveWithFallback({targets,pinned:async()=>({element:'e',index:1})},{heal:'forbidden'},ctx()),/heal forbidden/);
});
test('an assert step throws before touching any rung',async()=>{
  let calls=0;
  const ladder={targets,pinned:async()=>{calls++;},narrow:async()=>{calls++;}};
  await assert.rejects(resolveWithFallback(ladder,{heal},ctx({isAssert:true})),/assert/);
  assert.equal(calls,0);
});
test('a spent budget error from a rung propagates, not swallowed',async()=>{
  const spent=async()=>{throw new Error('RUNTIME_AI_BUDGET_EXCEEDED');};
  await assert.rejects(resolveWithFallback({targets,pinned:async()=>undefined,narrow:spent,full:spent},{heal},ctx()),/BUDGET_EXCEEDED/);
});
test('a fresh call carries no heal from a previous resolution',async()=>{
  await resolveWithFallback({targets,pinned:async()=>({element:'e',index:1})},{heal},ctx());
  const r=await resolveWithFallback({targets,pinned:async()=>({element:'e',index:0})},{heal},ctx());
  assert.equal(r.heal,undefined);
});

// Real browser: the pinned-locator rung wired through browser.ts.
import {launchBrowser} from '../dist/journey/browser.js';
const chrome=process.env.MINIPERF_TEST_CHROME;
import {createServer} from 'node:http';
import {once} from 'node:events';
async function serve(t){
  const server=createServer((_,res)=>res.end('<title>t</title><button id=b onclick="document.title=\'clicked\'">Buy</button>'));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  return 'http://127.0.0.1:'+server.address().port+'/';
}
const missing={css:'#gone'},present={css:'#b'};

test('browser: a removed first locator heals through the second and reports it',{skip:!chrome&&'Set MINIPERF_TEST_CHROME',timeout:60000},async t=>{
  const s=await launchBrowser('chrome',{executablePath:chrome,timeout:'8s'},new AbortController().signal);
  t.after(()=>s.close());
  await s.execute({go:await serve(t)});
  const events=[];
  await s.execute({click:[missing,present]},undefined,{heal:{maxAttempts:1,confidence:0.8,reviewDiff:true},onHeal:e=>events.push(e)});
  assert.equal(await s.page.title(),'clicked');
  assert.equal(events.length,1);
  assert.equal(events[0].axis,'deterministic');
  assert.deepEqual(events[0].from,missing);
  assert.deepEqual(events[0].to,present);
  events.length=0;
  await s.execute({click:[present,missing]},undefined,{heal:{maxAttempts:1,confidence:0.8,reviewDiff:true},onHeal:e=>events.push(e)});
  assert.deepEqual(events,[]);
});

test('browser: ai_fallback false with every locator gone fails without a provider call',{skip:!chrome&&'Set MINIPERF_TEST_CHROME',timeout:60000},async t=>{
  const s=await launchBrowser('chrome',{executablePath:chrome,timeout:'2s'},new AbortController().signal);
  t.after(()=>s.close());
  await s.execute({go:await serve(t)});
  let calls=0;
  const rung=async()=>{calls++;};
  await assert.rejects(s.execute({click:[missing,{css:'#also-gone'}]},undefined,
    {aiFallback:false,heal:{maxAttempts:2,confidence:0.8,reviewDiff:true},narrow:rung,full:rung}),/ai_fallback forbidden/);
  assert.equal(calls,0);
});

// covers: rungs 3-4 perform the action themselves through the runtime decision loop
test('a rung that performed the action resolves with no element and one ai heal',async()=>{
  const r=await resolveWithFallback({targets,pinned:async()=>undefined,
    narrow:async()=>({performed:true,to:{instruction:'Click checkout'},confidence:1,reason:'runtime decision loop performed the step'})},{heal},ctx());
  assert.equal(r.performed,true);
  assert.equal(r.element,undefined);
  assert.equal(r.heal.axis,'ai');
  assert.equal(r.heal.attempt,1);
});
test('a rung failure after a possible mutation stops the ladder: full never runs',async()=>{
  let full=0;
  await assert.rejects(resolveWithFallback({targets,pinned:async()=>undefined,
    narrow:async()=>{throw new Error('RUNTIME_AI_ACTION_UNCERTAIN');},full:async()=>{full++;}},{heal},ctx()),/ACTION_UNCERTAIN/);
  assert.equal(full,0);
});
