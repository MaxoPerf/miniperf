// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney,inspectFrozenPlan,runJourney} from '../dist/journey/api.js';
import {previewJourneyFreeze,freezeJourney} from '../dist/journey/freeze.js';
import {minimumVersion,validate} from '../dist/schemas/index.js';
import {reader} from './helpers-reader.mjs';

const instruction='Is the order confirmed?';
const directives=['Compare the JSON field $.status to the string confirmed.'];
const predicate={version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:'confirmed'},value:true}]};

async function shop(t){
  const dir=await mkdtemp(join(tmpdir(),'assertion-lock-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls=[];
  const data={status:'confirmed'};
  const server=createServer((req,res)=>{
    calls.push(req.url);
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(data));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const url='http://127.0.0.1:'+server.address().port+'/order';
  const file=join(dir,'shop.yaml'),lock=join(dir,'shop.lock.yaml');
  const request={request:{url,status:200}};
  const write=(steps,{mode='auto',iterations=1,driver}={})=>writeFile(file,stringify({
    ai:{mode},execution:[{executor:'http',scenario:'shop',iterations,driver}],scenarios:{shop:{steps}}
  }));
  const receipts=[];
  let index=0;
  const settings=()=>({signal:t.signal,directory:join(dir,'out'+index++),onRuntimeReceipt:row=>receipts.push(row)});
  return {dir,file,url,request,data,calls,write,settings,receipts,lock,read:async()=>parse(await readFile(lock,'utf8'))};
}

// Regression: HTTP questions previously entered the browser compiler and could not run without a browser.
test('a compiled request and HTTP assertion lock evaluate each response with no runtime grant',async t=>{
  const {file,url,data,calls,write,settings,receipts,read}=await shop(t);
  await write([{ai:{action:'request',instruction:'GET '+url+' and expect 200'}},{ai:{action:'assert',instruction,directives}}],{mode:'compiled'});
  await compileJourney(file,{...settings(),provider:reader});
  const lock=await read();
  assert.deepEqual(lock.scenarios.shop.steps[1].actions,[{httpAssert:predicate}]);
  assert.equal(minimumVersion('journey-lock',lock),'1.4.0');
  assert.deepEqual(validate('journey-lock','1.4.0',lock),[]);
  assert.ok(validate('journey-lock','1.3.0',lock).length);
  const nodes=[];
  const plan=await inspectFrozenPlan(file,t.signal,nodes);
  assert.deepEqual(nodes,[]);
  assert.equal(plan.executions[0].runtime,false);
  assert.equal(plan.executions[0].browser,false);
  assert.equal(plan.decisionBudget.maxDecisions,0);
  assert.deepEqual(calls,[]);
  const replay=()=>runJourney(file,{...settings(),frozen:true,strictReplay:true});
  await replay();
  data.status='pending';
  await assert.rejects(replay());
  delete data.status;
  await assert.rejects(replay());
  assert.deepEqual(calls,['/order','/order','/order']);
  assert.deepEqual(receipts.map(r=>r.outcome),['passed','assertion_failed','operational_failure']);
  assert.ok(receipts.every(r=>r.decisions===0&&r.chargeStatus==='unbilled'));
  assert.equal(new Set(receipts.map(r=>r.invocationId)).size,3);
});

test('shorthand and explicit HTTP assertions share fresh preparation and freeze without a compiler',async t=>{
  const {dir,file,request,write,settings,read,calls}=await shop(t);
  await write([request,instruction,{assert:instruction},{ai:{instruction,action:'assert'}}],{mode:'compile-on-run',iterations:2});
  const prompts=[];
  const compileProvider={async compilePredicate(request){
    prompts.push(request.question);
    assert.equal(request.domain,'http');
    return {kind:'compiled',predicate};
  }};
  for(const launch of [1,2]){
    await runJourney(file,{...settings(),compileProvider,allowGenerated:true});
    assert.deepEqual(prompts,Array(3*launch).fill(instruction));
    assert.equal(calls.length,2*launch);
  }
  const lock=await read();
  for(const entry of lock.scenarios.shop.steps)assert.deepEqual(entry.actions,[{httpAssert:predicate}]);
  await assert.rejects(runJourney(file,{...settings(),strictReplay:true,frozen:true}),/fresh compilation/);
  const target=join(dir,'copy');
  const preview=await previewJourneyFreeze(file);
  await freezeJourney(file,target,preview.revision);
  await runJourney(join(target,'shop.yaml'),{...settings(),strictReplay:true,frozen:true});
  assert.equal(calls.length,6);
  assert.equal(prompts.length,6);
});

test('Auto permits only explicit runtime fallback and rechecks authorization before traffic',async t=>{
  const {file,request,write,settings,lock,calls,receipts}=await shop(t);
  await write([request,{ai:{action:'assert',instruction:'Expect HTTP status 200',mode:'compiled'}},instruction]);
  // The provider compiles the status check and leaves the open question for run time.
  const compileProvider={compilePredicate:async request=>request.question===instruction?{kind:'needs-runtime'}:reader.compilePredicate(request)};
  await assert.rejects(compileJourney(file,{...settings(),compileProvider}),/explicitly authorized/);
  await compileJourney(file,{...settings(),compileProvider,authorizeRuntimeControl:()=>true});
  const before=await readFile(lock,'utf8');
  await assert.rejects(runJourney(file,{...settings(),strictReplay:true,frozen:true}),/authorization|strict replay/i);
  await assert.rejects(runJourney(file,{...settings(),frozen:true}),/authorization/);
  const nodes=[];
  const plan=await inspectFrozenPlan(file,t.signal,nodes);
  assert.equal(plan.decisionBudget.maxDecisions,1);
  assert.deepEqual(nodes.map(node=>node.instruction),[instruction]);
  assert.deepEqual(calls,[]);
  const prompts=[];
  await runJourney(file,{...settings(),frozen:true,runtimeProvider:{async decideApi(text,{observationId}){
    prompts.push(text);
    return {schemaVersion:2,kind:'assertion',observationId,outcome:'pass'};
  }}});
  assert.deepEqual(prompts,[instruction]);
  assert.deepEqual(receipts.map(r=>r.decisions),[0,1]);
  assert.equal(await readFile(lock,'utf8'),before);
});

test('a provider-generated HTTP assertion reaches the native host without a runtime grant',async t=>{
  const {file,request,data,write,settings,calls,receipts}=await shop(t);
  await write([request,instruction],{mode:'compiled',driver:'k6'});
  await compileJourney(file,{...settings(),compileProvider:{compilePredicate:async()=>({kind:'compiled',predicate})}});
  const nodes=[];
  const review=await inspectFrozenPlan(file,t.signal,nodes);
  assert.deepEqual(nodes,[]);
  assert.equal(review.decisionBudget.maxDecisions,0);
  assert.deepEqual(calls,[]);
  const replay=()=>runJourney(file,{...settings(),allowGenerated:true,frozen:true,strictReplay:true});
  await replay();
  data.status='pending';
  await assert.rejects(replay(),/Native HTTP journey failed/);
  assert.deepEqual(receipts.map(r=>[r.outcome,r.decisions,r.chargeStatus]),[['passed',0,'unbilled'],['assertion_failed',0,'unbilled']]);
  assert.deepEqual(calls,['/order','/order']);
});

test('runtime ignores a compatible inactive assertion and stale edits never reactivate it',async t=>{
  const {file,request,write,settings,read,calls}=await shop(t);
  const check=mode=>({id:'verified',ai:{instruction,action:'assert',mode}});
  const compileProvider={compilePredicate:async()=>({kind:'compiled',predicate})};
  await write([request,check('compiled')]);
  await compileJourney(file,{...settings(),compileProvider});
  const old=await read();
  await write([request,check('runtime')]);
  await compileJourney(file,settings());
  const switched=await read();
  assert.deepEqual(switched.scenarios.shop.inactive,old.scenarios.shop.steps);
  await assert.rejects(runJourney(file,{...settings(),frozen:true,strictReplay:true}),/Strict replay/);
  const nodes=[];
  await inspectFrozenPlan(file,t.signal,nodes);
  assert.deepEqual(nodes.map(node=>node.mode),['assert']);
  await write([request,check('compiled')]);
  await compileJourney(file,settings());
  assert.deepEqual(await read(),old);
  await write([request,{...check('compiled'),directives:['Apply stricter checks.']}]);
  await assert.rejects(runJourney(file,{...settings(),frozen:true}),/stale/);
  await assert.rejects(compileJourney(file,settings()),/needs an AI provider to compile/);
  assert.deepEqual(await read(),old);
  assert.deepEqual(calls,[]);
});

test('rejects forged, effectful and malformed assertion actions before compilation or traffic',async t=>{
  const {file,request,write,settings,read,calls,lock}=await shop(t);
  const ai={mode:'compiled',action:'assert',instruction,directives};
  await write([request,{ai}]);
  await compileJourney(file,{...settings(),compileProvider:reader});
  const original=await read();
  const {createHash}=await import('node:crypto');
  for(const changed of [true,{...predicate,domain:'browser'},{...predicate,cases:[{...predicate.cases[0],value:false}]},
      {...predicate,cases:[{test:{...predicate.cases[0].test,equals:'pending'},value:true}]}]){
    const edited=structuredClone(original);
    const step=edited.scenarios.shop.steps[0];
    step.actions[0].httpAssert=changed;
    // Only a lock of an earlier release says native; its entry is checked against the old reader.
    step.provider='native';
    step.outputHash='sha256:'+createHash('sha256').update(JSON.stringify([step.id,step.sourceHash,step.provider,step.actions])).digest('hex');
    await writeFile(lock,stringify(edited));
    await assert.rejects(runJourney(file,{...settings(),frozen:true}),/Invalid compilation lock|modified native predicate/);
  }
  await writeFile(lock,stringify(original));
  let attempts=0;
  const compileProvider={compilePredicate:async()=>{attempts++;return {kind:'compiled',predicate};}};
  for(const extra of [{predicate},{tools:['shop.read']},{allow:{origins:['https://example.org']}},{input:'data'}]){
    await write([request,{ai:{...ai,...extra}}]);
    await assert.rejects(compileJourney(file,{...settings(),compileProvider}));
  }
  await write([instruction]);
  await assert.rejects(compileJourney(file,{...settings(),compileProvider}),/preceding request/);
  assert.equal(attempts,0);
  assert.deepEqual(await read(),original);
  assert.deepEqual(calls,[]);
});

test('explicit live compilation captures only the generated request and checks the same response twice',async t=>{
  const {file,url,write,settings,calls,receipts}=await shop(t);
  await write([{ai:{action:'request',instruction:'GET '+url+' and expect 200'}},{ai:{instruction,directives}},{ai:{action:'assert',instruction:'Expect status 200'}}]);
  await compileJourney(file,{...settings(),live:true,allowGenerated:true,provider:reader});
  assert.deepEqual(calls,['/order']);
  assert.deepEqual(receipts.map(r=>[r.outcome,r.decisions]),[['passed',0],['passed',0]]);
});

test('native managed replay needs a broker exactly when an assertion remains live',async t=>{
  const {dir,file,request,write,settings,calls,receipts}=await shop(t);
  const manifestPath=join(dir,'manifest.json');
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'http',executionIndex:0,scenarioRef:'shop',
    scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}]}));
  const assignment={manifestPath,runId:'assigned',runnerId:'worker',nativeApiEngine:'k6'};
  const steps=[request,{ai:{action:'assert',instruction,directives}}];
  await write(steps,{mode:'compiled',driver:'k6'});
  await compileJourney(file,{...settings(),provider:reader});
  await runJourney(file,{...settings(),assignment,frozen:true});
  assert.deepEqual(receipts.map(r=>[r.userId,r.iteration,r.chargeStatus,r.decisions]),[[1,1,'unbilled',0]]);
  await write([...steps,{ai:{mode:'runtime',action:'assert',instruction}}],{mode:'compiled',driver:'k6'});
  await compileJourney(file,settings());
  await assert.rejects(runJourney(file,{...settings(),assignment,frozen:true}),/broker/);
  assert.deepEqual(calls,['/order']);
  const callsToProvider=[];
  await runJourney(file,{...settings(),allowGenerated:true,frozen:true,runtimeProvider:{
    async decideApi(text,{observationId}){
      callsToProvider.push(text);
      return {schemaVersion:2,kind:'assertion',observationId,outcome:'pass'};
    }
  }});
  assert.deepEqual(callsToProvider,[instruction]);
  assert.deepEqual(receipts.map(r=>r.decisions),[0,0,1]);
});

test('native assertions and control predicates share fresh evidence across expanded flow calls',async t=>{
  const {dir,file,url,write,settings,calls,receipts}=await shop(t);
  const check={ai:instruction,directives:[...directives]};
  const flow=join(dir,'check.yaml');
  await writeFile(flow,stringify({mode:'compiled',steps:[
    {ai:{action:'request',instruction:'GET '+url+' and expect 200'}},
    {assert:instruction,directives},
    {if:check,then:[{request:{url:url+'/receipt',status:200}}],else:[{request:{url:url+'/pending',status:200}}]}
  ]}));
  await write([{id:'first',use:'./check.yaml'}],{driver:'k6',mode:'runtime'});
  await compileJourney(file,{...settings(),provider:reader});
  const nodes=[];
  await inspectFrozenPlan(file,t.signal,nodes);
  assert.deepEqual(nodes,[]);
  assert.deepEqual(calls,[]);
  await runJourney(file,{...settings(),allowGenerated:true,frozen:true,strictReplay:true});
  assert.deepEqual(calls,['/order','/order/receipt']);
  assert.ok(receipts.some(r=>r.path==='steps[1]'&&r.mode==='assert'));
  assert.ok(receipts.some(r=>r.path==='steps[2]'&&r.mode==='decide'));
  assert.ok(receipts.every(r=>r.decisions===0&&r.chargeStatus==='unbilled'));
});

test('activation previews the exact changed assertion, restores its provider, and opens no free session',async t=>{
  const {dir,file,url,request,settings,write,calls,read,receipts}=await shop(t);
  const {activateJourneyCompilation,compareJourneyCompilation,packJourney,previewJourneyBundle}=await import('../dist/index.js');
  const archive=join(dir,'saved.json');
  await write([request,{id:'state',ai:{instruction,action:'assert',mode:'compiled'}}]);
  const compile=async(providerId,rule)=>compileJourney(file,{...settings(),providerId,step:'state',compileProvider:{
    compilePredicate:async()=>({kind:'compiled',predicate:rule})
  }});
  await compile('original',predicate);
  await packJourney(file,archive,previewJourneyBundle(file).revision);
  await compile('replacement',{...predicate,cases:[{value:true,test:{kind:'status',equals:201}}]});
  const preview=await compareJourneyCompilation(file,archive,{showSource:true});
  assert.deepEqual(preview.changes[0].after.actions,[{httpAssert:predicate}]);
  await activateJourneyCompilation(file,archive,{revision:preview.revision,backup:join(dir,'backup.json')});
  assert.equal((await read()).scenarios.shop.steps[0].provider,'original');
  assert.deepEqual(calls,[]);
  await runJourney(file,{...settings(),frozen:true,freeRuntime:{origin:new URL(url).origin}});
  assert.deepEqual(calls,['/order']);
  assert.deepEqual(receipts.map(r=>r.decisions),[0]);
});

test('a native assertion uses the last of multiple compiled requests',async t=>{
  const {file,url,write,settings,calls,receipts}=await shop(t);
  const allow={origins:[new URL(url).origin],methods:['GET']};
  await write([{id:'batch',ai:{action:['request','request'],instruction:'Fetch the order twice and expect 200',allow}},
    {ai:{instruction,directives}}],{mode:'compiled',driver:'k6'});
  await compileJourney(file,{...settings(),compileProvider:{compilePredicate:reader.compilePredicate,
    compile:async()=>[url+'/before',url].map(url=>({request:{method:'GET',url,status:200}}))}});
  await runJourney(file,{...settings(),allowGenerated:true,frozen:true,strictReplay:true});
  assert.deepEqual(calls,['/order/before','/order']);
  assert.deepEqual(receipts.map(r=>[r.outcome,r.decisions]),[['passed',0]]);
});

test('failed predicate compilation exposes no provider details and never falls back to runtime',async t=>{
  const {file,request,write,settings,calls,lock}=await shop(t);
  await write([request,instruction]);
  let decisions=0;
  const compileProvider={compilePredicate:async()=>{throw Error('private compiler response');}};
  await assert.rejects(runJourney(file,{...settings(),compileProvider,runtimeProvider:{decideApi:async()=>{decisions++;}}}),
    error=>/compile provider failed$/.test(error.message)&&!error.message.includes('private compiler response'));
  await assert.rejects(readFile(lock),{code:'ENOENT'});
  assert.equal(decisions,0);
  assert.deepEqual(calls,[]);
});
