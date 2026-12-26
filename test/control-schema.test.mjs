// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {Ajv2020} from 'ajv/dist/2020.js';
import {projectEditor,diagnoseProject} from '../dist/editor/project.js';
import {controlDecision} from '../dist/journey/runtime.js';
import {parseProject} from '../dist/journey/project.js';
import {catalog,checkCompatibility,decisionReplySchema, inferVersion, validate} from '../dist/schemas/index.js';
import {planJourney} from '@maxoperf/miniperf';

const project=steps=>({scenarios:{shop:{steps}}});
const errors=steps=>validate('journey-project','1.32.0',project(steps));

test('AI control schemas accept bounded forms and infer the new reader',()=>{
  const steps=[
    {decide:{ai:'Ready?',choices:['yes','no']},save:'answer'},
    {if:{ai:'Ready?'},then:[],else:[]},
    {switch:{ai:'Status?'},cases:{ready:[{decide:{ai:'Complete?'},save:'complete'}],pending:[]}},
    {waitFor:{ai:'Ready?',maxAttempts:4,timeout:'12s',refresh:{url:'https://example.test/status'}}},
    {while:{ai:'More?'},maxAttempts:4,timeout:'15s',refresh:{url:'https://example.test/status'},steps:[]},
    {repeat:3,until:{ai:'Done?'},timeout:'10s',refresh:{url:'https://example.test/status'},steps:[]},
  ];
  assert.equal(inferVersion('journey-project',project(steps)),'1.32.0');
  assert.deepEqual(errors(steps),[]);
  assert.notDeepEqual(validate('journey-project','1.24.0',project([steps[0]])),[]);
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
    {repeat:3,steps:[]},
  ]) {
    assert.deepEqual(validate('journey-project','1.24.0',project([step])),[]);
    assert.deepEqual(errors([step]),[]);
  }
});

test('compatibility gate still rejects narrowing an existing mapping when variants are appended',()=>{
  const before=catalog.find(e=>e.id==='journey-project'&&e.version==='1.31.0').schema;
  const after=structuredClone(catalog.find(e=>e.id==='journey-project'&&e.version==='1.32.0').schema);
  assert.deepEqual(checkCompatibility(before,after,'1.31.0','1.32.0','Add controls'),[]);
  let legacy=after.$defs.step;
  while(legacy.else)legacy=legacy.else;
  legacy.anyOf[1].properties.if={type:'boolean'};
  assert.notDeepEqual(checkCompatibility(before,after,'1.31.0','1.32.0','Add controls'),[]);
});

test('real examples validate and new controls reject mixed effects',async t=>{
  for(const [name,version] of [['v1','1.35.0'],['browser-v1','1.33.0']]){
    const value=parse(await readFile(`examples/ai/flow-control/${name}.yaml`,'utf8'));
    assert.deepEqual(validate('journey-project',version,value),[]);
    assert.equal(inferVersion('journey-project',value),version);
  }
  const root=await mkdtemp(join(process.cwd(),'.control-schema-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  for(const step of [
    {decide:{ai:'Ready?'},save:'ready',request:{url:'https://example.test/'}},
    {switch:{ai:'Status?'},cases:{ready:[],pending:[]},click:{css:'#buy'}},
    {while:{ai:'More?'},maxAttempts:2,timeout:'1s',steps:[],request:{url:'https://example.test/'}},
  ]) {
    assert.deepEqual(validate('journey-project','1.24.0',project([step])),[]);
    assert.notDeepEqual(errors([step]),[]);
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
  const selected={...outcome,schemaVersion:'1.1.0',position:'1.cases.pending-review.1'};
  assert.equal(inferVersion('journey-outcome',selected),'1.1.0');
  assert.deepEqual(validate('journey-outcome','1.1.0',selected),[]);
  assert.notDeepEqual(validate('journey-outcome','1.0.0',selected),[]);
  const scenario={name:'shop',browsers:['chromium'],concurrency:1,steps:1,iterations:1,durationMs:null,arrivalRate:null,rampMs:0,
    runtimeAI:{perIteration:4,initialDecisions:4,peakDemand:4,decisionsPerStep:1,
      runBudget:{decisionsPerRun:30,maxDecisions:4,status:'within-limit'}}};
  const legacy={schemaVersion:'1.0.0',scenarios:[scenario]};
  assert.equal(inferVersion('journey-plan',legacy),'1.0.0');
  assert.deepEqual(validate('journey-plan','1.1.0',legacy),[]);
  const node={controlVersion:1,kind:'while',path:'steps[2].cases.pending-review[0]',id:'loop',evidence:'http',children:['steps'],
    maxAttempts:4,timeoutMs:10000,intervalMs:1000,refresh:{method:'GET'}};
  const control={...legacy,schemaVersion:'1.1.0',scenarios:[{...scenario,runtimeAI:{...scenario.runtimeAI,hasControls:true,controls:[node]}}]};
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

test('AI control grammar rejects invalid bounds, aliases and destinations offline',()=>{
  const bounded={ai:'Ready?',maxAttempts:2,timeout:'1s'};
  const invalid=[
    {while:{ai:'Ready?'},maxAttempts:2,timeout:'banana',steps:[]},
    ...['2147483648ms','2147483.648s','35791.39415m','0.001ms'].map(timeout=>(
      {while:{ai:'Ready?'},maxAttempts:2,timeout,steps:[]})),

    {while:{ai:'Ready?'},maxAttempts:2,timeout:'0ms',steps:[]},
    {while:{ai:'Ready?'},maxAttempts:31,timeout:'1s',steps:[]},
    {repeat:2,until:{ai:'Ready?'},steps:[]},
    ...['user.id','env.secret','step.value','x.__proto__'].map(save=>({decide:{ai:'Ready?'},save})),
    ...['wait-for','waitFor'].flatMap(key=>[
      {[key]:{...bounded,'max-attempts':1}},
      {[key]:{'max-attempts':1,...bounded}},
      {[key]:{ai:'Ready?',timeout:'2s'}},
    ]),
  ];
  for(const step of invalid){
    const value={execution:[{executor:'browser',scenario:'shop'}],...project([step])};
    assert.throws(()=>parseProject(stringify(value),'trip.yaml'),undefined,JSON.stringify(step));
    assert.ok(errors([step]).length,JSON.stringify(step));
    assert.ok(projectEditor().diagnostics(stringify(value)).length,JSON.stringify(step));
  }
  for(const timeout of [1,2147483647,'2147483647ms','2147483.647s','35791.39410m','0001.50s'])
    assert.deepEqual(errors([{while:{ai:'Ready?'},maxAttempts:1,timeout,steps:[]}]),[],String(timeout));
  for(const key of ['waitFor','wait-for']){
    assert.deepEqual(errors([{[key]:{ai:'Ready?','max-attempts':1,timeout:'1s'}}]),[]);
    const text='scenarios:\n  shop:\n    steps:\n      - '+key+':\n          ';
    const labels=projectEditor().completions(text,{line:4,character:10}).map(c=>c.label);
    for(const name of ['ai','maxAttempts','max-attempts','timeout'])assert.ok(labels.includes(name),name);
  }
});

test('AI waits select the same schema inside repeat for either spelling',async()=>{
  const schema=JSON.parse(await readFile('schemas/journey-v1.schema.json','utf8'));
  const check=new Ajv2020({strict:false}).compile(schema);
  const journey=step=>({
    execution:[{executor:'browser',scenario:'shop'}],
    ...project([{go:'https://example.test/'},{repeat:1,steps:[step]}]),
  });
  const ai={ai:'Is the order ready?',maxAttempts:2,timeout:'1s'};
  for(const name of ['waitFor','wait-for']){
    for(const limit of ['maxAttempts','max-attempts']){
      const value=journey({[name]:{ai:ai.ai,[limit]:2,timeout:'1s'}});
      assert.equal(check(value),true);
      assert.doesNotThrow(()=>parseProject(stringify(value),'trip.yaml'));
    }
    const selector=journey({[name]:{css:'#ready'}});
    assert.equal(check(selector),true);
    assert.deepEqual(validate('journey-project','1.24.0',selector),[]);
    for(const other of [ai,{css:'#ready'}]){
      const alias=name==='waitFor'?'wait-for':'waitFor';
      const duplicate=journey({[name]:ai,[alias]:other});
      assert.equal(check(duplicate),false);
      assert.throws(()=>parseProject(stringify(duplicate),'trip.yaml'),/not both/);
    }
    assert.equal(check(journey({[name]:{ai:ai.ai}})),false);
  }
});

test('native browser selection in a flow-only project selects the supported reader',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.control-schema-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  await writeFile(join(root,'nested.yaml'),stringify({steps:[{go:'https://example.test/'},{if:{ai:'Ready?'},then:[]}]}));
  for(const driver of ['playwright','selenium','k6-browser']){
    const value={execution:[{driver,executor:'browser',scenario:'shop'}],...project([{use:'./nested.yaml'}])};
    const yaml=stringify(value);
    await writeFile(file,yaml);
    if(driver!=='playwright')assert.equal(inferVersion('journey-project',value),'1.32.0');
    assert.deepEqual(validate('journey-project','1.32.0',value),[]);
    assert.deepEqual(diagnoseProject(yaml,file),[]);
    assert.equal(planJourney(file)[0].browserDriver,driver);
  }
});

test('nested repeat validation reports a bounded number of diagnostics',()=>{
  for(const valid of [true,false]){
    let step=valid?{click:{css:'#x'}}:{clickk:{css:'#x'}};
    for(let i=0;i<5;i++)step={repeat:1,steps:[step]};
    const issues=errors([step]);
    assert.equal(issues.length===0,valid);
    assert.ok(issues.length<300,String(issues.length));
  }
});

test('all consumers share the closed decision reply envelope',()=>{
  assert.equal(decisionReplySchema,controlDecision);
  const base={schemaVersion:3,kind:'decision',observationId:'x'.repeat(64),value:false};
  for(const [delta,ok] of [[{},true],[{value:'pending'},true],[{observationId:'x'.repeat(65)},false],
    [{observationId:''},false],[{extra:false},false],[{value:null},false]])
    assert.equal(decisionReplySchema.safeParse({...base,...delta}).success,ok);
});

test('the offline cloud review schema requires every decision field on version 1.1',async()=>{
  const fixtures=JSON.parse(await readFile('schemas/fixtures/cloud-decision-review.json','utf8'));
  const review=fixtures.find(f=>f.id==='cloud-review-file').value;
  const schema=catalog.find(e=>e.id==='cloud-review-file'&&e.version==='1.1.0').schema;
  const validate=new Ajv2020({strict:false}).compile(schema);
  assert.equal(validate(review),true);
  assert.equal(validate({...review,schemaVersion:'1.0.0'}),false);
  for(const field of ['decisionGrant','controls','syncStartRequired']){
    const value=structuredClone(review);
    delete value.test[field];
    assert.equal(validate(value),false,field);
  }
});

test('frozen control plan fixtures match explained demand for HTTP and Selenium',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.control-schema-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  const fixtures=JSON.parse(await readFile('schemas/fixtures/journey-plan-1.1.0.json','utf8'));
  for(const entry of fixtures){
    const browser=entry.value.scenarios[0].browserDriver==='selenium';
    const execution={executor:browser?'browser':'http',scenario:'shop',...(browser&&{driver:'selenium'})};
    const step={while:{ai:'More?'},id:'loop',maxAttempts:4,timeout:'10s',steps:[],
      ...(!browser&&{refresh:{url:'https://example.test/status'}})};
    await writeFile(file,stringify({execution:[execution],...project([step])}));
    if(browser){
      assert.throws(()=>planJourney(file,{explain:true}),/initial navigation/);
      await writeFile(file,stringify({execution:[execution],...project([{go:'https://example.test/'},step])}));
    }
    assert.deepEqual(entry.value,{schemaVersion:'1.1.0',scenarios:JSON.parse(JSON.stringify(planJourney(file,{explain:true})))});
  }
});
