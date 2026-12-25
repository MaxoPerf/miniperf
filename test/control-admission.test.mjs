// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runJourney,compileJourney,planJourney} from '@maxoperf/miniperf';
import {inspectFrozenPlan} from '../dist/journey/api.js';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'control-admission-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{
    steps:[{id:'gate',if:{ai:'Ready?'},then:[{click:'#buy'}]}]}}}));
  return {file,directory:join(root,'out')};
}

test('legacy evaluators cannot authorize a control before launch',async t=>{
  const {file,directory}=await fixture(t);
  await assert.rejects(runJourney(file,{directory,signal:t.signal,runtimeProvider:{decide(){throw Error('must never be called');}}}),/mode: compiled.*--runtime-provider/);
});
test('frozen control inspection preserves typed broker metadata without inference',async t=>{
  const {file}=await fixture(t);
  await compileJourney(file,{signal:t.signal});
  const nodes=[];
  const result=await inspectFrozenPlan(file,t.signal,nodes);
  assert.equal(result.executions[0].runtime,true);
  assert.equal(nodes.length,1);
  assert.equal(nodes[0].mode,'decide');
  assert.equal(nodes[0].control.id,'gate');
  assert.equal(nodes[0].control.path,'steps[0]');
  assert.equal(nodes[0].control.question,'Ready?');
});

const nav={go:'https://example.test/shop'};
const request={request:{url:nav.go,status:200}};
const gate={decide:{ai:'Ready?'},save:'ready'};

test('planning, compiling and running reject invalid dormant actions and selected evidence drivers offline',async t=>{
  const {file,directory}=await fixture(t);
  const variants=[
    ['http','k6',[request,{if:{ai:'Ready?'},then:[],else:[{request:{url:nav.go}}]}],/steps\[1\]\.else\[0\]/],
    ['http','k6',[request,gate,{if:'${missing}',then:[]}],/boolean/],
    ['browser','playwright',[gate],/initial navigation/],
    ['browser','k6-browser',[nav,{if:{ai:'Ready?'},then:[],else:[{openWindow:nav.go}]}],/steps\[1\]\.else\[0\]/],
    ['browser',undefined,[{switch:{ai:'State?'},cases:{ready:[],later:[{if:{invalid:'yes'},then:[]}]}}],/shop\.steps\[0\]\.cases\.later\[0\]/],
    ['browser',undefined,[gate],/shop\.steps\[0\].*isolated browser evidence/, {browser:'firefox'}],
    ['browser',undefined,[{repeat:30,steps:[gate]},gate],/shop\.steps\[1\].*30/],
    ['browser',undefined,[gate],/shop\.steps\[0\].*unknown/, {duration:'1s'}],
  ];
  for(const [executor,driver,steps,reason,settings] of variants){
    await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor,driver,...settings}],scenarios:{shop:{steps}}}));
    for(const explain of [false,true])assert.throws(()=>planJourney(file,{explain}),reason);
    await assert.rejects(compileJourney(file,{signal:t.signal}),reason);
    await assert.rejects(compileJourney(file,{signal:t.signal,live:true,evaluateRuntime:true}),reason);
    await assert.rejects(runJourney(file,{directory,signal:t.signal}),reason);
  }
});

test('resolved visual assertions cannot exceed the control budget or publish an over-budget lock',async t=>{
  const {file,directory}=await fixture(t);
  const steps=[gate,{ai:'Verify the photo shows a person facing a mountain lake.'}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'browser',concurrency:10}],scenarios:{shop:{steps}}}));
  const compileProvider={compile:async()=>[{runtime:'assert'}]};
  const reason=/shop\.steps\[1\].*30/;
  await assert.rejects(compileJourney(file,{compileProvider,signal:t.signal}),reason);
  const {lockPath,compileSteps}=await import('../dist/journey/compile.js');
  const {readProject}=await import('../dist/journey/project.js');
  const {compilationInputs}=await import('../dist/journey/dependencies.js');
  await assert.rejects(access(lockPath(file)),{code:'ENOENT'});
  // Simulate a valid lock produced by an older compiler that admitted the resolved estimate.
  const bundle=readProject(file),plan=bundle.plans[0];
  await compileSteps(plan.steps,{...compilationInputs(bundle,plan),file,scenario:plan.name,
    provider:compileProvider.compile,signal:t.signal,frozen:false});
  assert.throws(()=>planJourney(file,{explain:true}),reason);
  await assert.rejects(compileJourney(file,{frozen:true,signal:t.signal}),reason);
  await assert.rejects(runJourney(file,{directory,frozen:true,signal:t.signal}),reason);
});

test('unrelated tools and MCP declarations add no provider follow-up turns to a control',async t=>{
  const {file}=await fixture(t);
  const {doctorCommand}=await import('../dist/journey/doctor.js');
  const log=t.mock.method(console,'log',()=>{});
  for(const declarations of [{tools:{shop:'./shop.mjs'}},{mcp:{}}]){
    await writeFile(file,JSON.stringify({version:1,...declarations,execution:[{scenario:'shop',executor:'http'}],
      scenarios:{shop:{steps:[request,{if:{ai:'Ready?'},then:[]}]}}}));
    await doctorCommand([file,'--json','--cost-per-request','0.02']);
    assert.deepEqual(JSON.parse(log.mock.calls.at(-1).arguments[0]).estimate,{concurrentUsers:1,maxRequests:1,maxCostUsd:0.02});
  }
});

test('doctor prices only optional tools on runtime steps along the most expensive arm',async t=>{
  const {file}=await fixture(t);
  const {doctorCommand}=await import('../dist/journey/doctor.js');
  const log=t.mock.method(console,'log',()=>{});
  const check=tools=>({ai:{instruction:'Does the cart match?',mode:'runtime',tools}});
  const steps=[request,{if:{ai:'Ready?'},then:[request,check(['shop.stock'])],
    else:[request,check([{call:'shop.stock'}]),request,check([])]}];
  await writeFile(file,JSON.stringify({tools:{shop:'./shop.mjs'},execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  await doctorCommand([file,'--json','--cost-per-request','0.02']);
  assert.deepEqual(JSON.parse(log.mock.calls.at(-1).arguments[0]).estimate,{concurrentUsers:1,maxRequests:6,maxCostUsd:0.12});
});

test('budget errors locate the decision inside the expanded flow',async t=>{
  const {file,directory}=await fixture(t);
  await writeFile(join(file,'..','choose.yaml'),'steps:\n  - decide: {ai: Ready?}\n    save: ready\n');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'browser',concurrency:31}],
    scenarios:{shop:{steps:[{use:'./choose.yaml'}]}}}));
  const location=/shop\.steps\[0\].*choose\.yaml:2:\d+.*30/;
  assert.throws(()=>planJourney(file),location);
  await assert.rejects(compileJourney(file,{signal:t.signal}),location);
  await assert.rejects(runJourney(file,{directory,signal:t.signal}),location);
});

test('native control ramp aliases pin the reviewed schedule and invalidate a changed frozen ramp',async t=>{
  const {file}=await fixture(t);
  const {readProject}=await import('../dist/journey/project.js');
  const {compilationInputs}=await import('../dist/journey/dependencies.js');
  const write=(ramp)=>writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http',driver:'k6',...ramp}],
    scenarios:{shop:{steps:[request,gate]}}}));
  const rampPin=()=>{const bundle=readProject(file);return compilationInputs(bundle,bundle.plans[0]).dependencies;};
  await write({rampUp:'1s'});
  const original=rampPin();
  await compileJourney(file,{signal:t.signal});
  await write({'ramp-up':'1s'});
  assert.deepEqual(rampPin(),original);
  await compileJourney(file,{signal:t.signal,frozen:true});
  await write({rampUp:'2s'});
  assert.notDeepEqual(rampPin(),original);
  await assert.rejects(compileJourney(file,{signal:t.signal,frozen:true}),/stale/i);
});

test('native HTTP hooks require frozen local trust and use the exact reviewed module bytes',async t=>{
  const {file,directory}=await fixture(t);
  const {frozenControlProject}=await import('../dist/journey/api.js');
  const module=join(file,'..','events.mjs'),code='export function note() { return 1; }';
  await writeFile(module,code);
  await writeFile(file,JSON.stringify({version:1,tools:{events:'./events.mjs'},hooks:{beforeRun:[{call:'events.note'}]},
    execution:[{scenario:'shop',executor:'http',driver:'k6'}],scenarios:{shop:{steps:[request,gate]}}}));
  await compileJourney(file,{signal:t.signal});
  const options={directory,signal:t.signal,allowGenerated:true};
  await assert.rejects(runJourney(file,{...options,frozen:true}),/trust-tools/);
  await assert.rejects(runJourney(file,{...options,trustTools:true}),/frozen/);
  const reviewed=await frozenControlProject(file,t.signal,'k6');
  assert.equal(Buffer.from(reviewed.plans[0].nativeHookBundle.payload.files['events.mjs'],'base64').toString(),code);
  await writeFile(module,code.replace('1','2'));
  await assert.rejects(frozenControlProject(file,t.signal,'k6'),/dependency drift \(changed events\.mjs\)/);
});
