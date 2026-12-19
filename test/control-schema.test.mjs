import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {parse} from 'yaml';
import {catalog,checkCompatibility,decisionReplySchema, inferVersion, validate} from '../dist/schemas/index.js';
import {planJourney} from '@maxoperf/miniperf';

const project=steps=>({scenarios:{shop:{steps}}});
const errors=steps=>validate('journey-project','1.23.0',project(steps));

test('AI control schemas accept bounded forms and infer the new reader',()=>{
  const steps=[
    {decide:{ai:'Ready?',choices:['yes','no']},save:'answer'},
    {if:{ai:'Ready?'},then:[],else:[]},
    {switch:{ai:'Status?'},cases:{ready:[{decide:{ai:'Complete?'},save:'complete'}],pending:[]}},
    {waitFor:{ai:'Ready?',maxAttempts:4,timeout:'12s',refresh:{url:'https://example.test/status'}}},
    {while:{ai:'More?'},maxAttempts:4,timeout:'15s',refresh:{url:'https://example.test/status'},steps:[]},
    {repeat:3,until:{ai:'Done?'},timeout:'10s',refresh:{url:'https://example.test/status'},steps:[]},
  ];
  assert.equal(inferVersion('journey-project',project(steps)),'1.23.0');
  assert.deepEqual(errors(steps),[]);
  assert.notDeepEqual(validate('journey-project','1.22.0',project([steps[0]])),[]);
});

test('parser rejects missing bounds, unsafe labels and alias duplicates',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.control-schema-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  for(const step of [
    {decide:{ai:'Ready?'}},
    {switch:{ai:'Status?'},cases:{ready:[]}},
    {switch:{ai:'Status?'},cases:{ready:[],constructor:[]}},
    {while:{ai:'More?'},timeout:'15s',steps:[]},
    {waitFor:{ai:'Ready?',maxAttempts:4,'max-attempts':4,timeout:'12s'}},
    {repeat:3,until:{ai:'Done?'},steps:[]},
  ]) {
    await writeFile(file,JSON.stringify({execution:[{executor:'http',scenario:'shop'}],...project([step])}));
    assert.throws(()=>planJourney(file),undefined,JSON.stringify(step));
  }
});

test('published open control fields stay valid in the additive schema',()=>{
  for(const step of [
    {if:{equals:['x','y']},then:[]}, {waitFor:{css:'#ready'}},
    {repeat:3,steps:[]}, {waitFor:{ai:'Ready?',timeout:'2s'}},
  ]) {
    assert.deepEqual(validate('journey-project','1.22.0',project([step])),[]);
    assert.deepEqual(errors([step]),[]);
  }
});

test('compatibility gate still rejects narrowing an existing mapping when variants are appended',()=>{
  const before=catalog.find(e=>e.id==='journey-project'&&e.version==='1.22.0').schema;
  const after=structuredClone(catalog.find(e=>e.id==='journey-project'&&e.version==='1.23.0').schema);
  assert.deepEqual(checkCompatibility(before,after,'1.22.0','1.23.0','Add controls'),[]);
  after.$defs.step.anyOf[1].properties.if={type:'boolean'};
  assert.notDeepEqual(checkCompatibility(before,after,'1.22.0','1.23.0','Add controls'),[]);
});

test('real examples validate and parser rejects mixed effects accepted by legacy schema',async t=>{
  for(const name of ['v1','browser-v1']){
    const value=parse(await readFile(`examples/ai/flow-control/${name}.yaml`,'utf8'));
    assert.deepEqual(validate('journey-project','1.23.0',value),[]);
    assert.equal(inferVersion('journey-project',value),'1.23.0');
  }
  const root=await mkdtemp(join(process.cwd(),'.control-schema-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  for(const step of [
    {decide:{ai:'Ready?'},save:'ready',request:{url:'https://example.test/'}},
    {switch:{ai:'Status?'},cases:{ready:[],pending:[]},click:{css:'#buy'}},
    {while:{ai:'More?'},maxAttempts:2,timeout:'1s',steps:[],request:{url:'https://example.test/'}},
  ]) {
    assert.deepEqual(validate('journey-project','1.22.0',project([step])),[]);
    assert.deepEqual(errors([step]),[]);
    await writeFile(file,JSON.stringify({execution:[{executor:'http',scenario:'shop'}],...project([step])}));
    assert.throws(()=>planJourney(file),undefined,JSON.stringify(step));
  }
});

test('decision reply is closed and preserves false',()=>{
  const reply={schemaVersion:3,kind:'decision',observationId:'obs-1',value:false};
  assert.equal(decisionReplySchema.parse(reply).value,false);
  assert.equal(decisionReplySchema.safeParse({...reply,extra:true}).success,false);
  assert.equal(decisionReplySchema.safeParse({...reply,value:null}).success,false);
});

test('output versions retain legacy values and describe control demand and case positions',()=>{
  const outcome={schemaVersion:'1.0.0',timestampMs:1,execution:0,userId:1,iteration:1,
    position:'1.then.1',sampleKind:'step',outcome:'skipped'};
  assert.equal(inferVersion('journey-outcome',outcome),'1.0.0');
  assert.deepEqual(validate('journey-outcome','1.1.0',outcome),[]);
  const selected={...outcome,position:'1.cases.pending-review.1'};
  assert.equal(inferVersion('journey-outcome',selected),'1.1.0');
  assert.deepEqual(validate('journey-outcome','1.1.0',selected),[]);
  assert.notDeepEqual(validate('journey-outcome','1.0.0',selected),[]);
  const scenario={name:'shop',browsers:['chromium'],concurrency:1,steps:1,iterations:1,durationMs:null,arrivalRate:null,rampMs:0,
    runtimeAI:{perIteration:4,initialDecisions:16,peakDemand:16,decisionsPerStep:1,
      runBudget:{decisionsPerRun:30,maxDecisions:16,status:'within-limit'}}};
  const legacy={schemaVersion:'1.0.0',scenarios:[scenario]};
  assert.equal(inferVersion('journey-plan',legacy),'1.0.0');
  assert.deepEqual(validate('journey-plan','1.1.0',legacy),[]);
  const node={controlVersion:1,kind:'while',path:'steps[2].cases.pending-review[0]',id:'loop',evidence:'http',children:['steps'],
    maxAttempts:4,timeoutMs:10000,intervalMs:1000,refresh:{method:'GET'}};
  const control={...legacy,scenarios:[{...scenario,runtimeAI:{...scenario.runtimeAI,hasControls:true,controls:[node]}}]};
  assert.equal(inferVersion('journey-plan',control),'1.1.0');
  assert.deepEqual(validate('journey-plan','1.1.0',control),[]);
  const leaked={...control,scenarios:[{...control.scenarios[0],runtimeAI:{...control.scenarios[0].runtimeAI,controls:[{...node,refresh:{method:'GET',url:'https://example.test/private'}}]}}]};
  assert.notDeepEqual(validate('journey-plan','1.1.0',leaked),[]);
  assert.notDeepEqual(validate('journey-plan','1.1.0',{...control,scenarios:[{...control.scenarios[0],runtimeAI:{...control.scenarios[0].runtimeAI,peakDemand:-1}}]}),[]);
});

test('real HTTP plan output validates control paths and redacts refresh URLs',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.control-schema-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  const refresh={url:'https://example.test/status',method:'GET'};
  const steps=[{request:{url:'https://example.test/status'}},
    {while:{ai:'More?'},maxAttempts:2,timeout:'2s',refresh,steps:[]},
    {repeat:2,until:{ai:'Done?'},timeout:'2s',refresh,steps:[]}];
  await writeFile(file,JSON.stringify({execution:[{executor:'http',scenario:'shop'}],...project(steps)}));
  const scenarios=planJourney(file,{explain:true});
  const output={schemaVersion:'1.0.0',scenarios};
  assert.equal(inferVersion('journey-plan',output),'1.1.0');
  assert.deepEqual(validate('journey-plan','1.1.0',output),[]);
  assert.deepEqual(scenarios[0].runtimeAI.controls.map(c=>c.path),['steps[1]','steps[2]']);
  assert.deepEqual(scenarios[0].runtimeAI.controls.map(c=>c.refresh),[{method:'GET'},{method:'GET'}]);
});
