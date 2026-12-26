// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bindPreparedControl} from '../dist/journey/control.js';
import {estimateBillable,estimateRuntime} from '../dist/journey/decision-budget.js';

test('compiled controls retain structural demand without billable inference',()=>{
  const row={if:{ai:'is the order confirmed?'},then:[],else:[]};
  const plan={steps:[row],controls:[{}],loopFiles:{},concurrency:1,browsers:['chromium'],executor:'http',pacing:{iterations:1}};
  assert.equal(estimateBillable(plan).peakDemand,1);
  bindPreparedControl(row,{mode:'compiled',predicate:{}});
  assert.equal(estimateBillable(plan).peakDemand,0);
  assert.equal(estimateRuntime(plan).peakDemand,1);
});

import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileJourney,inspectFrozenPlan,planJourney,runJourney} from '../dist/journey/api.js';
import {reader} from './helpers-reader.mjs';

async function shop(t,mode='auto',options={}){
  const dir=await mkdtemp(join(tmpdir(),'resolved-controls-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const visits=[];
  const server=createServer((req,res)=>{
    visits.push(req.url);
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({status:'confirmed'}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const request=path=>({request:{url:origin+path,status:200}});
  const file=join(dir,'shop.yaml'),manifestPath=join(dir,'manifest.json');
  const question={mode,ai:'Is the order confirmed?',...(options.compiler?{}:{directives:['Compare the JSON field $.status to the string confirmed.']})};
  const then=options.mixed?[request('/receipt'),{decide:{ai:'Send it?',mode:'runtime'},id:'send',save:'send'}]:[request('/receipt')];
  const steps=[request('/status'),{id:'order',if:question,then,else:[request('/pending')]}];
  const execution=Array.from({length:options.duplicate?2:1},()=>({executor:'http',scenario:'shop',iterations:options.iterations??1}));
  await writeFile(file,JSON.stringify({execution,scenarios:{shop:{steps}}}));
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'http',executionIndex:0,scenarioRef:'shop',
    scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}]}));
  return {file,visits,settings:{signal:t.signal,directory:join(dir,'out')},assignment:{runId:'run',runnerId:'worker',manifestPath}};
}

test('live compile and managed frozen replay of locally resolved auto require zero broker grants',async t=>{
  const {file,visits,settings,assignment}=await shop(t);
  // An auto question counts as billable until it is compiled.
  assert.equal(planJourney(file)[0].runtimeAI.perIteration,1);
  const receipts=[];
  await compileJourney(file,{...settings,compileProvider:reader,live:true,onRuntimeReceipt:r=>receipts.push(r)});
  assert.deepEqual(visits,['/status','/receipt']);
  const nodes=[];
  const review=await inspectFrozenPlan(file,t.signal,nodes);
  assert.deepEqual(nodes,[]);
  assert.equal(review.decisionBudget.maxDecisions,0);
  assert.equal(review.executions[0].runtime,false);
  await runJourney(file,{...settings,assignment,frozen:true,onRuntimeReceipt:r=>receipts.push(r)});
  assert.deepEqual(visits,['/status','/receipt','/status','/receipt']);
  assert.ok(receipts.length>=4&&receipts.every(r=>r.decisions===0&&r.chargeStatus==='unbilled'));
});

test('mixed review grants only the live nested decision and counts each reachable iteration',async t=>{
  const {file,settings,assignment,visits}=await shop(t,'compiled',{mixed:true,iterations:2});
  await compileJourney(file,{...settings,compileProvider:reader});
  const nodes=[];
  const review=await inspectFrozenPlan(file,t.signal,nodes);
  assert.deepEqual(nodes.map(node=>node.id),['send']);
  assert.deepEqual(review.executions[0].controls.map(node=>node.id),['send']);
  assert.equal(review.executions[0].runtime,true);
  assert.equal(review.decisionBudget.maxDecisions,2);
  await assert.rejects(runJourney(file,{...settings,assignment,frozen:true}),/broker/);
  assert.deepEqual(visits,[]);
});

test('provider control compilation is shared across executions and repeated once on the next launch',async t=>{
  const {file,settings,visits}=await shop(t,'compile-on-run',{duplicate:true,compiler:true});
  let calls=0;
  const compileProvider={compile(){throw Error('unexpected action');},async compilePredicate(){
    calls++;
    return {kind:'compiled',predicate:{version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]}};
  }};
  for(const n of [1,2]){
    await runJourney(file,{...settings,directory:settings.directory+n,compileProvider,allowGenerated:true});
    assert.equal(calls,n);
    assert.equal(visits.filter(path=>path==='/receipt').length,2*n);
  }
  await assert.rejects(runJourney(file,{...settings,strictReplay:true,frozen:true}),/compile-on-run.*fresh/);
  assert.equal(calls,2);
});

test('authorized auto runtime pin binds public guidance and refuses free and strict runs before requests',async t=>{
  const {file,settings,visits}=await shop(t,'auto',{compiler:true});
  const {readFile}=await import('node:fs/promises');
  const project=JSON.parse(await readFile(file,'utf8'));
  project.scenarios.shop.steps[1].if.directives=['Inspect the latest order.','Consider its state.'];
  await writeFile(file,JSON.stringify(project));
  const compileProvider={compilePredicate:async()=>({kind:'needs-runtime'})};
  await assert.rejects(compileJourney(file,{...settings,compileProvider,authorizeRuntimeControl:()=>false}),/explicitly authorized/);
  // Compiling writes a live question down. Only the run needs the approval.
  await compileJourney(file,{...settings,compileProvider});
  const nodes=[];
  await inspectFrozenPlan(file,t.signal,nodes);
  const instruction='Inspect the latest order.\nConsider its state.\nIs the order confirmed?';
  assert.equal(nodes[0].instruction,instruction);
  assert.equal(nodes[0].control.question,instruction);
  for(const field of ['mode','modeSource','guidance'])assert.ok(!(field in nodes[0].control));
  await assert.rejects(runJourney(file,{...settings,strictReplay:true,frozen:true}),/authorization|strict replay/i);
  await assert.rejects(runJourney(file,{...settings,freeRuntime:{},frozen:true}),/authorization|free runtime/i);
  assert.deepEqual(visits,[]);
  const seen=[];
  await runJourney(file,{...settings,frozen:true,runtimeProvider:{decideControl:async(text,evidence)=>{
    seen.push(text);
    return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false};
  }}});
  assert.deepEqual(seen,[instruction]);
  assert.deepEqual(visits,['/status','/pending']);
});

test('frozen HTTP classification, saved decisions, waits and loop bodies use each fresh response',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'resolved-loops-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls=[];
  const samples=new Map(Object.entries({
    '/saved':['confirmed'], '/choice':['pending','unknown'], '/wait':['pending','confirmed'],
    '/while':['confirmed','pending'], '/until':['pending','confirmed']
  }));
  const server=createServer((req,res)=>{
    calls.push(req.url);
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({status:samples.get(req.url)?.shift()??'none'}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const req=path=>({request:{url:origin+path,status:200}});
  const file=join(dir,'shop.yaml'),settings={signal:t.signal,strictReplay:true,frozen:true};
  const check={ai:'Is the order confirmed?',mode:'compiled',directives:['Compare the JSON field $.status to the string confirmed.']};
  const route={ai:'Which state?',mode:'compiled'};
  const bounds=path=>({maxAttempts:2,timeout:'5s',interval:'1ms',refresh:{url:origin+path}});
  const branch={switch:route,cases:{confirmed:[req('/receipt')],pending:[req('/pending')]}};
  const steps=[req('/choice'),branch,req('/saved'),{decide:check,save:'ready'},
    {if:'${ready}',then:[req('/saved-ok')]},{waitFor:{...check,...bounds('/wait')}},
    {while:check,...bounds('/while'),steps:[req('/while-body')]},
    {repeat:2,until:check,timeout:'5s',interval:'1ms',refresh:{url:origin+'/until'},steps:[req('/until-body')]}];
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  const compileProvider={compilePredicate:async request=>request.labels?{kind:'compiled',predicate:{
    version:1,domain:'http',cases:request.labels.map(value=>({test:{kind:'json',path:'$.status',equals:value},value}))
  }}:reader.compilePredicate(request)};
  await compileJourney(file,{signal:t.signal,compileProvider});
  const receipts=[];
  const replay=n=>runJourney(file,{...settings,directory:join(dir,'out'+n),onRuntimeReceipt:r=>receipts.push(r),
    runtimeProvider:{decideControl(){throw Error('unexpected inference');}}});
  await replay(1);
  assert.deepEqual(calls,['/choice','/pending','/saved','/saved-ok','/wait','/wait','/while','/while-body','/while','/until-body','/until','/until-body','/until']);
  calls.length=0;
  await assert.rejects(replay(2));
  assert.deepEqual(calls,['/choice']);
  assert.ok(receipts.some(r=>r.event==='terminal'&&r.outcome==='operational_failure'));
  assert.ok(receipts.every(r=>r.decisions===0&&r.chargeStatus==='unbilled'));
});

test('frozen browser decisions recheck each page and stop at ambiguous classification',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'resolved-pages-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let ambiguous=false;
  const visits=[];
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico'){res.writeHead(204).end();return;}
    visits.push(req.url);
    const name=req.url==='/initial'||req.url==='/ready'?'Ready':'Waiting';
    res.writeHead(200,{'content-type':'text/html'}).end('<button>'+name+'</button>'+
      (ambiguous&&req.url==='/initial'?'<button>Waiting</button>':''));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const go=path=>({go:'http://127.0.0.1:'+server.address().port+path});
  const check={ai:'Is the order ready?',mode:'compiled'};
  const bounded={maxAttempts:2,timeout:'10s',interval:'10ms'};
  const file=join(dir,'shop.yaml');
  const steps=[go('/initial'),{switch:{ai:'Which page?',mode:'compiled'},cases:{
    Ready:[go('/ready')],Waiting:[go('/wrong')]
  }},{decide:check,save:'ready'},{if:'${ready}',then:[go('/ready')]},
    {waitFor:{...check,...bounded}},{while:check,...bounded,steps:[go('/pending')]},
    {if:check,then:[go('/wrong')],else:[go('/waiting')]},
    {repeat:2,until:check,timeout:'10s',interval:'10ms',steps:[go('/ready')]}];
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'browser'}],scenarios:{shop:{steps}}}));
  const compileProvider={compilePredicate:async request=>({kind:'compiled',predicate:{
    version:1,domain:'browser',cases:(request.labels??[true]).map(value=>({
      test:{kind:'element',role:'button',name:value===true?'Ready':value},value}))
  }})};
  await compileJourney(file,{compileProvider,signal:t.signal});
  const receipts=[];
  const replay=n=>runJourney(file,{frozen:true,strictReplay:true,directory:join(dir,'out'+n),signal:t.signal,
    onRuntimeReceipt:r=>receipts.push(r),runtimeProvider:{decideControl(){throw Error('unexpected inference');}}});
  await replay(1);
  assert.deepEqual(visits,['/initial','/ready','/ready','/pending','/waiting','/ready']);
  ambiguous=true;
  visits.length=0;
  await assert.rejects(replay(2));
  assert.deepEqual(visits,['/initial']);
  assert.ok(receipts.some(r=>r.event==='terminal'&&r.outcome==='operational_failure'));
  assert.ok(receipts.every(r=>r.decisions===0&&r.chargeStatus==='unbilled'));
});

test('auto cannot publish a browser runtime fallback with an HTTP-only evaluator',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'resolved-permission-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'browser'}],scenarios:{shop:{steps:[
    {decide:{ai:'Is the checkout ready?',mode:'auto'},save:'ready'}
  ]}}}));
  const compileProvider={compilePredicate:async()=>({kind:'needs-runtime'})};
  const runtimeProvider={supportsVision:false,decideControl(){throw Error('unexpected inference');}};
  await assert.rejects(runJourney(file,{signal:t.signal,directory:join(dir,'out'),compileProvider,runtimeProvider}),/deciding it while the test runs is not allowed/);
  const {access}=await import('node:fs/promises');
  const {lockPath}=await import('../dist/journey/compile.js');
  await assert.rejects(access(lockPath(file)),{code:'ENOENT'});
});

test('explicit runtime evaluates the current response even with an inactive deterministic rule',async t=>{
  const {file,settings,visits}=await shop(t,'compiled');
  await compileJourney(file,{...settings,compileProvider:reader});
  const {readFile}=await import('node:fs/promises');
  const project=JSON.parse(await readFile(file,'utf8'));
  project.scenarios.shop.steps[1].if.mode='runtime';
  await writeFile(file,JSON.stringify(project));
  await compileJourney(file,settings);
  let observations=0;
  const runtimeProvider={decideControl:async(_instruction,evidence)=>{
    observations++;
    return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false};
  }};
  await assert.rejects(runJourney(file,{...settings,frozen:true,strictReplay:true,runtimeProvider}),/strict replay.*runtime/i);
  assert.deepEqual(visits,[]);
  await runJourney(file,{...settings,frozen:true,runtimeProvider});
  assert.equal(observations,1);
  assert.deepEqual(visits,['/status','/pending']);
});

test('inspection authenticates each declared operation argument in its runtime identity',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'resolved-identities-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml'),ids=[];
  const {runtimeNode}=await import('../dist/journey/runtime-step.js');
  for(const key of ['Enter','Tab']){
    const ai={instruction:'Press the declared key',mode:'runtime',action:[{press:{key}}]};
    await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'browser'}],scenarios:{shop:{steps:[{ai}]}}}));
    await compileJourney(file,{signal:t.signal});
    const nodes=[];
    const result=await inspectFrozenPlan(file,t.signal,nodes);
    const [node]=result.executions[0].runtimeSteps;
    const {createHash}=await import('node:crypto');
    const digest=createHash('sha256').update(JSON.stringify({key})).digest('hex');
    assert.equal(result.version,3);
    assert.deepEqual([node.operation,node.argumentsSha256],['press',digest]);
    assert.deepEqual([nodes[0].operation,nodes[0].argumentsSha256],['press',digest]);
    assert.equal(nodes[0].id,node.stepId);
    assert.equal(node.stepId,runtimeNode('shop','steps[0]','act','browser','press',{key}).stepId);
    ids.push(node.stepId);
  }
  assert.notEqual(ids[0],ids[1]);
});

test('a local evaluator cannot substitute for a managed typed-operation grant',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'resolved-assignment-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml'),manifestPath=join(dir,'manifest.json');
  const ai={instruction:'Press the declared key',mode:'runtime',action:[{press:{key:'Enter'}}]};
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'browser'}],scenarios:{shop:{steps:[{ai}]}}}));
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'browser',executionIndex:0,scenarioRef:'shop',
    scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}]}));
  await compileJourney(file,{signal:t.signal});
  await assert.rejects(runJourney(file,{frozen:true,signal:t.signal,directory:join(dir,'out'),
    assignment:{runId:'run',runnerId:'worker',manifestPath},
    runtimeProvider:{decide(){throw Error('unexpected inference');}}
  }),/negotiated operation broker/);
});
