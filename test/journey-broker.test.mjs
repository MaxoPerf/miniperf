// tier: e2e
import {libraryRequest} from '../examples/api/journey/server.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {readFile,mkdtemp,rm,writeFile,unlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createServer as httpServer} from 'node:http';
import {promisify} from 'node:util';
import {execFile,spawnSync} from 'node:child_process';
import {brokerStep,takeBroker} from '../dist/journey/broker.js';
import {chromium} from 'playwright-core';
import {evaluateRuntime,snapshot} from '../dist/journey/runtime.js';

const linux={skip:process.platform!=='linux'};
const node={stepId:'mp-'+'3'.repeat(64),mode:'act',path:'steps[0]'};
const origin='https://shop.example';
const grant={schemaVersion:2,runId:'run',runnerId:'worker',node:{id:node.stepId,mode:'act',op:'click',refs:[],origins:[origin]}};

async function fixture(t){
  const root=await mkdtemp('.broker-');
  const path=join(root,'socket');
  const broker={path,handshake:'a'.repeat(64)};
  const frames=[],records=[];
  const state={hello:grant,ack:{accepted:true}};
  const server=createServer(socket=>{
    socket.on('error',()=>socket.destroy());
    state.drop=()=>socket.destroy();
    createInterface({input:socket}).on('error',error=>{if(error.code!=='ECONNRESET')throw error}).on('line',line=>{
      const frame=JSON.parse(line);
      frames.push(frame);
      const reply=state.reply?state.reply(frame):frame.operation==='evaluate'?{decision:{kind:'wait',ms:1}}:
        frame.operation==='complete'?state.ack:state.hello;
      if(reply!==undefined)socket.write(JSON.stringify(reply)+'\n');
    });
  });
  server.listen(path);
  await once(server,'listening');
  t.after(async()=>{server.close();await rm(root,{recursive:true,force:true})});
  const page={url:()=>origin+'/private'};
  const run=(fn,binding)=>brokerStep(broker,'run','worker',node,page,new AbortController().signal,r=>records.push(r),fn,binding);
  return {state,run,frames,records,root,broker,fence:path+'.fence'};
}

test('the handshake is consumed before any browser or user binding sees it',linux,()=>{
  process.env.MAXOPERF_RUNTIME_AI_HANDSHAKE='f'.repeat(64);
  process.env.MAXOPERF_RUNTIME_AI_SOCKET='/work/socket';
  assert.equal(takeBroker().path,'/work/socket');
  assert.equal(takeBroker(),undefined);
  process.env.MAXOPERF_RUNTIME_AI_SOCKET='/work/socket';
  assert.throws(takeBroker,/NOT_AUTHORIZED/);
  assert.equal(takeBroker(),undefined);
});

test('mismatched and oversized grants never receive an observation',linux,async t=>{
  const {state,run,frames}=await fixture(t);
  for(const change of [{runnerId:'other'},{runId:'other'},{schemaVersion:1},...[
    {mode:'type'},{id:'different'},{op:'assert'},{refs:['unexpected']},{origins:['https://other.example']}
  ].map(patch=>({node:{...grant.node,...patch}}))]){
    state.hello={...grant,...change};
    await assert.rejects(run(assert.fail),/NOT_AUTHORIZED/);
  }
  state.hello={...grant,padding:'x'.repeat(300000)};
  await assert.rejects(run(assert.fail),/PROVIDER_UNAVAILABLE/);
  assert.ok(frames.every(f=>f.handshake&&!f.operation));
});

test('missing, cancelled and timed-out handshakes never invoke the managed action',linux,async t=>{
  const {broker,state,frames}=await fixture(t);
  const page={url:()=>origin+'/cart'};
  const start=(signal,path=broker.path)=>brokerStep({...broker,path},'run','worker',node,page,
    signal,assert.fail,assert.fail);
  await assert.rejects(start(new AbortController().signal,broker.path+'.missing'),/RUNTIME_AI_PROVIDER_UNAVAILABLE/);
  const controller=new AbortController();
  state.reply=()=>{controller.abort();};
  await assert.rejects(start(controller.signal),/RUNTIME_AI_CANCELLED/);
  state.reply=()=>undefined;
  await assert.rejects(start(AbortSignal.timeout(1000)),/RUNTIME_AI_TIMEOUT/);
  assert.deepEqual(frames.map(f=>f.stepId),[node.stepId,node.stepId]);
  assert.ok(frames.every(frame=>!frame.operation));
});

test('bounded observations share one invocation and a lost acknowledgment never replays it',linux,async t=>{
  const {state,run,frames,records,fence}=await fixture(t);
  await writeFile(fence,'');
  state.ack={accepted:false};
  await assert.rejects(run(async(provider,options)=>{
    for(let i=0;i<2;i++)await provider.decide('private-prompt',{mode:'act',observationId:'obs-'+i});
    const release=options.acquire();
    const exclusive=()=>spawnSync('/usr/bin/flock',['--exclusive','--nonblock',fence,'true']).status;
    try{assert.equal(exclusive(),1)}finally{release()}
    assert.equal(exclusive(),0);
    await unlink(fence);
    assert.throws(options.acquire,/CANCELLED/);
    options.onReceipt({invocationId:options.invocationId,outcome:'passed',reasonCode:'clicked',decisions:2,aiMs:1,actionMs:1,toolMs:1,driverMs:1,appMs:1});
  }),/RECEIPT_UNCONFIRMED/);
  assert.equal(records[0].outcome,'operational_failure');
  assert.equal(frames.length,4);
  const [,a,b,end]=frames;
  assert.equal(a.body.invocationId,end.body.invocationId);
  // MaxoPerf accepts exactly these completion fields. The local timing split stays local.
  assert.deepEqual(Object.keys(end.body).filter(key=>key.endsWith('Ms')),['aiMs','actionMs']);
  assert.equal(b.body.invocationId,end.body.invocationId);
  assert.notEqual(a.body.attemptId,b.body.attemptId);
  assert.deepEqual([a.body.decisionIndex,b.body.decisionIndex],[0,1]);
  assert.doesNotMatch(JSON.stringify([a,b,end]),/private|handshake/);
});

for(const local of ['EVIDENCE_UNAVAILABLE','HOOK_FAILED','NOT_AUTHORIZED']) test('a '+local+' failure after a stored reply is completed as TARGET_CHANGED',linux,async t=>{
  const {state,run,frames,records}=await fixture(t);
  state.reply=frame=>frame.operation==='evaluate'?{decision:{kind:'wait',ms:1}}:frame.operation==='complete'?state.ack:state.hello;
  await run(async(provider,options)=>{
    await provider.decide('p',{mode:'act',observationId:'obs'});
    options.onReceipt({invocationId:options.invocationId,outcome:'operational_failure',reasonCode:'RUNTIME_AI_'+local,decisions:1,aiMs:1,actionMs:0,driverMs:1,appMs:0});
  });
  assert.equal(frames.at(-1).operation,'complete');
  assert.equal(frames.at(-1).body.reasonCode,'RUNTIME_AI_TARGET_CHANGED');
  assert.equal(records[0].reasonCode,'RUNTIME_AI_'+local);
});

test('broker checks the resolved origin of a managed public URL before receiving evidence', {
  skip: process.platform !== 'linux' || !process.env.MINIPERF_TEST_CHROME,
  timeout: 105000,
}, async t => {
  const {root,broker,state,frames}=await fixture(t);
  const calls=[];
  const server=httpServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    calls.push([req.url,req.headers['x-reader']]);
    libraryRequest(req,res);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const target='http://127.0.0.1:'+server.address().port;
  const manifest=resolve(root,'manifest.json');
  await writeFile(manifest,JSON.stringify({version:1,scenarios:[{
    executor:'journey',scenarioRef:'reserve',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001',
  }]}));
  // Keep the managed default browser and budget for cold startup
  // before checking both denied and approved evidence delivery.
  const source=await readFile('examples/api/journey/managed-reservation.yaml','utf8');
  const browser={timeout:'30s'};
  await writeFile(join(root,'shop.yaml'),source+'\nbrowser: '+JSON.stringify(browser)+'\n');
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile','shop.yaml'],{cwd:root});
  let approved=origin;
  state.reply=frame=>{
    if(frame.operation==='evaluate')return {decision:{
      schemaVersion:2,observationId:frame.body.observation.observationId,kind:'assertion',outcome:'pass',
    }};
    if(frame.operation==='complete')return {accepted:true};
    return {...grant,node:{id:frame.stepId,mode:'assert',op:'assert',refs:[],origins:[approved]}};
  };
  const run=out=>promisify(execFile)(process.execPath,[
    resolve('dist/cli.js'),'run','shop.yaml','--frozen','--json','--output',out,
  ],{cwd:root,timeout:45000,signal:t.signal,env:{
    ...process.env, MAXOPERF_RUN_ID:'run', MAXOPERF_RUNNER_ID:'worker', MAXOPERF_SCENARIO_MANIFEST:manifest,
    MAXOPERF_RUNTIME_AI_SOCKET:resolve(broker.path), MAXOPERF_RUNTIME_AI_HANDSHAKE:broker.handshake,
    MAXOPERF_PUBLIC_ENV:JSON.stringify({READER:'private-sentinel',SITE:target}),
  }});
  await assert.rejects(run('denied'),/RUNTIME_AI_NOT_AUTHORIZED/);
  assert.deepEqual(frames.map(f=>f.operation),[undefined]);
  approved=target;
  const {stdout}=await run('approved');
  assert.equal(JSON.parse(stdout).completed,1);
  assert.deepEqual(frames.map(f=>f.operation),[undefined,undefined,'evaluate','complete']);
  const visit=[['/api/books','private-sentinel'],['/record',undefined]];
  assert.deepEqual(calls,[...visit,...visit]);
  assert.equal(frames[2].origin,target);
  assert.deepEqual(frames[2].body.values,{});
  assert.equal(frames[3].body.outcome,'passed');
  assert.doesNotMatch(JSON.stringify(frames)+stdout,/private-sentinel/);
  // The broker counts the decisions of the whole run and says itself when they are spent: this process asks for every one of them.
  frames.length=0;
  await writeFile(join(root,'shop.yaml'),source+'\nbrowser: '+JSON.stringify(browser)+'\nexecution: [{executor: journey, scenario: reserve, iterations: 32}]\n');
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile','shop.yaml'],{cwd:root});
  assert.equal(JSON.parse((await run('many')).stdout).completed,32);
  assert.equal(frames.filter(f=>f.operation==='evaluate').length,32);
});

test('managed value operations require worker markers and exact approved origins',linux,async t=>{
  const {state,broker,frames}=await fixture(t);
  const page={url:()=>origin+'/checkout'};
  for(const mode of ['type','read']){
    const field=mode==='type'?'input':'variable';
    const allowed={...grant.node,mode,op:mode,[field]:'worker'};
    const run=fn=>brokerStep(broker,'run','worker',{...node,mode},page,t.signal,assert.fail,fn);
    state.hello={...grant,node:allowed};
    assert.equal(await run(async()=>true),true);
    for(const patch of [{[field]:'otherValue'},{[field]:undefined},{origins:['*']},{origins:[origin,'*']},
      {[mode==='type'?'variable':'input']:'worker'}]){
      state.hello={...grant,node:{...allowed,...patch}};
      await assert.rejects(run(assert.fail),/NOT_AUTHORIZED/);
    }
  }
  assert.ok(frames.every(frame=>!frame.operation));
});

const chrome=process.env.MINIPERF_TEST_CHROME;
const nativeLinux={skip:process.platform!=='linux'||!chrome,timeout:60000};
async function shop(t){
  const browser=await chromium.launch({executablePath:chrome});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route(origin+'/**',route=>route.fulfill({contentType:'text/html',body:'<button onclick="window.count=1">Buy</button>'}));
  await page.goto(origin+'/');
  return page;
}
test('only what the picture shows counts towards the limit of hidden places',nativeLinux,async t=>{
  const page=await shop(t);
  const fill=(rows,top)=>page.evaluate(([count,offset])=>{document.body.innerHTML='<div style="height:'+offset+'px"></div>'+'<input>'.repeat(count);},[rows,top]);
  const look=()=>page.evaluate(snapshot,{maskSelector:'input',secrets:[]});
  await fill(200,5000);
  assert.ok(await look(),'fields below the window are not in the picture');
  await fill(200,0);
  await assert.rejects(look(),/Too many masks/);
});

// The real runtime classifies the interrupted decision, as it does in a managed run.
const managed=(broker,page,mode,signal,records,clock)=>brokerStep(broker,'run','worker',{...node,mode},page,signal,
  r=>records.push(r),(provider,options)=>evaluateRuntime({action:mode,instruction:'Buy'},page,
    (...args)=>provider.decide(...args),signal,{...options,clock}));

test('a cancel or deadline during a managed decision keeps its reason',nativeLinux,async t=>{
  const {broker,state,frames,records}=await fixture(t);
  const page=await shop(t);
  for(const reason of ['CANCELLED','TIMEOUT']){
    records.length=frames.length=0;
    const stop=new AbortController(),deadline=new AbortController();
    const clock=reason==='TIMEOUT'?{start:()=>deadline.signal,remaining:()=>5000,stop(){},offMs:0,failure:false}:undefined;
    state.reply=frame=>{
      if(frame.operation!=='evaluate')return grant;
      if(clock)deadline.abort(new DOMException('deadline','TimeoutError'));
      else stop.abort();
    };
    await assert.rejects(managed(broker,page,'act',stop.signal,records,clock),{message:'RUNTIME_AI_'+reason});
    assert.deepEqual(records.map(r=>[r.outcome,r.reasonCode,r.decisions]),
      [['operational_failure','RUNTIME_AI_'+reason,1]]);
    assert.deepEqual(frames.map(f=>f.operation),[undefined,'evaluate']);
    assert.equal(await page.evaluate(()=>window.count),undefined);
  }
});

test('the uncertain code means an uncertain assertion only for an assertion',nativeLinux,async t=>{
  const {broker,state,frames,records}=await fixture(t);
  const page=await shop(t);
  for(const [mode,local] of [['assert','RUNTIME_AI_ASSERTION_UNCERTAIN'],['act','RUNTIME_AI_TARGET_UNCERTAIN']]){
    records.length=frames.length=0;
    state.reply=frame=>frame.operation==='evaluate'?{code:'RUNTIME_AI_TARGET_UNCERTAIN'}:frame.operation==='complete'?state.ack:
      {...grant,node:{...grant.node,mode,op:mode==='act'?'click':mode}};
    await assert.rejects(managed(broker,page,mode,new AbortController().signal,records),{message:local});
    // The refusal stored no decision, so only the early-failure reason is accepted for the completion.
    assert.equal(frames.at(-1).body.reasonCode,'capture_failed');
  }
});

test('a broker lost during the mutation gives one click, one failed receipt and no success',nativeLinux,async t=>{
  const {broker,state,frames,records,fence}=await fixture(t);
  await writeFile(fence,'');
  const page=await shop(t);
  let clicks=0;
  await page.exposeFunction('clicked',()=>{clicks++;state.drop();});
  await page.evaluate(()=>document.querySelector('button').addEventListener('click',()=>window.clicked()));
  state.reply=frame=>{
    if(frame.operation!=='evaluate')return grant;
    const {observationId,elements}=frame.body.observation;
    return {decision:{schemaVersion:2,observationId,kind:'action',op:'click',targetRef:elements[0].ref}};
  };
  await assert.rejects(managed(broker,page,'act',new AbortController().signal,records),
    {message:'RUNTIME_AI_RECEIPT_UNCONFIRMED'});
  assert.equal(clicks,1);
  assert.deepEqual(records.map(r=>[r.outcome,r.reasonCode,r.decisions]),
    [['operational_failure','RUNTIME_AI_RECEIPT_UNCONFIRMED',1]]);
  assert.deepEqual(frames.map(f=>f.operation),[undefined,'evaluate']);
});

const denied={code:'RUNTIME_AI_NOT_AUTHORIZED'};
const failed=(receipt,options)=>options.onReceipt({invocationId:options.invocationId,outcome:'operational_failure',reasonCode:receipt,decisions:1,aiMs:7,actionMs:5,driverMs:1,appMs:0});

test('a worker denial of the first evaluate completes as capture_failed with no timings',linux,async t=>{
  const {state,run,frames}=await fixture(t);
  state.reply=frame=>frame.operation==='evaluate'?denied:frame.operation==='complete'?state.ack:state.hello;
  await run(async(provider,options)=>{
    await assert.rejects(provider.decide('p',{mode:'act',observationId:'o'}),/NOT_AUTHORIZED/);
    failed('RUNTIME_AI_NOT_AUTHORIZED',options);
  });
  const end=frames.at(-1).body;
  assert.deepEqual([frames.at(-1).operation,end.reasonCode,end.aiMs,end.actionMs],['complete','capture_failed',0,0]);
});

test('an evaluate whose reply cannot be read is RECEIPT_UNCONFIRMED, never capture_failed',linux,async t=>{
  const {state,run,frames,records}=await fixture(t);
  // The worker may have stored the decision: the broker cannot claim that none exists.
  state.reply=frame=>frame.operation==='evaluate'?{decision:{kind:'wait',ms:1},extra:1}:frame.operation==='complete'?state.ack:state.hello;
  await assert.rejects(run(async(provider,options)=>{
    await assert.rejects(provider.decide('p',{mode:'act',observationId:'o'}),/PROVIDER_UNAVAILABLE/);
    failed('RUNTIME_AI_PROVIDER_UNAVAILABLE',options);
  }),{message:'RUNTIME_AI_RECEIPT_UNCONFIRMED'});
  assert.equal(frames.some(f=>f.operation==='complete'),false);
  assert.deepEqual(records.map(r=>[r.outcome,r.reasonCode]),[['operational_failure','RUNTIME_AI_RECEIPT_UNCONFIRMED']]);
});

test('a denial after a stored decision keeps the receipt reason and timings, and reuses no index',linux,async t=>{
  const {state,run,frames}=await fixture(t);
  let n=0;
  state.reply=frame=>frame.operation==='evaluate'?(n++===1?denied:{decision:{kind:'wait',ms:1}}):frame.operation==='complete'?state.ack:state.hello;
  await run(async(provider,options)=>{
    await provider.decide('p',{mode:'act',observationId:'a'});
    await assert.rejects(provider.decide('p',{mode:'act',observationId:'b'}),/NOT_AUTHORIZED/);
    failed('RUNTIME_AI_PROVIDER_UNAVAILABLE',options);
  });
  const evaluates=frames.filter(f=>f.operation==='evaluate').map(f=>f.body.decisionIndex);
  assert.deepEqual(evaluates,[0,1]);
  const end=frames.at(-1).body;
  assert.deepEqual([end.reasonCode,end.aiMs,end.actionMs],['RUNTIME_AI_PROVIDER_UNAVAILABLE',7,5]);
});

test('an abort after a first-evaluate denial completes as cancelled_before_decision',linux,async t=>{
  const {state,frames,broker}=await fixture(t);
  state.reply=frame=>frame.operation==='evaluate'?denied:frame.operation==='complete'?state.ack:state.hello;
  const stop=new AbortController();
  await brokerStep(broker,'run','worker',node,{url:()=>origin+'/private'},stop.signal,()=>{},async(provider,options)=>{
    await assert.rejects(provider.decide('p',{mode:'act',observationId:'o'}),/NOT_AUTHORIZED/);
    stop.abort();
    failed('RUNTIME_AI_CANCELLED',options);
  });
  const end=frames.at(-1).body;
  assert.deepEqual([end.reasonCode,end.aiMs,end.actionMs],['cancelled_before_decision',0,0]);
});


test('typed browser operations require a matching negotiated operation and argument digest',linux,async t=>{
  const {state,run,frames}=await fixture(t);
  const binding={operation:'press',argumentsSha256:'f'.repeat(64)};
  const approved={...grant,schemaVersion:4,capability:'runtimeOperationV1',
    node:{...grant.node,op:'press',argumentsSha256:binding.argumentsSha256}};
  let calls=0;
  const execute=()=>{calls++;return Promise.resolve();};
  for(const incompatible of [grant,{...approved,capability:undefined},
      {...approved,node:{...approved.node,op:'click'}},{...approved,node:{...approved.node,argumentsSha256:'e'.repeat(64)}}]){
    state.hello=incompatible;
    await assert.rejects(run(execute,binding),/NOT_AUTHORIZED/);
  }
  assert.equal(calls,0);
  state.hello=approved;
  await run(execute,binding);
  assert.equal(calls,1);
  assert.ok(frames.every(frame=>frame.schemaVersion===4&&frame.capability==='runtimeOperationV1'&&
    frame.operation==='press'&&frame.argumentsSha256===binding.argumentsSha256));
});
