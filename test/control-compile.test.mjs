// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {compileJourney,planJourney,runJourney} from '@maxoperf/miniperf';
import {compileSteps,lockPath} from '../dist/journey/compile.js';

async function fixture(t,steps) {
  const root=await mkdtemp(join(tmpdir(),'mp-controls-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{steps}}}));
  return {file,scenario:'shop',signal:t.signal,directory:join(root,'out')};
}

test('the lock and selectors cover every switch arm without inferring the choice', async t=>{
  const steps=[{switch:{ai:'Which page?'},cases:{
    ready:[{ai:'Select the top product by rating',id:'product'}],
    busy:[{ai:'Choose the shortest queue',id:'queue'}]
  }}];
  const options=await fixture(t,steps);
  const calls=[];
  const provider=async instruction=>{
    calls.push(instruction);
    return [{click:{css:'#item'+calls.length}}];
  };
  const compiled=await compileSteps(steps,{...options,provider});
  assert.deepEqual(calls,['Select the top product by rating','Choose the shortest queue']);
  assert.deepEqual(compiled[0].cases.busy,[{id:'queue',click:{css:'#item2'}}]);
  assert.equal(steps[0].cases.busy[0].id,'queue');
  assert.deepEqual(await compileSteps(steps,{...options,frozen:true}),compiled);
  const before=await readFile(lockPath(options.file),'utf8');
  await compileSteps(steps,{...options,preview:true,until:'steps[0].cases.busy[0]'});
  assert.equal(await readFile(lockPath(options.file),'utf8'),before);
  steps[0].cases.busy[0].ai='Choose a different queue';
  await assert.rejects(compileSteps(steps,{...options,frozen:true}),/stale/);
});

test('strict replay rejects a dormant live control before opening a browser or evaluating it', async t=>{
  const options=await fixture(t,[{if:'false',then:[{decide:{ai:'Ready?'},save:'ready'}]}]);
  const {file}=options;
  let calls=0;
  const provider={compile:async()=>{calls++;throw Error('unexpected compile');},decide:async()=>{calls++;throw Error('unexpected runtime');}};
  await compileJourney(file,{...options,provider});
  await assert.rejects(runJourney(file,{...options,provider,strictReplay:true}),/strict replay requires.*frozen/i);
  await assert.rejects(runJourney(file,{...options,provider,strictReplay:true,frozen:true}),/strict replay.*runtime/i);
  assert.equal(calls,0);
});

test('offline diagnostics identify the authored flow, exact case path and line',async t=>{
  const options=await fixture(t,[{use:'./availability.yaml'}]);
  await writeFile(join(options.file,'..','availability.yaml'),`steps:
  - switch: {ai: "Which?"}
    cases:
      sold: []
      in-stock:
        - decide: {ai: " "}
          save: answer
`);
  const failure=/shop\.steps\[0\]\.cases\.in-stock\[0\].*availability\.yaml:6:11/;
  await assert.rejects(compileJourney(options.file,options),failure);
  await assert.rejects(runJourney(options.file,options),failure);
});

test('live compilation cannot observe a control without runtime approval',async t=>{
  const options=await fixture(t,[{decide:{ai:'Ready?'},save:'ready'}]);
  await assert.rejects(compileJourney(options.file,{...options,live:true}),/evaluate-runtime/);
});

test('HTTP decision evidence is local to the list and refresh stays on the request origin',async t=>{
  const {file}=await fixture(t,[]);
  const request={request:{url:'https://shop.example/orders'}};
  const decision={decide:{ai:'Ready?'},save:'ready'};
  const write=steps=>writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  await write([request,{switch:{ai:'Which?'},cases:{ready:[],pending:[decision]}}]);
  assert.throws(()=>planJourney(file),/cases\.pending\[0\].*preceding request/);
  const wait=url=>({waitFor:{ai:'Ready?',timeout:'2s',maxAttempts:2,refresh:{url}}});
  await write([request,wait('https://other.example/status')]);
  assert.throws(()=>planJourney(file),/same origin/);
  await write([request,wait('https://shop.example:443/status')]);
  assert.doesNotThrow(()=>planJourney(file));
});

test('explain exposes reviewed control paths and evidence without leaking questions or URLs',async t=>{
  const {file}=await fixture(t,[{switch:{ai:'Internal question?'},cases:{ready:[],busy:[
    {waitFor:{ai:'Private details?',maxAttempts:2,timeout:'5s'}}
  ]}}]);
  const [summary]=planJourney(file,{explain:true});
  assert.deepEqual(summary.runtimeAI.controls.map(({path,evidence})=>[path,evidence]),[
    ['steps[0]','page'],['steps[0].cases.busy[0]','page']
  ]);
  assert.doesNotMatch(JSON.stringify(summary),/Internal question|Private details/);
  const [details]=planJourney(file,{explain:true,showGuidance:true});
  assert.equal(details.runtimeAI.controls[1].question,'Private details?');
});

test('expanded flows cannot borrow a caller response and duplicate IDs locate the second decision',async t=>{
  const {file}=await fixture(t,[]);
  const decision={id:'check',decide:{ai:'Ready?'},save:'ready'};
  const write=steps=>writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  const request={request:{url:'https://shop.example/'}};
  await writeFile(join(file,'..','review.yaml'),JSON.stringify({steps:[decision]}));
  await write([request,{use:'./review.yaml'}]);
  assert.throws(()=>planJourney(file),/preceding request.*review\.yaml:1:/);
  await write([request,decision,request,decision]);
  assert.throws(()=>planJourney(file),/duplicate control ID.*shop\.yaml:1:/);
  await write([request,decision]);
  assert.equal(planJourney(file,{explain:true})[0].runtimeAI.capability,'aiControlV1');
  await write([request]);
  assert.equal(Object.hasOwn(planJourney(file,{explain:true})[0].runtimeAI,'capability'),false);
});

test('ordinary and forced correlation never probe requests from alternate paths',async t=>{
  const {file,signal}=await fixture(t,[]);
  const origin='http://127.0.0.1:8080';
  const fetch=t.mock.method(globalThis,'fetch',async()=>new Response('{}',{status:200}));
  const arm=name=>[{ai:{instruction:'Submit the '+name+' action and expect 200',allow:{methods:['POST'],origins:[origin]}}}];
  const decision={switch:{ai:'Which action?'},cases:{buy:arm('buy'),cancel:arm('cancel')}};
  const compileProvider={compile:async text=>[{request:{method:'POST',url:origin+(text.includes('buy')?'/buy':'/cancel'),status:200}}]};
  for(const branch of [decision,{if:'false',then:arm('buy'),else:arm('cancel')},{repeat:0,steps:[...arm('buy'),...arm('cancel')]}]){
    await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:[
      {transaction:'checkout',steps:[{request:{url:origin}},branch]}
    ]}}}));
    await compileJourney(file,{signal,compileProvider});
    await compileJourney(file,{signal,compileProvider,correlation:{force:true}});
    assert.equal(fetch.mock.callCount(),0);
  }
});

test('direct and flow control questions reject credential literals before provider use',async t=>{
  const options=await fixture(t,[]);
  const {file}=options;
  const decision={decide:{ai:'Confirm that the password is sample-value.'},save:'ready'};
  await writeFile(join(file,'..','review.yaml'),JSON.stringify({steps:[decision]}));
  let calls=0;
  const provider={compile:async()=>{calls++;return [];},decideControl:async()=>{calls++;return true;}};
  for(const step of [decision,{use:'./review.yaml'}]){
    await writeFile(file,JSON.stringify({execution:[{scenario:'shop'}],scenarios:{shop:{steps:[{if:false,then:[step]}]}}}));
    const diagnostic=error=>/public control text/.test(error.message)&&!error.message.includes('sample-value');
    assert.throws(()=>planJourney(file),diagnostic);
    await assert.rejects(compileJourney(file,{...options,provider}),diagnostic);
    await assert.rejects(runJourney(file,{...options,provider}),diagnostic);
  }
  assert.equal(calls,0);
});

test('freeze and reopen preserve separate local decisions in repeated flow calls',async t=>{
  const {previewJourneyFreeze,freezeJourney}=await import('@maxoperf/miniperf');
  const {file,signal,directory}=await fixture(t,[
    {decide:{ai:'Keep existing binding?'},save:'flow.frozen1'},
    {use:'./check.yaml'},{use:'./check.yaml'}
  ]);
  await mkdir(join(file,'..','checks'));
  await writeFile(join(file,'..','check.yaml'),JSON.stringify({steps:[{use:'./checks/local.yaml'}]}));
  await writeFile(join(file,'..','checks','guidance.md'),'Keep the checkout visible.');
  await writeFile(join(file,'..','checks','local.yaml'),JSON.stringify({instructions:['guidance.md'],steps:[
    {decide:{ai:'Is the checkout ready?'},save:'flow.ready'},
    {if:'flow.ready',then:[{ai:'Choose a checkout lane'}]},
    {assert:{expression:'flow.ready == true && "flow._1.ready" == "flow._1.ready"'}},
    {ai:{instruction:'Review ${flow.ready}',mode:'runtime',action:'assert'}}
  ]}));
  let calls=0;
  await compileJourney(file,{signal,compileProvider:{compile:async()=>[{click:{css:'#lane'+(++calls)}}]}});
  const preview=await previewJourneyFreeze(file);
  const frozen=await freezeJourney(file,directory,preview.revision);
  const reopened=join(directory,frozen.entry);
  const controls=planJourney(reopened,{explain:true})[0].runtimeAI.controls;
  const {readProject}=await import('../dist/journey/project.js');
  const steps=readProject(reopened).plans[0].steps;
  const names=controls.map(node=>node.destination);
  assert.deepEqual(names,['flow.frozen1','flow._1.ready','flow._2.ready']);
  for(const [i,index] of [1,5].entries()){
    assert.equal(steps[index+1].if,names[i+1]);
    assert.equal(steps[index+2].assert.expression,names[i+1]+' == true && "flow._1.ready" == "flow._1.ready"');
    assert.deepEqual(steps[index+3].ai.directives,['Keep the checkout visible.']);
    assert.equal(steps[index+3].ai.instruction,'Review ${flow._'+(i+1)+'.ready}');
    assert.equal(steps[index+1].then[0].ai.compiled[0].click.css,'#lane'+(i+1));
  }
  await compileJourney(reopened,{signal,frozen:true});
  assert.equal(calls,2);
});

test('frozen HTTP flow decisions select the same requests as their source',async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {freezeJourney,previewJourneyFreeze}=await import('@maxoperf/miniperf');
  const hits=[],bodies=[];
  const server=createServer(async(req,res)=>{
    hits.push(req.url);
    if(req.url==='/scope'){let body='';for await(const chunk of req)body+=chunk;bodies.push(JSON.parse(body));}
    res.writeHead(200,{'content-type':'application/json'});
    res.end('{"status":"open"}');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const {file,directory,signal}=await fixture(t,[]);
  const request=path=>({request:{url:base+path}});
  await writeFile(join(file,'..','choose.yaml'),JSON.stringify({steps:[
    request('/status'),{decide:{ai:'Ready?'},save:'flow.ready'},
    {if:'flow.ready',then:[{ai:{instruction:'Check the available lane and expect 200',allow:{methods:['GET'],origins:[base]}}}],else:[request('/no')]}
  ]}));
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:[
    {use:'./choose.yaml'},{use:'./choose.yaml'},{request:{method:'POST',url:base+'/scope',json:'${flow}'}}
  ]}}}));
  await compileJourney(file,{signal,compileProvider:{compile:async()=>[{request:{method:'GET',url:base+'/yes',status:200}}]}});
  assert.deepEqual(hits,[]);
  const preview=await previewJourneyFreeze(file);
  const frozen=await freezeJourney(file,directory,preview.revision);
  for(const [index,project] of [file,join(directory,frozen.entry)].entries()){
    const answers=[true,false];
    hits.length=0;bodies.length=0;
    const runtimeProvider={decideControl:async (_question,evidence)=>({
      schemaVersion:3,kind:'decision',value:answers.shift(),observationId:evidence.observationId
    })};
    await runJourney(project,{signal,frozen:true,runtimeProvider,directory:join(directory,'results-'+index)});
    assert.deepEqual(hits,['/status','/yes','/status','/no','/scope']);
    assert.deepEqual(bodies,[{_1:{ready:true},_2:{ready:false}}]);
    assert.deepEqual(answers,[]);
  }
});

test('frozen pinned workspace flows retain their effective runtime action',async t=>{
  const {previewJourneyFreeze,freezeJourney}=await import('@maxoperf/miniperf');
  const {describePins,hashBytes,saveSnapshot}=await import('../dist/journey/flow-storage.js');
  const {readProject}=await import('../dist/journey/project.js');
  const {file,directory,signal}=await fixture(t,[]);
  const key='maxoperf://team@3/flows/checkout.yaml';
  const content=JSON.stringify({steps:[
    {decide:{ai:'Ready?'},save:'flow.ready'},
    {ai:{instruction:'Choose a checkout lane',mode:'compiled'}},
    {ai:'Click the checkout button'}
  ]});
  const pins={[key]:{content,sha256:hashBytes(content)}};
  await saveSnapshot(join(file,'..'),pins);
  await writeFile(file,JSON.stringify({scenarios:{shop:{flowSnapshot:describePins(pins).snapshot,steps:[{use:key,mode:'runtime'}]}}}));
  await compileJourney(file,{signal,compileProvider:{compile:async()=>[{click:{css:'#lane'}}]}});
  const preview=await previewJourneyFreeze(file);
  const frozen=await freezeJourney(file,directory,preview.revision);
  const step=readProject(join(directory,frozen.entry)).plans[0].steps[2];
  assert.equal(step.ai.mode,'runtime');
  assert.equal(step.ai.action,'act');
});

test('freeze pins compile-on-run predicates inside scoped flow copies',async t=>{
  const {previewJourneyFreeze,freezeJourney}=await import('@maxoperf/miniperf');
  const {file,directory,signal}=await fixture(t,[]);
  const url='https://shop.example/status';
  await writeFile(join(file,'..','choose.yaml'),JSON.stringify({steps:[
    {request:{url}},{decide:{ai:'Ready?',mode:'compile-on-run'},save:'flow.ready'}
  ]}));
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:[{use:'./choose.yaml'},{use:'./choose.yaml'}]}}}));
  const predicate={version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]};
  await compileJourney(file,{signal,compileProvider:{compile:async()=>{throw Error('unexpected action')},compilePredicate:async()=>({kind:'compiled',predicate})}});
  const preview=await previewJourneyFreeze(file);
  const result=await freezeJourney(file,directory,preview.revision);
  await compileJourney(join(directory,result.entry),{signal,frozen:true});
});
