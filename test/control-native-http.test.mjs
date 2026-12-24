// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {apiNativeBounds,apiNativeLabels,apiNativePlan} from '../dist/journey/api-native-plan.js';

import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {nativeProjection} from '../dist/journey/native-projection.js';
import {nativeDemand} from '../dist/journey/native-journey.js';
import {readProject} from '../dist/journey/project.js';
import {compileSteps} from '../dist/journey/compile.js';
import {runtimeNode} from '../dist/journey/runtime-step.js';

const request = path => ({request:{url:`http://127.0.0.1:8787/${path}`,status:200}});
test('native plan retains a decision and both authored branches', () => {
  const yaml=JSON.stringify({version:1,execution:[{executor:'http',scenario:'shop'}],
    scenarios:{shop:{steps:[request('order'),{if:{ai:'Ready?'},then:[request('receipt')],else:[request('pending')]}]}}});
  const plan=apiNativePlan(yaml);
  assert.equal(plan.control[1].kind,'if');
  assert.deepEqual(Object.keys(plan.control[1].children),['then','else']);
});

const project=(steps,execution={})=>JSON.stringify({version:1,
  execution:[{executor:'http',scenario:'shop',...execution}],
  headers:{Accept:'application/json'},scenarios:{shop:{steps}}});
const decide={decide:{ai:'Ready?'},save:'ready'};
const refresh={url:request('status').request.url,method:'HEAD'};
const waitFor={ai:'Approved?',refresh,maxAttempts:3,timeout:'5s'};
const branch={if:'${ready}',then:[request('paid')],else:[{waitFor}]};
const choice={switch:{ai:'State?'},cases:{ready:[request('order'),decide],'not-ready':[{waitFor}]}};

test('nested plans retain typed dependencies, case order, refresh metadata and exact source paths',()=>{
  const yaml=project([request('order'),decide,branch,request('order'),choice]);
  const plan=apiNativePlan(yaml);
  const [,save,condition,,select]=plan.control;
  assert.equal(save.destination,'ready');
  assert.equal(condition.kind,'ifValue');
  assert.equal(condition.variable,'ready');
  assert.deepEqual(condition.children.then,[{kind:'request',stepId:plan.steps[1].id}]);
  assert.deepEqual(select.labels,['ready','not-ready']);
  const [wait]=select.children['cases.not-ready'];
  assert.equal(wait.path,'steps[4].cases.not-ready[0]');
  assert.equal(wait.id,wait.path);
  assert.deepEqual([wait.maxAttempts,wait.timeoutMs,wait.intervalMs],[3,5000,1000]);
  assert.deepEqual(wait.refresh,{...refresh,headers:{accept:'application/json'}});
  assert.deepEqual(plan.steps[3].path,['scenarios','shop','steps',4,'cases','ready',0]);
  assert.equal(new Set(plan.steps.map(step=>step.id)).size,4);
  assert.deepEqual(apiNativePlan(yaml.replaceAll('waitFor','wait-for').replaceAll('maxAttempts','max-attempts')),plan);
});

test('native approval counts the maximum reachable arm and nested checks before traffic',()=>{
  const steps=[request('order'),choice];
  assert.doesNotThrow(()=>apiNativePlan(project(steps,{concurrency:2,iterations:3})));
  assert.throws(()=>apiNativePlan(project(steps,{concurrency:2,iterations:4})),/30/);
  const loop={repeat:2,until:{ai:'Done?'},refresh,timeout:'20s',do:[
    {while:{ai:'More?'},refresh,timeout:5000,maxAttempts:2,steps:[{waitFor}]}]};
  const [outer]=apiNativePlan(project([loop])).control;
  assert.equal(outer.kind,'until');
  assert.equal(outer.children.do[0].kind,'while');
  assert.throws(()=>apiNativePlan(project([loop],{iterations:2})),/30/);
});

test('invalid dormant arms cannot attach evidence, bindings, secrets or duplicate identities',()=>{
  const select=steps=>[request('order'),{if:{ai:'Ready?'},then:[request('receipt')],else:steps}];
  const query={request:{...request('next').request,query:{item:'${item}'}}};
  const extract={request:{...request('item').request,extract:{item:'$.id'}}};
  for(const [steps,reason] of [
    [select([decide]),/preceding request/],
    [select([{mode:'runtime',ai:'Check'}]),/preceding request/],
    [select([branch]),/boolean/],
    [select([{request:{...request('x').request,headers:{Authorization:'secret'}}}]),/public/],
    [select([{waitFor:{...waitFor,refresh:{url:refresh.url+'?token=hidden'}}}]),
      {message:'steps[1].else[0].refresh.url must be a public HTTP(S) URL without sensitive parameters'}],
    [select([request('x'),{waitFor:{...waitFor,refresh:{url:'https://other.invalid/'}}}]),/same origin/],
    [select([{id:'dup',...request('x')},{id:'dup',...decide}]),/duplicate/],
    [[request('order'),{if:{ai:'Ready?'},then:[extract],else:[query]}],/earlier/],
    [[request('order'),{decide:{ai:'State?',choices:['ok','no']},save:'ready'},branch],/boolean/],
  ])assert.throws(()=>apiNativePlan(project(steps)),reason);
});

test('projection validates the reviewed tree and nested runtime identity independently',async t=>{
  const root=await mkdtemp(join(tmpdir(),'native-control-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(file,project([request('order'),{...choice,cases:{...choice.cases,
    ready:[request('receipt'),{mode:'runtime',ai:'Check receipt'}]}}],{driver:'k6',iterations:2,concurrency:2}));
  const bundle=readProject(file);
  const [plan]=bundle.plans;
  plan.runtimeNodes=new Map();
  plan.steps=await compileSteps(plan.steps,{file,scenario:plan.name,frozen:false,preview:true,signal:t.signal,
    onRuntimeStep:(step,path,mode)=>plan.runtimeNodes.set(step,runtimeNode(plan.name,path,mode,'http'))});
  const native=apiNativePlan(nativeProjection(bundle));
  assert.equal(nativeDemand(plan),8);
  assert.equal(native.steps[1].assertions[0].id,runtimeNode('shop','steps[1].cases.ready[1]','assert','http').stepId);
  plan.steps[1].switch.ai='Changed?';
  assert.throws(()=>nativeProjection(bundle),/identity|reviewed/);
  plan.steps[1].switch.ai=choice.switch.ai;
  plan.runtimeNodes.clear();
  assert.throws(()=>nativeProjection(bundle),/identity/);
});

test('legacy API requests and deterministic repeats keep their flat plan',()=>{
  const plan=apiNativePlan(project([{repeat:2,do:[request('item')]}]));
  assert.equal(Object.hasOwn(plan,'control'),false);
  assert.deepEqual(plan.steps.map(step=>step.id),['step-1.1.r1','step-1.1.r2']);
});

test('native label and reservation summaries include measured refreshes without summing exclusive cases',()=>{
  const plan=apiNativePlan(project([request('order'),choice]));
  assert.deepEqual(apiNativeBounds(plan),{requests:4,runtimeCalls:4});
  assert.deepEqual(apiNativeLabels(plan),[...plan.steps.map(s=>s.id),'steps[1].cases.not-ready[0]']);
  const loop={repeat:2,until:{ai:'Done?'},refresh,timeout:'20s',do:[request('status'),{waitFor}]};
  const repeated=apiNativePlan(project([loop]));
  assert.deepEqual(apiNativeBounds(repeated),{requests:10,runtimeCalls:8});
  assert.deepEqual(apiNativeLabels(repeated),[repeated.steps[0].id,'steps[0]','steps[0].do[1]']);
});

test('native export uses partitioned worst-case counts and reports the authored refresh path',async()=>{
  const {apiRequestIds,apiSourceMap,compileNativeShard}=await import('../dist/journey/api-native-export.js');
  const yaml=project([request('order'),choice],{concurrency:3,iterations:2});
  const {plan,summary}=compileNativeShard(yaml,'k6',10000,{index:0,count:2});
  assert.deepEqual([summary.users,summary.iterations,summary.requests,summary.runtimeCalls],[2,2,16,16]);
  assert.deepEqual(plan.shard,{index:0,count:2});
  const map=JSON.parse(apiSourceMap('k6',plan));
  assert.deepEqual(map.requests.map(entry=>entry.label),apiRequestIds(plan));
  assert.deepEqual(map.requests.at(-1),{label:'steps[1].cases.not-ready[0]',
    yaml:['scenarios','shop','steps',1,'cases','not-ready',0,'waitFor','refresh']});
  assert.ok(!JSON.stringify(map).includes(waitFor.ai));
});

test('portable exporters cannot drop a decision and unconditionally emit its branches',async()=>{
  const {compilePortableApi}=await import('../dist/journey/api-native-export.js');
  const yaml=project([request('order'),choice]);
  for(const engine of ['k6','jmeter','locust','gatling'])
    await assert.rejects(compilePortableApi(yaml,engine),/portable.*control|control.*portable/i);
});

test('all four public portable helpers reject live control plans',async()=>{
  const sdk=await import('@maxoperf/miniperf');
  for(const name of ['K6','Jmeter','Locust','Gatling'])
    assert.throws(()=>sdk['compilePortable'+name](project([request('order'),choice])),/portable.*control|control.*portable/i);
});

test('native groups reserve the reachable decision bound across all groups',async()=>{
  const {apiNativeGroups,previewApiGroups}=await import('../dist/journey/api-native-groups.js');
  const doc=JSON.parse(project([request('order'),choice],{iterations:2}));
  doc.execution.push({scenario:'other',executor:'http',concurrency:2});
  doc.scenarios.other=doc.scenarios.shop;
  const preview=previewApiGroups(apiNativeGroups(JSON.stringify(doc)));
  assert.deepEqual(preview.totals,{groups:2,users:3,requests:16,runtimeCalls:16});
  doc.execution[1].concurrency=6;
  assert.throws(()=>apiNativeGroups(JSON.stringify(doc)),/30/);
});

test('nested flow calls retain their own output names, guidance and evidence',async t=>{
  const {expandNativeApi}=await import('../dist/journey/api-native-flows.js');
  const root=await mkdtemp(join(tmpdir(),'native-control-flow-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'stock.yaml'),JSON.stringify({outputs:['ready'],directives:['Use the inventory field'],
    steps:[request('order'),decide,request('stock'),{mode:'runtime',ai:'Check available inventory'}]}));
  const arm=[{use:'./stock.yaml',save:'available'},{if:'${available}',then:[request('receipt')]}];
  const yaml=project([request('order'),{if:{ai:'Ready?'},then:arm}]);
  const plan=apiNativePlan(expandNativeApi(yaml,root).yaml);
  const items=plan.control[1].children.then;
  assert.equal(items[1].destination,'available');
  assert.equal(items[3].variable,'available');
  assert.equal(plan.steps[2].assertions[0].instruction,'Use the inventory field\nCheck available inventory');
  await writeFile(join(root,'stock.yaml'),JSON.stringify({outputs:['ready'],steps:[decide]}));
  const cross=project([request('order'),{use:'./stock.yaml',save:'available'}]);
  assert.throws(()=>expandNativeApi(cross,root),/preceding request/);
});

test('nested refreshes may use the parent origin but never its response or an unrelated origin',()=>{
  const yaml=refresh=>project([request('order'),{if:{ai:'Ready?'},then:[{waitFor:{...waitFor,refresh}}]}]);
  assert.doesNotThrow(()=>apiNativePlan(yaml(refresh)));
  assert.throws(()=>apiNativePlan(yaml({url:'https://other.invalid/'})),/same origin/);
  assert.throws(()=>apiNativePlan(project([request('order'),{if:{ai:'Ready?'},then:[decide]}])),/preceding request/);
});

test('native decisions and switches enforce label count and privacy before export',()=>{
  const labels=Array.from({length:101},(_,i)=>'choice_'+i);
  const privateLabel='ghp_'+'a'.repeat(30);
  for(const control of [
    choices=>({decide:{ai:'Classify',choices},save:'answer'}),
    choices=>({switch:{ai:'Classify'},cases:Object.fromEntries(choices.map(label=>[label,[]]))})
  ]){
    const plan=choices=>apiNativePlan(project([request('order'),control(choices)])).control[1];
    assert.deepEqual(plan(labels.slice(0,100)).labels,labels.slice(0,100));
    assert.deepEqual(plan(['ready','pending']).labels,['ready','pending']);
    for(const invalid of [labels,['ready',privateLabel]])
      assert.throws(()=>plan(invalid),{message:'steps[1]: expected 2 to 100 unique safe labels'});
  }
});

test('native controls reject retry schedules before export',()=>{
  assert.throws(()=>apiNativePlan(project([{request:{...request('order').request,
    retry:{attempts:2,delayMs:5,statuses:[503]}}},decide])),/retry/);
});

test('both named arms must save a boolean before a subsequent saved-value condition',()=>{
  const ready=[request('ready'),decide];
  const state={switch:{ai:'State?'},cases:{open:ready,closed:ready}};
  const plan=apiNativePlan(project([request('order'),state,branch]));
  assert.equal(plan.control[2].variable,'ready');
  state.cases.closed=[];
  assert.throws(()=>apiNativePlan(project([request('order'),state,branch])),/boolean/);
});

test('native projection preserves named controls and a typed return from an unnamed flow call',async t=>{
  const root=await mkdtemp(join(tmpdir(),'native-control-flow-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(join(root,'stock.yaml'),JSON.stringify({outputs:['ready'],
    steps:[request('order'),{...decide,id:'availability'}]}));
  await writeFile(file,project([{use:'./stock.yaml',save:'ready'},branch],{driver:'k6'}));
  const bundle=readProject(file);
  const plan=apiNativePlan(nativeProjection(bundle));
  assert.equal(plan.control[1].id,bundle.plans[0].controls[0].id);
  assert.equal(plan.control[1].destination,'ready');
  assert.equal(plan.control[2].variable,'ready');
});

test('exported trees omit nested questions and leave the private host plan intact',async()=>{
  const {publicNativeControl}=await import('../dist/journey/api-native-plan.js');
  const {control}=apiNativePlan(project([request('order'),choice]));
  const copy=publicNativeControl(control);
  assert.equal(copy[1].question,undefined);
  assert.equal(copy[1].children['cases.not-ready'][0].question,undefined);
  assert.deepEqual(copy[1].labels,['ready','not-ready']);
  assert.equal(control[1].children['cases.not-ready'][0].question,waitFor.ai);
});

test('two downstream reads of a returned label compare exactly without another decision',async t=>{
  const {expandNativeApi}=await import('../dist/journey/api-native-flows.js');
  const root=await mkdtemp(join(tmpdir(),'native-control-label-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'classify.yaml'),JSON.stringify({outputs:['state'],
    steps:[request('order'),{decide:{ai:'Status?',choices:['ready','not-ready']},save:'state'}]}));
  const steps=[{use:'./classify.yaml',save:'status'},
    {if:'${status} == "ready"',then:[request('receipt')]},
    {if:{actual:'${status}',equals:'not-ready'},then:[request('pending')]}];
  const {yaml}=expandNativeApi(project(steps),root);
  const plan=apiNativePlan(yaml);
  assert.deepEqual(plan.control.slice(-2).map(node=>[node.kind,node.variable,node.equals]),[
    ['ifValue','status','ready'],['ifValue','status','not-ready']]);
  assert.equal(apiNativeBounds(plan).runtimeCalls,1);
  assert.throws(()=>apiNativePlan(yaml.replace('== "ready"','== "Ready"')),/declared label/);
  assert.throws(()=>apiNativePlan(yaml.replace('== "ready"','')),/boolean/);
});

test('direct emitter inputs revalidate refresh method, literal URL and headers without leaking secrets',async()=>{
  const {publicNativeControl}=await import('../dist/journey/api-native-plan.js');
  const {control}=apiNativePlan(project([{waitFor}]));
  for(const change of [{method:'POST'},{body:'hidden'},{url:'http://127.1/'},{url:'https://example.invalid/?password=hidden'},
    {headers:{Authorization:'hidden'}}]){
    const revised=structuredClone(control);
    Object.assign(revised[0].refresh,change);
    assert.throws(()=>publicNativeControl(revised),error=>!error.message.includes('hidden'));
  }
});

test('private decision names stay separate across repeated file calls on both projection paths',async t=>{
  const {expandNativeApi}=await import('../dist/journey/api-native-flows.js');
  const root=await mkdtemp(join(tmpdir(),'native-control-private-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(join(root,'stock.yaml'),JSON.stringify({steps:[
    request('order'),{...decide,save:'flow.ready'},{if:'${flow.ready}',then:[request('paid')]}]}));
  const call={use:'./stock.yaml'};
  const steps=[call,call,request('other'),{...decide,save:'flow.native._1.ready'},{if:'${flow.native._1.ready}',then:[]}];
  await writeFile(file,project(steps,{driver:'k6'}));
  for(const yaml of [expandNativeApi(project(steps),root).yaml,nativeProjection(readProject(file))]){
    const {control}=apiNativePlan(yaml);
    const saved=control.filter(node=>node.kind==='decide').map(node=>node.destination);
    assert.equal(new Set(saved).size,3);
    assert.deepEqual(control.filter(node=>node.kind==='ifValue').map(node=>node.variable),saved);
  }
  assert.throws(()=>apiNativePlan(project([request('x'),{...decide,save:'flow._1.ready'}])),/generated flow/);
  assert.throws(()=>apiNativePlan(expandNativeApi(project([call,{if:'${flow._1.ready}',then:[]}]),root).yaml),/generated flow/);
});

test('native label validation admits structural paths only within the wire limit',async()=>{
  const {validNativeLabel}=await import('../dist/journey/api-native-plan.js');
  for(const id of ['step-1','steps[17]','steps[0].then[1].cases.yes[22]','outer.steps[0].ready'])
    assert.equal(validNativeLabel(id),true);
  for(const id of [null,'','../x','steps[-1]','steps[1]\n','steps[1].'+'a'.repeat(504)])
    assert.equal(validNativeLabel(id),false);
});

test('mixed decision plans allow assertions and reject unsupported runtime effects before export',()=>{
  const allow={origins:['http://127.0.0.1:8787'],calls:1};
  const check=(action,extra={})=>({ai:{action,mode:'runtime',instruction:'Check order',...extra}});
  const steps=step=>[request('order'),{if:{ai:'Ready?'},then:[request('paid'),step]}];
  assert.equal(apiNativeBounds(apiNativePlan(project(steps(check('assert'))))).runtimeCalls,2);
  for(const step of [check('act',{allow}),check('type',{allow,input:'ok'}),
    {...check('read'),save:'orderId'},check('assert',{tools:['shop.policy']})]){
    const yaml=items=>JSON.stringify({...JSON.parse(project(items)),...(step.ai.tools&&{tools:{shop:'shop.mjs'}})});
    assert.doesNotThrow(()=>apiNativePlan(yaml([request('paid'),step])));
    assert.throws(()=>apiNativePlan(yaml(steps(step))),/assertions without tools/);
  }
});

test('explicit saved boolean comparisons preserve authored source paths in either native arm',()=>{
  for(const operator of ['==','==='])for(const expected of [true,false]){
    const expression='${ready} '+operator+' '+expected;
    const plan=apiNativePlan(project([request('order'),decide,{...branch,if:expression}]));
    const predicate=plan.control[2];
    assert.equal(predicate.variable,'ready');
    assert.equal(predicate.equals,undefined);
    assert.deepEqual(predicate.children[expected?'then':'else'],[{kind:'request',stepId:plan.steps[1].id}]);
    assert.equal(predicate.children[expected?'else':'then'][0].path,'steps[2].else[0]');
    const labels={decide:{ai:'Status?',choices:['true','false']},save:'ready'};
    assert.throws(()=>apiNativePlan(project([request('order'),labels,{...branch,if:expression}])),/boolean/);
  }
  assert.throws(()=>apiNativePlan(project([request('order'),decide,{...branch,if:'${ready} == "false"'}])),/label/);
  const optional=apiNativePlan(project([request('order'),decide,{if:'${ready} == false',then:[request('hold')]}]));
  assert.deepEqual(optional.control[2].children.then,[]);
  assert.equal(optional.control[2].children.else[0].stepId,optional.steps[1].id);
});

test('native reservation counts only live controls on the most expensive reachable arm',()=>{
  const yaml=project([request('order'),{if:{ai:'Ready?'},then:[request('a'),decide],else:[request('b'),{waitFor}]}]);
  const plan=apiNativePlan(yaml);
  assert.equal(apiNativeBounds(plan).runtimeCalls,4);
  assert.equal(apiNativeBounds(plan,new Set(['steps[1]','steps[1].else[1]'])).runtimeCalls,1);
  assert.equal(apiNativeBounds(plan,new Set(['steps[1]','steps[1].then[1]','steps[1].else[1]'])).runtimeCalls,0);
});
