// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,appendFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MockAgent,getGlobalDispatcher,setGlobalDispatcher} from 'undici';
import {compileJourney} from '@maxoperf/miniperf';

const origin='https://shop.example';
const wait=(params={})=>({waitFor:{ai:'Ready?',maxAttempts:2,timeout:'5s',interval:'1ms',refresh:{url:origin+'/'},...params}});
const decide={decide:{ai:'Ready?'},save:'ready'};

async function fixture(t,steps,decideValue=()=>true){
  const dir=await mkdtemp(join(tmpdir(),'live-control-'));
  const file=join(dir,'shop.yaml');
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  const previous=getGlobalDispatcher(),agent=new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  t.after(async()=>{setGlobalDispatcher(previous);await agent.close();await rm(dir,{recursive:true,force:true});});
  const requests=[],observations=[],receipts=[];
  const pool=agent.get(origin);
  pool.intercept({path:'/',method:'GET'}).reply(()=>{requests.push('GET');return {statusCode:200,data:'{"ready":true}',responseOptions:{headers:{'content-type':'application/json'}}};}).persist();
  const runtimeProvider={async decideControl(question,evidence){
    observations.push(evidence.observationId);
    return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:await decideValue(question,file)};
  }};
  return {file,pool,requests,observations,receipts,compile:(extra={})=>compileJourney(file,{signal:t.signal,live:true,evaluateRuntime:true,
    runtimeProvider,onRuntimeReceipt:row=>receipts.push(row),...extra})};
}

test('skipping the partial target stops before the next refresh',async t=>{
  const f=await fixture(t,[{if:false,then:[{id:'cut',assert:true}]},wait()]);
  await assert.rejects(f.compile({until:'cut'}),/did not reach/);
  assert.deepEqual(f.requests,[]);
  assert.deepEqual(f.observations,[]);
});

test('preflight rejects hooks on dormant controls before reaching earlier requests',async t=>{
  const f=await fixture(t,[wait(),{if:false,then:[{...wait(),hooks:{before:[]}}]}]);
  await assert.rejects(f.compile(),/does not support hooks/);
  assert.deepEqual(f.requests,[]);
  assert.deepEqual(f.observations,[]);
});

test('each reached control reports its observation attempts and terminal outcome',async t=>{
  const values=[false,true,false];
  const f=await fixture(t,[{repeat:1,steps:[wait(),{request:{url:origin+'/'}},{if:{ai:'Ready?'},then:[{assert:false}],else:[]}]}],()=>values.shift());
  await f.compile();
  assert.deepEqual(f.receipts.map(row=>[row.event,row.attempt]),[['decision',1],['decision',2],['terminal',2],['decision',1],['terminal',1]]);
  const [a,b,c,d,e]=f.receipts;
  for(const row of f.receipts){
    assert.equal(row.runId,a.runId);
    assert.ok(row.runId);
    assert.equal(row.userId,1);
    assert.equal(row.iteration,1);
    assert.equal(row.browser,'http');
    assert.deepEqual(row.loop,[1]);
    assert.equal(row.chargeStatus,'unknown');
  }
  assert.ok(a.visitId);
  assert.equal(a.visitId,b.visitId);
  assert.equal(b.visitId,c.visitId);
  assert.equal(c.observationId,b.observationId);
  assert.notEqual(c.visitId,d.visitId);
  assert.equal(d.visitId,e.visitId);
  assert.deepEqual(e.skippedSlots,['then']);
});

test('a failed control records one failed terminal and both skipped arms',async t=>{
  const f=await fixture(t,[{request:{url:origin+'/'}},{if:{ai:'Ready?'},then:[],else:[]}],()=>42);
  await assert.rejects(f.compile(),/DECISION_INVALID/);
  assert.deepEqual(f.receipts.map(row=>row.event),['decision','terminal']);
  assert.equal(f.receipts[1].outcome,'operational_failure');
  assert.deepEqual(f.receipts[1].skippedSlots,['then','else']);
});

test('a missing evidence capture remains unavailable for later observations',async t=>{
  const f=await fixture(t,[{request:{url:origin+'/first?field=%',headers:{'X-Private':'sample-value'}}},
    {request:{url:origin+'/second'}},decide]);
  f.pool.intercept({path:'/first?field=%'}).reply(200,'{}');
  f.pool.intercept({path:'/second'}).reply(200,'{"item":"sample-value"}', {headers:{'content-type':'application/json'}});
  await assert.rejects(f.compile(),/EVIDENCE_UNAVAILABLE|evidence unavailable/);
  assert.deepEqual(f.observations,[]);
});

test('the first changed source revision ends polling before another refresh',async t=>{
  const f=await fixture(t,[wait({interval:'100ms'})],(_q,file)=>{
    const edit=appendFile(file,'\n');
    return edit.then(()=>false);
  });
  await assert.rejects(f.compile(),/Project changed/);
  assert.deepEqual(f.requests,['GET']);
  assert.deepEqual(f.receipts.map(row=>[row.event,row.reasonCode,row.value]),[
    ['decision','RUNTIME_AI_SOURCE_CHANGED',undefined],['terminal','RUNTIME_AI_SOURCE_CHANGED',undefined]]);
});

test('a changed source during the polling interval prevents the next GET',async t=>{
  let changed;
  const f=await fixture(t,[wait({interval:'300ms'})],(_q,file)=>{
    changed=new Promise((resolve,reject)=>setTimeout(()=>appendFile(file,'\n').then(resolve,reject),30));
    return false;
  });
  await assert.rejects(f.compile(),/Project changed/);
  await changed;
  assert.deepEqual(f.requests,['GET']);
});

test('a bounded body with an empty nested repeat honours the active deadline',async t=>{
  const f=await fixture(t,[{repeat:1,until:{ai:'Ready?'},timeout:'10ms',refresh:{url:origin+'/'},
    steps:[{repeat:2000000,steps:[]}]}]);
  const start=performance.now();
  await assert.rejects(f.compile(),/timeout|aborted/i);
  assert.ok(performance.now()-start<1500,'nested iterations continued after the deadline');
  assert.deepEqual(f.requests,[]);
});

test('a delayed mutation reports uncertain delivery ahead of the enclosing timeout',async t=>{
  const f=await fixture(t,[{repeat:1,until:{ai:'Ready?'},timeout:'75ms',refresh:{url:origin+'/'},
    steps:[{request:{method:'POST',url:origin+'/commit'}}]}]);
  const post=f.pool.intercept({path:'/commit',method:'POST'}).reply(200,'ok');
  post.delay(250);
  await assert.rejects(f.compile(),error=>error.name==='UncertainError'&&/check effects before retrying/i.test(error.message));
  assert.equal(f.receipts.at(-1)?.reasonCode,'RUNTIME_AI_ACTION_UNCERTAIN');
  assert.deepEqual(f.observations,[]);
});

test('bounded bodies expose their current loop and restore the enclosing loop',async t=>{
  const values=[true,false,true,false];
  const f=await fixture(t,[{repeat:2,steps:[
    {while:{ai:'Continue?'},timeout:'3s',maxAttempts:2,interval:'1ms',refresh:{url:origin+'/'},
      steps:[{assert:'${loop.number} == 1'},{assert:'${loop.parent.number} >= 1'}]},
    {assert:'${loop.count} == 2'}
  ]}],()=>values.shift());
  await f.compile();
  assert.deepEqual(f.receipts.filter(r=>r.event==='terminal').map(r=>[r.loop,r.bodyCount,r.skippedSlots]),[[[1],1,[]],[[2],1,[]]]);
});

test('browser control decisions and terminal receipts have the same visit identity',async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<h1>Ready</h1>');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dir=await mkdtemp(join(tmpdir(),'live-browser-control-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml'),receipts=[];
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop'}],scenarios:{shop:{steps:[
    {go:'http://127.0.0.1:'+server.address().port+'/'},decide
  ]}}}));
  const runtimeProvider={decideControl:async (_question,evidence)=>({schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false})};
  await compileJourney(file,{signal:t.signal,live:true,evaluateRuntime:true,runtimeProvider,onRuntimeReceipt:r=>receipts.push(r)});
  assert.deepEqual(receipts.map(r=>r.event),['decision','terminal']);
  assert.ok(receipts[0].visitId);
  assert.equal(receipts[0].visitId,receipts[1].visitId);
  assert.equal(receipts[0].observationId,receipts[1].observationId);
  assert.equal(receipts[0].value,false);
  assert.equal(receipts[1].outcome,'passed');
});

test('live compilation evaluates a compiled control locally without runtime approval',async t=>{
  const f=await fixture(t,[{request:{url:origin+'/'}},{if:{ai:'Ready?',mode:'compiled',directives:['Interpret readiness as the boolean ready field']},then:[],else:[]}]);
  const predicate={version:1,domain:'http',cases:[{test:{kind:'json',path:'$.ready',equals:true},value:true}]};
  await compileJourney(f.file,{signal:t.signal,live:true,compileProvider:{compile:async()=>{throw Error('unexpected action compilation')},compilePredicate:async()=>({kind:'compiled',predicate})}});
  assert.deepEqual(f.requests,['GET']);
  assert.deepEqual(f.observations,[]);
});
