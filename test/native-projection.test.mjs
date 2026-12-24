// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stringify} from 'yaml';
import {nativeProjection} from '../dist/journey/native-projection.js';
import {readProject} from '../dist/journey/project.js';
import {compileSteps} from '../dist/journey/compile.js';
import {runtimeNode} from '../dist/journey/runtime-step.js';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {compileNativeApi} from '../dist/journey/api-native-export.js';

const url='https://example.invalid/books';
const get={id:'lookup',request:{url,status:200,followRedirects:false}};
const check={mode:'runtime',ai:'Is the book in stock?'};
const execution={executor:'http',driver:'k6',scenario:'books',concurrency:3,iterations:2};
const source=(steps=[get,check])=>({version:1,execution:[{...execution}],scenarios:{books:{steps}}});

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'native-projection-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'books.yaml');
  const write=(path,data)=>writeFile(path,stringify(data,{aliasDuplicateObjects:false}));
  await write(join(root,'stock.yaml'),{directives:['Use the inventory field'],steps:[get,check]});
  return async doc=>{
    await write(file,doc);
    const bundle=readProject(file);
    for(const plan of bundle.plans){
      plan.runtimeNodes=new Map();
      plan.steps=await compileSteps(plan.steps,{file,scenario:plan.name,frozen:false,preview:true,signal:t.signal,
        onRuntimeStep:(step,path,mode)=>plan.runtimeNodes.set(step,runtimeNode(plan.name,path,mode,plan.executor))});
    }
    return bundle;
  };
}

test('all native drivers preserve the prepared request order, headers, flow guidance and HTTP broker identities',async t=>{
  const prepare=await fixture(t);
  for(const driver of ['k6','jmeter','locust','gatling']){
    const doc=source([{id:'catalog',use:'./stock.yaml'},check,
      {request:{url:'https://warehouse.invalid/stock',status:200,headers:{'X-Fixture':'warehouse'}}},check]);
    doc.execution[0].driver=driver;
    doc.headers={'X-Fixture':'project',Accept:'application/json'};
    doc.directives=['Public catalog'];
    doc.scenarios.books.headers={'x-fixture':'books'};
    const bundle=await prepare(doc);
    const before=structuredClone(bundle.plans[0].steps);
    const yaml=nativeProjection(bundle);
    assert.deepEqual(bundle.plans[0].steps,before);
    assert.equal(nativeProjection(bundle),yaml);
    const {plan,summary,steps}=compileNativeApi(yaml,driver);
    assert.deepEqual([summary.users,summary.iterations,summary.requests,summary.runtimeCalls],[3,2,12,18]);
    assert.deepEqual(plan.steps.map(step=>step.id),['catalog.lookup','step-4']);
    assert.deepEqual(plan.steps.map(step=>step.headers),['books','warehouse'].map(value=>({'x-fixture':value,accept:'application/json'})));
    assert.deepEqual(steps.map(step=>step.stepId),[1,2,4].map(i=>runtimeNode('books','steps['+i+']','assert','http').stepId));
    assert.deepEqual(steps.map(step=>step.instruction),[
      'Public catalog\nUse the inventory field\n'+check.ai,'Public catalog\n'+check.ai,'Public catalog\n'+check.ai
    ]);
    assert.deepEqual(plan.steps.map(step=>step.assertions.length),[2,1]);
  }
});

test('unnamed flow calls get distinct request IDs without shifting the approved assertion positions',async t=>{
  const prepare=await fixture(t);
  const doc=source([{use:'./stock.yaml'},{use:'./stock.yaml'}]);
  const {steps}=apiNativePlan(nativeProjection(await prepare(doc)));
  assert.deepEqual(steps.map(s=>s.id),['call-1.lookup','call-3.lookup']);
  assert.deepEqual(steps.map(s=>s.assertions[0].id),[1,3].map(i=>runtimeNode('books','steps['+i+']','assert','http').stepId));
});

test('native HTTP projection preserves earlier same-origin response bindings and public JSON payloads',async t=>{
  const prepare=await fixture(t);
  const doc=source([{request:{url,status:200,extract:{book:'$.books[0].id'}}},
    {request:{url:url+'/reserve',method:'POST',status:201,query:{ref:'${book}'},json:{quantity:1}}},check]);
  const result=apiNativePlan(nativeProjection(await prepare(doc)));
  assert.deepEqual(result.steps[0].extract,{book:['books',0,'id']});
  assert.deepEqual(result.steps[1].query,{ref:'book'});
  assert.equal(result.steps[1].body,'{"quantity":1}');
});

test('only a single native HTTP plan with matching, reviewed runtime identities can project',async t=>{
  const prepare=await fixture(t);
  const plain=source();
  delete plain.execution[0].driver;
  assert.equal(nativeProjection(await prepare(plain)),undefined);
  const deterministic=await prepare(source([get]));
  assert.throws(()=>nativeProjection(deterministic),/runtime/i);
  const bundle=await prepare(source());
  const [plan]=bundle.plans;
  const step=plan.steps[1];
  plan.runtimeNodes.set(step,runtimeNode('books','steps[0]','assert','http'));
  assert.throws(()=>nativeProjection(bundle),/identity/i);
  plan.runtimeNodes.delete(step);
  assert.throws(()=>nativeProjection(bundle),/runtime|identity/i);
  const paired=await prepare(source());
  paired.plans.push(paired.plans[0]);
  assert.throws(()=>nativeProjection(paired),/one|single/i);
});

test('native projection refuses unsupported journey semantics instead of stripping them',async t=>{
  const prepare=await fixture(t);
  for(const change of [
    {hooks:{}},{variables:{}},{datasets:{}},{profiles:{}},{tools:{}},{mcp:{}},{ai:{tools:['catalog.lookup']}},
    {headers:{Authorization:'Bearer private-fixture'}},{directives:['Read ${env.KEY}']}
  ]){
    const bundle=await prepare({...source(),...change});
    assert.throws(()=>nativeProjection(bundle),error=>!error.message.includes('private-fixture'));
  }
  for(const request of [
    {url},{url:'http://127.1/books',status:200},{url:'${env.SITE}/books',status:200},
    {...get.request,followRedirects:true},{...get.request,cookies:true},
    {...get.request,retry:{attempts:2,delayMs:5,statuses:[503]}},
    {...get.request,query:{ref:'${unknown}'}}
  ]){
    const bundle=await prepare(source([{request},check]));
    assert.throws(()=>nativeProjection(bundle));
  }
  await assert.rejects(prepare({...source(),browser:'chrome'}),/browser/i);
  for(const extra of [{duration:'1m'},{'ramp-up':'1s'},{arrivalRate:2}]){
    const doc=source();
    Object.assign(doc.execution[0],extra);
    await assert.rejects(prepare(doc),/fixed iterations/i);
  }
  for(const step of [
    {go:url},{transaction:'nested',steps:[get,check]},{...check,hooks:{}},{...check,save:'result'},
    {ai:{mode:'runtime',action:'act',instruction:'Click stock'}},
    {ai:{mode:'runtime',instruction:'Check stock',tools:['catalog.lookup']}}
  ]){
    const bundle=await prepare(source([get,check,step]));
    assert.throws(()=>nativeProjection(bundle));
  }
});

test('cookie isolation applies to every native runtime request or fails before export',async t=>{
  const prepare=await fixture(t);
  const isolated={request:{...get.request,cookies:false}};
  const frozen=await prepare(source([isolated,check,isolated,check]));
  assert.equal(apiNativePlan(nativeProjection(frozen)).isolateCookies,true);
  for(const steps of [[get,isolated,check],[isolated,get,check]]){
    const bundle=await prepare(source(steps));
    assert.throws(()=>nativeProjection(bundle),/cookies: false/);
  }
  const doc=source([isolated]);
  delete doc.execution[0].driver;
  assert.throws(()=>apiNativePlan(stringify(doc)),/runtime assertion/);
});
