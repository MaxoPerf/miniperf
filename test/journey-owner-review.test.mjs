// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {planJourneyOwners,compileJourney} from '@maxoperf/miniperf';
import {reader} from './helpers-reader.mjs';

async function project(t,steps,executor='http'){
  const dir=await mkdtemp(join(tmpdir(),'owners-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor}],scenarios:{shop:{steps}}}));
  return {file,dir};
}
const status={request:{url:'https://shop.example/status'}};
const rule={version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]};

test('review binds the fresh rule in a verified lock, keeping the source choice and runtime scope',async t=>{
  const {file,dir}=await project(t,[status,{if:{ai:'Is the order confirmed?',mode:'compile-on-run'},then:[status,{ai:{action:'assert',instruction:'Verify the order',mode:'runtime'}}]}]);
  const before=await planJourneyOwners(file,{signal:t.signal});
  assert.deepEqual(await readdir(dir),['shop.yaml']);
  assert.deepEqual(before.map(o=>o.owner),['shop.steps[1]','shop.steps[1].then[1]']);
  assert.equal(before[0].operation,null);
  assert.deepEqual(before[1].operation.modes,['assert']);
  assert.deepEqual(before[1].origins,['https://shop.example']);
  await assert.rejects(planJourneyOwners(file,{signal:t.signal,prepared:true}));
  await compileJourney(file,{signal:t.signal,compileProvider:{compilePredicate:async()=>({kind:'compiled',predicate:rule})}});
  const after=await planJourneyOwners(file,{signal:t.signal,prepared:true});
  assert.deepEqual(after[0].operation,{kind:'rule',rule});
  assert.equal(after[0].mode.effective,'compile-on-run');
  assert.match(after[0].operationDigest,/^[a-f0-9]{64}$/);
  assert.deepEqual(after[1],before[1]);
  assert.equal((await planJourneyOwners(file,{signal:t.signal}))[0].operation,null);
});
test('a sentence rule is reviewed only after a provider compiled it',async t=>{
  const {file}=await project(t,[status,{ai:{instruction:'Expect status 200',mode:'compiled',action:'assert'}}]);
  const initial=await planJourneyOwners(file,{signal:t.signal});
  assert.equal(initial[0].operation,null);
  await compileJourney(file,{signal:t.signal,provider:reader});
  const reviewed=await planJourneyOwners(file,{signal:t.signal,prepared:true});
  assert.deepEqual(reviewed[0].operation,{kind:'rule',rule});
  assert.equal(reviewed[0].mode.resolved,'compiled');
  const source=rows=>rows.map(({operation,operationDigest,mode:{resolved,...mode},...row})=>({...row,mode}));
  assert.deepEqual(source(reviewed),source(initial));
});
test('same-origin action changes are bound without exposing selector values',async t=>{
  async function review(css){
    const {file}=await project(t,[{go:'https://shop.example'},{ai:{instruction:'Choose the checkout lane',mode:'compiled'}}],'browser');
    await compileJourney(file,{signal:t.signal,compileProvider:{compile:async()=>[{click:{css}}]}});
    return (await planJourneyOwners(file,{signal:t.signal,prepared:true}))[0];
  }
  const a=await review('#left'),b=await review('#right');
  assert.equal(a.operation.steps[0].kind,'click');
  assert.notEqual(a.operationDigest,b.operationDigest);
  assert.ok(!JSON.stringify(a).includes('#left'));
});
test('quoted demand counts each possible owner but mutually exclusive branches once',async t=>{
  const {planJourneyLive}=await import('@maxoperf/miniperf');
  const live={ai:{action:'assert',instruction:'Check the order state',mode:'runtime'}};
  const {file}=await project(t,[status,{if:{ai:'Is it available?',mode:'runtime'},then:[status,live],else:[status,live]}]);
  const data=JSON.parse(await (await import('node:fs/promises')).readFile(file,'utf8'));
  Object.assign(data.execution[0],{concurrency:2,iterations:3});
  await writeFile(file,JSON.stringify(data));
  assert.deepEqual(await planJourneyLive(file,{signal:t.signal}),{maxDecisions:12,owners:[
    {owner:'shop.steps[1]',maxDecisions:6},
    {owner:'shop.steps[1].then[1]',maxDecisions:6},
    {owner:'shop.steps[1].else[1]',maxDecisions:6}
  ]});
});
test('Auto unresolved is not an implicit runtime grant, explicit fallback requires a prepared review',async t=>{
  const {planJourneyLive}=await import('@maxoperf/miniperf');
  // Without a mode it is the same: AI has not chosen yet.
  assert.deepEqual(await planJourneyLive((await project(t,[status,{if:'Is it available?',then:[status]}])).file,{signal:t.signal}),{maxDecisions:0,owners:[]});
  const {file}=await project(t,[status,{if:{ai:'Is this order ready for delivery?',mode:'auto'},then:[status]}]);
  assert.deepEqual(await planJourneyLive(file,{signal:t.signal}),{maxDecisions:0,owners:[]});
  await compileJourney(file,{signal:t.signal,authorizeRuntimeControl:()=>true,compileProvider:{compilePredicate:async()=>({kind:'needs-runtime'})}});
  assert.deepEqual(await planJourneyLive(file,{signal:t.signal,prepared:true}),{maxDecisions:1,owners:[{owner:'shop.steps[1]',maxDecisions:1}]});
});


test('branch effects do not expand live evidence origins',async t=>{
  const {file}=await project(t,[status,{if:{ai:'Is it ready?',mode:'runtime'},then:[{request:{url:'https://other.example/private?token=hidden'}}]}]);
  const [owner]=await planJourneyOwners(file,{signal:t.signal});
  assert.deepEqual(owner.origins,['https://shop.example']);
  assert.match(owner.effects[0].description,/https:\/\/other\.example/);
  assert.equal(owner.effects[0].origin,undefined);
  assert.ok(!JSON.stringify(owner).includes('hidden'));
});

test('browser navigation resolves base URL, and a branch leaves both origins possible',async t=>{
  const {file}=await project(t,[{go:{url:'/home'}},{ai:{instruction:'Check page',mode:'runtime',action:'assert'}},{if:'Is it ready?',then:[{go:'https://other.example'}]},{ai:{instruction:'Check again',mode:'runtime',action:'assert'}}],'browser');
  const data=JSON.parse(await (await import('node:fs/promises')).readFile(file,'utf8'));
  data.scenarios.shop.browser={baseURL:'https://shop.example'};
  await writeFile(file,JSON.stringify(data));
  const owners=await planJourneyOwners(file,{signal:t.signal});
  assert.deepEqual(owners[0].origins,['https://shop.example']);
  assert.deepEqual(owners.at(-1).origins,['https://other.example','https://shop.example']);
});
test('a live question after or inside a control keeps every origin that its page can have',async t=>{
  const go=origin=>({go:origin}),a='https://a.example',b='https://b.example',c='https://c.example';
  const ask={ai:'Is it ready?',mode:'runtime'},live={if:ask,then:[{wait:'1s'}]};
  const origins=async steps=>Object.fromEntries((await planJourneyOwners((await project(t,steps,'browser')).file,{signal:t.signal})).map(o=>[o.owner.slice(5),o.origins]));
  // Bug: every question after the first control had no origin, and a hosted review of it failed.
  assert.deepEqual((await origins([go(a),live,live]))['steps[2]'],[a]);
  assert.deepEqual((await origins([go(a),{if:ask,then:[go(b)],else:[go(c)]},live]))['steps[2]'],[b,c]);
  const loop=await origins([go(a),{while:ask,maxAttempts:2,timeout:'10s',interval:'1s',steps:[live,go(b)]},live]);
  assert.deepEqual(loop,{'steps[1]':[a,b],'steps[1].steps[0]':[a,b],'steps[2]':[a,b]});
  const until=await origins([go(a),{repeat:2,until:ask,timeout:'10s',interval:'1s',steps:[live,go(b)]},live]);
  assert.deepEqual(until,{'steps[1]':[b],'steps[1].steps[0]':[a,b],'steps[2]':[b]});
});
