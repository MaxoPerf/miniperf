// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseProject} from '../dist/journey/project.js';
import {controlTree} from '../dist/journey/control.js';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import {playwrightControlExport} from '../dist/executors/functional/playwright-control-export.js';
import {seleniumControlExport} from '../dist/executors/functional/selenium-control-export.js';
import {k6BrowserControlExport} from '../dist/executors/load/k6-browser-control-export.js';

const origin='https://shop.example';
const request={request:{url:origin,method:'POST',status:200}};
const decide={decide:{ai:'Ready?'},save:'ready'};
const wait={ai:'Ready?',maxAttempts:1,timeout:1000,refresh:{url:origin}};
const project=(steps,executor)=>JSON.stringify({version:1,execution:[{scenario:'shop',executor}],scenarios:{shop:{steps}}});

test('each execution row pins its own flow calls in each aliased case map',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'control-flow-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'choose.yaml'),'steps: [{decide: {ai: Ready?}, save: flow.answer}]');
  const text=`execution: [{scenario: shop, executor: browser}, {scenario: shop, executor: browser}]
scenarios:
  shop:
    steps:
      - switch: {ai: State?}
        cases: &arms {ready: [{use: ./choose.yaml}], pending: []}
      - switch: {ai: Again?}
        cases: *arms
`;
  const {plans}=parseProject(text,join(dir,'trip.yaml'));
  for(const plan of plans){
    assert.deepEqual(Object.keys(plan.flowPins),['choose.yaml']);
    assert.deepEqual(plan.steps.map(step=>step.cases.ready[0].save),['flow._1.answer','flow._2.answer']);
    assert.deepEqual(plan.steps.map((_,i)=>plan.sources[`steps[${i}].cases.ready[0]`].file),['choose.yaml','choose.yaml']);
  }
});

test('only string switch keys are accepted in project and file flow YAML',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'control-cases-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const row='{switch: {ai: Ready?}, cases: {true: [], "true": [], other: []}}';
  const file=join(dir,'trip.yaml');
  assert.throws(()=>parseProject('scenarios: {shop: {steps: ['+row+']}}',file),/case.*string/i);
  await writeFile(join(dir,'choose.yaml'),'steps: ['+row+']');
  assert.throws(()=>parseProject('scenarios: {shop: {steps: [{use: ./choose.yaml}]}}',file),/case.*string/i);
  assert.doesNotThrow(()=>parseProject('scenarios: {shop: {steps: [{switch: {ai: Ready?}, cases: {"true": [], "false": []}}]}}',file));
});

test('HTTP refresh checks parent origin even when a child has no immediate evidence',()=>{
  const bounded={waitFor:{...wait,refresh:{url:'https://other.example/status'}}};
  for(const parent of [{if:{ai:'Ready?'},then:[bounded]},
    {switch:{ai:'State?'},cases:{ready:[],pending:[bounded]}},
    {repeat:2,steps:[bounded]},{transaction:'nested',steps:[bounded]}]){
    assert.throws(()=>parseProject(project([request,parent],'http'),'trip.yaml'),/same origin/);
  }
  assert.throws(()=>controlTree([request,{if:{ai:'Ready?'},then:[decide]}],'http'),/same step list/);
  assert.doesNotThrow(()=>controlTree([request,{repeat:2,steps:[{request:{url:'https://other.example'}},bounded]}],'http'));
});

test('bounded controls require literal refresh addresses and representable timers',()=>{
  const tree=options=>controlTree([{waitFor:{...wait,...options}}],'http');
  for(const url of [origin+'/${id}',origin+'/?id=${id}'])assert.throws(()=>tree({refresh:{url}}),/refresh/);
  for(const field of ['timeout','interval']){
    for(const value of [2147483648,'10000000s'])assert.throws(()=>tree({[field]:value}),/duration/);
    assert.doesNotThrow(()=>tree({[field]:2147483647}));
    for(const [text,ms] of [['1.001s',1001],['35791.39410m',2147483646]])
      assert.equal(tree({[field]:text})[0][field+'Ms'],ms);
    assert.throws(()=>tree({[field]:'0.000001m'}),/duration/);
  }
});

test('control identities, attempt counts, label and node counts fit the wire contract',()=>{
  const tree=steps=>controlTree(steps,'browser');
  for(const id of ['',null,' ','${state}','x'.repeat(513)])assert.throws(()=>tree([{...decide,id}]),/ID/);
  assert.throws(()=>tree([{waitFor:{ai:'Ready?',timeout:'2s',maxAttempts:31}}]),/attempt/);
  for(const size of [100,101,1100]){
    const labels=Array.from({length:size},(_,i)=>'label_'+String(i).padStart(55,'0'));
    for(const row of [{switch:{ai:'State?'},cases:Object.fromEntries(labels.map(key=>[key,[]]))},{...decide,decide:{...decide.decide,choices:labels}}]){
      if(size===100)assert.doesNotThrow(()=>tree([row]));
      else assert.throws(()=>tree([row]),/labels/);
    }
  }
  assert.throws(()=>tree(Array(101).fill(decide)),/100/);
  for(const save of ['step.state','loop.state'])assert.throws(()=>tree([{...decide,save}]),/destination/);
});

test('all seven native exporters reject ephemeral and credential-shaped decision destinations',()=>{
  const options={origin,runtimeModule:'runtime',playwrightModule:'playwright'};
  const exports=[
    ...[playwrightControlExport,seleniumControlExport,k6BrowserControlExport].map(emit=>step=>emit([{go:origin},step],options)),
    ...['k6','jmeter','locust','gatling'].map(driver=>step=>compileNativeApi(project([request,step],'http'),driver))
  ];
  for(const emit of exports){
    assert.doesNotThrow(()=>emit({...decide,save:'iteration.state'}));
    for(const save of ['user.'+'ghp_'+'a'.repeat(36),'step.state','loop.state']){
      assert.throws(()=>emit({...decide,save}),e=>/destination/.test(e.message)&&!e.message.includes(save));
    }
  }
});

test('a breakpoint by id or position pauses a leaf control before inference or refresh', {timeout:15000},async t=>{
  const {createServer}=await import('node:http');
  const {PassThrough}=await import('node:stream');
  const {runJourney}=await import('../dist/journey/api.js');
  const {breakpoints}=await import('../dist/journey/breakpoints.js');
  const effects=[];
  const server=createServer((req,res)=>{effects.push(req.method);res.setHeader('content-type','application/json');res.end('{}');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/';
  const dir=await mkdtemp(join(tmpdir(),'control-pause-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'trip.yaml');
  await writeFile(file,project([{request:{url,method:'POST'}},{...decide,id:'choice'},{waitFor:{...wait,refresh:{url}}}],'http'));
  const input=new PassThrough(),output=new PassThrough(),pauses=[];
  const ctl=new AbortController();
  const debug=breakpoints(['choice','3'],{input,output,json:true,signal:ctl.signal,abort:()=>ctl.abort()});
  t.after(()=>debug.close());
  output.on('data',data=>{
    const {breakpoint}=JSON.parse(data);
    pauses.push([breakpoint.position,[...effects]]);
    input.write('c\n');
  });
  const runtimeProvider={decideApi:async()=>{throw Error('unexpected assertion')},decideControl:async (_question,evidence)=>{
    effects.push('decision');
    return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true};
  }};
  await runJourney(file,{directory:join(dir,'out'),signal:t.signal,debug,runtimeProvider});
  assert.deepEqual(pauses,[['2',['POST']],['3',['POST','decision']]]);
  assert.deepEqual(effects,['POST','decision','GET','decision']);
});
