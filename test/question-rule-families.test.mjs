// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney} from '@maxoperf/miniperf';
import * as grpc from '@grpc/grpc-js';
import protobuf from 'protobufjs';
import {websocketPeers} from './websocket-server.mjs';
import {lockPath} from '../dist/journey/compile.js';

const ask={id:'choice',if:{ai:'Is the order confirmed?',mode:'compiled'},then:[]};
async function lockOf(t,executor,steps){
  const dir=await mkdtemp(join(tmpdir(),'rule-families-')),file=join(dir,'shop.yaml');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(file,stringify({execution:[{scenario:'shop',...(executor&&{executor})}],scenarios:{shop:{steps}}}));
  await compileJourney(file,{signal:t.signal,allowGenerated:true,compileProvider:{replies:1,compile:async()=>{throw Error('unexpected');},compilePredicate:async r=>({kind:'compiled',predicate:r.domain==='http'?{version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]}:{version:1,domain:'browser',cases:[{test:{kind:'text',contains:'Order'},value:true}]}})}});
  return parse(await readFile(lockPath(file),'utf8')).scenarios.shop.controls;
}
const call={request:{url:'http://127.0.0.1:9/api/orders/7'}};
// Pinned before rule families existed: plans that were valid then keep the identity of their controls, so no lock is invalidated.
// feature: stepActions/if
test('the identity of a question in an existing HTTP or page plan does not change',async t=>{
  const hashes={
    http:(await lockOf(t,'http',[call,ask]))[0].sourceHash,
    page:(await lockOf(t,undefined,[{go:'http://127.0.0.1:9/orders/7'},ask]))[0].sourceHash,
    browser:(await lockOf(t,'browser',[call,{go:'http://127.0.0.1:9/orders/7'},ask]))[0].sourceHash,
  };
  assert.deepEqual(hashes,{
    http:'sha256:b2e0848f7efe9104ea5662e5b2ee3727b1243c21b1642db8e5f4a92068bc4d84',
    page:'sha256:df7ff3de728f3ff2b2545c3d6c306315e82b0220bc84711b318402a40751d6d1',
    browser:'sha256:ea7f4e307d78b36b391b1daceac2eea186c3b867e9a4690ffd82b0b212935002'});
});

// What a visit of a project with a WebSocket and a gRPC step sees. Servers answer the same on every visit.
const proto='syntax = "proto3";\npackage shop;\nmessage Id { string id = 1; }\nmessage Order { string id = 1; string state = 2; }\nservice Orders { rpc Get (Id) returns (Order); }\n';
async function servers(t){
  const web=createServer(),peers=websocketPeers(web,socket=>socket.on('message',()=>{socket.send(JSON.stringify({order:'7',state:'confirmed'}));setTimeout(()=>socket.close(1000),20);}));
  web.listen(0,'127.0.0.1');await once(web,'listening');
  const root=protobuf.parse(proto,{keepCase:true}).root;root.resolveAll();
  const Id=root.lookupType('shop.Id'),Order=root.lookupType('shop.Order'),rpc=new grpc.Server();
  rpc.addService({Get:{path:'/shop.Orders/Get',requestStream:false,responseStream:false,requestDeserialize:data=>Id.toObject(Id.decode(data)),
    responseSerialize:message=>Buffer.from(Order.encode(Order.fromObject(message)).finish()),requestSerialize:x=>x,responseDeserialize:x=>x}},
    {Get:(call,done)=>done(null,{id:call.request.id,state:'confirmed'})});
  const port=await new Promise((resolve,reject)=>rpc.bindAsync('127.0.0.1:0',grpc.ServerCredentials.createInsecure(),(error,value)=>error?reject(error):resolve(value)));
  t.after(()=>{for(const peer of peers)peer.terminate();web.closeAllConnections();web.close();rpc.forceShutdown();});
  return {ws:'ws://127.0.0.1:'+web.address().port,rpc:'grpc://127.0.0.1:'+port};
}
const rule=(protocol,test)=>({version:3,domain:'http',protocol,cases:[{test,value:true}]});
async function visit(t,executor,steps){
  const dir=await mkdtemp(join(tmpdir(),'rule-families-')),file=join(dir,'shop.yaml'),far=await servers(t);
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'orders.proto'),proto);
  await writeFile(file,stringify({execution:[{scenario:'shop',executor}],scenarios:{shop:{steps:steps(far)}}}));
  const asked=[];
  const compile=(reply,extra={})=>compileJourney(file,{signal:t.signal,allowGenerated:true,live:true,
    compileProvider:{replies:2,compile:async()=>{throw Error('unexpected step');},compilePredicate:async request=>{asked.push(request);return reply(request);}},...extra});
  return {file,asked,compile,controls:async()=>parse(await readFile(lockPath(file),'utf8')).scenarios.shop.controls};
}
const question={id:'choice',if:{ai:'Is the order confirmed?',mode:'auto'},then:[]};
const socket=far=>({websocket:{url:far.ws,send:'hello',receive:1}});
const rpcStep=far=>({grpc:{url:far.rpc,proto:'orders.proto',method:'shop.Orders/Get',message:{id:'7'}}});

// feature: stepActions/if
test('a question after a WebSocket step is compiled to a version 3 rule that holds on the marked message',async t=>{
  const f=await visit(t,'http',far=>[socket(far),question]);
  await f.compile(()=>({kind:'compiled',predicate:rule('websocket',{kind:'json',path:'$.state',equals:'confirmed'}),now:true}));
  const [{evidence,protocol,domain}]=f.asked;
  assert.deepEqual([domain,protocol],['http','websocket']);
  assert.deepEqual(evidence.entries.map(entry=>[entry.protocol,!!entry.marked]),[['websocket',true]]);
  const [control]=await f.controls();
  assert.equal(control.mode,'compiled');
  assert.deepEqual(control.predicate,rule('websocket',{kind:'json',path:'$.state',equals:'confirmed'}));
  // The lock answers: nothing is asked and nothing is visited when it is replayed without a visit.
  await f.compile(()=>{throw Error('unexpected question');},{frozen:true,live:undefined,allowGenerated:undefined});
  assert.equal(f.asked.length,1);
});

// feature: stepActions/if
test('a question after a gRPC step is compiled to a version 3 rule, and a rule that is wrong on the marked reply is not kept',async t=>{
  const f=await visit(t,'http',far=>[rpcStep(far),question]);
  await f.compile(()=>({kind:'compiled',predicate:rule('grpc',{kind:'grpcStatus',equals:0}),now:true}));
  assert.equal(f.asked[0].protocol,'grpc');
  assert.deepEqual((await f.controls())[0].predicate,rule('grpc',{kind:'grpcStatus',equals:0}));
  // A rule that says "pending" on a reply that says "confirmed" is refused: the question stays live and live is not allowed after this step.
  const wrong=await visit(t,'http',far=>[rpcStep(far),question]);
  await assert.rejects(wrong.compile(()=>({kind:'compiled',predicate:rule('grpc',{kind:'json',path:'$.state',equals:'pending'}),now:true})),/explicitly authorized runtime resolution/);
});

// feature: stepActions/if
test('a rule of version 1 is not kept for a question after a WebSocket step',async t=>{
  const f=await visit(t,'http',far=>[socket(far),question]);
  await assert.rejects(f.compile(()=>({kind:'compiled',predicate:{version:1,domain:'http',cases:[{test:{kind:'text',contains:'confirmed'},value:true}]},now:true})),/explicitly authorized runtime resolution/);
});

async function plugin(t,answer,executor='http'){
  const dir=await mkdtemp(join(tmpdir(),'rule-families-')),file=join(dir,'shop.yaml');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'shop.mjs'),'export async function order(){return '+answer+';}\n');
  await writeFile(file,stringify({tools:{shop:'./shop.mjs'},execution:[{scenario:'shop',executor}],scenarios:{shop:{steps:[{call:'shop.order'},question]}}}));
  const asked=[];
  const compile=(reply,extra={})=>compileJourney(file,{signal:t.signal,allowGenerated:true,live:true,trustTools:true,
    compileProvider:{replies:2,compile:async()=>{throw Error('unexpected step');},compilePredicate:async request=>{asked.push(request);return reply(request);}},...extra});
  return {compile,asked};
}

// feature: stepActions/if
test('a question after a plugin call that returns a JSON object reads that object with an HTTP rule',async t=>{
  const f=await plugin(t,"{state:'confirmed'}");
  await f.compile(()=>({kind:'compiled',predicate:{version:1,domain:'http',cases:[{test:{kind:'json',path:'$.state',equals:'confirmed'},value:true}]},now:true}));
  assert.equal(f.asked[0].protocol,undefined);
  assert.equal(f.asked[0].domain,'http');
  assert.deepEqual(f.asked[0].evidence.entries.map(entry=>[entry.protocol,!!entry.marked]),[['plugin',true]]);
});

// feature: stepActions/if
test('a fixed rule after a WebSocket or plugin step compiles with the page not shared, over the reply as captured',async t=>{
  const kept=rule('websocket',{kind:'json',path:'$.state',equals:'confirmed'});
  const f=await visit(t,'journey',far=>[socket(far),question]);
  await f.compile(()=>({kind:'compiled',predicate:kept,now:true}));
  await f.compile(()=>{throw Error('unexpected question');},{sharePage:false});
  assert.equal(f.asked.length,1);
  assert.deepEqual((await f.controls())[0].predicate,kept);
  const p=await plugin(t,"{state:'confirmed'}",'journey');
  const http={version:1,domain:'http',cases:[{test:{kind:'json',path:'$.state',equals:'confirmed'},value:true}]};
  await p.compile(()=>({kind:'compiled',predicate:http,now:true}));
  await p.compile(()=>{throw Error('unexpected question');},{sharePage:false});
  assert.equal(p.asked.length,1);
});

// feature: stepActions/if
test('a question after a plugin call that returns neither text nor an object is refused with the step named',async t=>{
  const f=await plugin(t,'42');
  await assert.rejects(f.compile(()=>{throw Error('unexpected question');}),/steps\[0\].*neither text nor a JSON object/);
  assert.equal(f.asked.length,0);
});

// feature: stepActions/if
test('a question after a request in a browser journey reads the reply with an HTTP rule, and the page rules stay for a page',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rule-families-')),file=join(dir,'shop.yaml');
  const server=createServer((request,response)=>response.writeHead(200,{'content-type':request.url.startsWith('/api')?'application/json':'text/html'}).end(request.url.startsWith('/api')?'{"state":"confirmed"}':'<h1>Order 7</h1>'));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+server.address().port;
  await writeFile(file,stringify({execution:[{scenario:'shop'}],scenarios:{shop:{steps:[{request:{url:origin+'/api/orders/7'}},question]}}}));
  const asked=[];
  await compileJourney(file,{signal:t.signal,allowGenerated:true,live:true,compileProvider:{replies:2,compile:async()=>{throw Error('unexpected step');},
    compilePredicate:async request=>{asked.push(request);return {kind:'compiled',predicate:{version:1,domain:'http',cases:[{test:{kind:'json',path:'$.state',equals:'confirmed'},value:true}]},now:true};}}});
  assert.equal(asked[0].domain,'http');
  assert.deepEqual(asked[0].evidence.entries.map(entry=>[entry.protocol,!!entry.marked]),[['http',true]]);
  const [control]=parse(await readFile(lockPath(file),'utf8')).scenarios.shop.controls;
  assert.equal(control.mode,'compiled');
  assert.equal(control.predicate.domain,'http');
});

// The compile evaluates an approved live answer once on the reply of the step, as a run does.
const approved={evaluateRuntime:true,runtimeProvider:{decideControl:async(_question,evidence)=>({schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true})}};

// feature: stepActions/if
test('an approved live answer after a WebSocket or gRPC step is recorded as live, and a rule that the tape does not prove is never written',async t=>{
  for(const [name,step,wrong] of [['WebSocket',socket,rule('websocket',{kind:'json',path:'$.state',equals:'pending'})],['gRPC',rpcStep,rule('grpc',{kind:'grpcStatus',equals:5})]]){
    const live=await visit(t,'http',far=>[step(far),question]);
    await live.compile(()=>({kind:'needs-runtime',type:'judgement'}),approved);
    const [entry]=await live.controls();
    assert.equal(entry.mode,'runtime',name);
    assert.equal(entry.predicate,undefined,name);
    // A rule that gives another answer than the reply on the tape falls back to the approved live answer, not to a written rule.
    const guess=await visit(t,'http',far=>[step(far),question]);
    await guess.compile(()=>({kind:'compiled',predicate:wrong,now:true}),approved);
    assert.equal((await guess.controls())[0].mode,'runtime',name);
    assert.equal((await guess.controls())[0].predicate,undefined,name);
  }
});
