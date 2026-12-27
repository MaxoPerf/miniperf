// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as grpc from '@grpc/grpc-js';
import protobuf from 'protobufjs';
import {websocketPeers} from './websocket-server.mjs';
import {parseProject} from '../dist/journey/project.js';
import {executeProject} from '../dist/journey/engine.js';
import {bindPreparedControl,controlTree} from '../dist/journey/control.js';
import {evaluatePredicate} from '../dist/journey/predicate.js';
import {entrySample} from '../dist/journey/question-evidence.js';
import {tapeEntry} from '../dist/journey/question-evidence-mask.js';
import {browserControlProgram} from '../dist/journey/browser-control-host.js';

const proto=`syntax = "proto3";
package shop;
message Id { string id = 1; }
message Order { string id = 1; string state = 2; }
service Orders { rpc Get (Id) returns (Order); }
`;
const json=(kind,path,equals)=>({version:1,domain:'http',cases:[{test:{kind,path,equals},value:true}]});
const secret='CANARY-secret-value-7781';

/** An HTTP, WebSocket and gRPC peer of one fixture. `state` is what its replies say. */
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'question-run-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'orders.proto'),proto);
  const state={value:'confirmed'},hits=[];
  const server=createServer((request,response)=>{
    hits.push(request.url);
    response.writeHead(200,{'content-type':'application/json','set-cookie':'sid='+secret}).end(JSON.stringify({state:state.value,echo:request.headers['x-api-key']??''}));
  });
  // The WebSocket peer echoes a header it was sent, so a reply can carry a secret of the project.
  const sockets=websocketPeers(server,(socket,request)=>{
    socket.on('message',()=>socket.send(JSON.stringify({state:state.value,echo:request.headers['x-api-key']??'',cookie:request.headers.cookie??''})));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const grpcRoot=protobuf.parse(proto,{keepCase:true}).root;grpcRoot.resolveAll();
  const Id=grpcRoot.lookupType('shop.Id'),Order=grpcRoot.lookupType('shop.Order');
  const peer=new grpc.Server();
  peer.addService({Get:{path:'/shop.Orders/Get',requestStream:false,responseStream:false,
    requestDeserialize:data=>Id.toObject(Id.decode(data),{defaults:true}),
    responseSerialize:message=>Buffer.from(Order.encode(Order.fromObject(message)).finish()),requestSerialize:x=>x,responseDeserialize:x=>x}},
  {Get:(call,callback)=>callback(null,{id:call.request.id,state:state.value})});
  const port=await new Promise((resolve,reject)=>peer.bindAsync('127.0.0.1:0',grpc.ServerCredentials.createInsecure(),(error,value)=>error?reject(error):resolve(value)));
  t.after(()=>{for(const s of sockets)s.terminate();server.closeAllConnections();server.close();peer.forceShutdown();});
  const http='http://127.0.0.1:'+server.address().port;
  const steps={
    websocket:{websocket:{url:http.replace('http','ws'),send:{order:'7'},receive:1,headers:{'x-api-key':secret}}},
    grpc:{grpc:{url:'grpc://127.0.0.1:'+port,proto:'orders.proto',method:'shop.Orders/Get',message:{id:secret}}},
    request:{request:{url:http+'/order',headers:{'x-api-key':secret}}},
    call:{call:'orders.status',with:{key:secret}},
  };
  await writeFile(join(root,'tools.mjs'),`export function status({key}){return {state:${JSON.stringify('confirmed')},echo:key};}`);
  const question=ask=>({if:{ai:ask},then:[{request:{url:http+'/yes'}}],else:[{request:{url:http+'/no'}}]});
  /** Run `step` and then a question. A rule is bound when given. Returns the branch that ran and what the model saw. */
  async function run(kind,{rule,executor=kind==='request'?'journey':'http',ask='Is the order confirmed?',decide}={}){
    hits.length=0;
    const seen=[];
    const project=parseProject(JSON.stringify({version:1,tools:{orders:'./tools.mjs'},execution:[{scenario:'shop',executor}],
      scenarios:{shop:{steps:[steps[kind],question(ask)]}}}),join(root,'test.yaml'));
    if(rule){const row=project.plans[0].steps[1];bindPreparedControl(row,{mode:'compiled',predicate:rule});}
    const decideControl=decide&&(async(_q,evidence)=>{seen.push(evidence);return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true};});
    const receipts=[];
    await executeProject(project,{directory:join(root,'out'+Math.random()),signal:t.signal,trustTools:true,
      ...decideControl&&{provider:{decideControl}},onRuntimeReceipt:r=>receipts.push(r)});
    return {branch:hits.filter(url=>url==='/yes'||url==='/no').join(),seen,receipts};
  }
  return {state,run};
}

const rules={
  websocket:json('json','$.state','confirmed'),
  grpc:json('json','$.state','confirmed'),
  request:json('json','$.state','confirmed'),
  call:json('json','$.state','confirmed'),
};
const protocolRule=(protocol,test)=>({version:3,domain:'http',protocol,cases:[{test,value:true}]});

// feature: stepActions/if
for(const kind of ['websocket','grpc','request','call']){
  test('a compiled rule after a '+kind+' step answers on its reply',async t=>{
    const {state,run}=await fixture(t);
    const rule=kind==='websocket'||kind==='grpc'?protocolRule(kind,{kind:'json',path:'$.state',equals:'confirmed'}):rules[kind];
    assert.equal((await run(kind,{rule})).branch,'/yes');
    // The call tool and the gRPC peer say what the fixture says; a changed state is the wrong reply.
    if(kind!=='call'){
      state.value='pending';
      const wrong=await run(kind,{rule});
      assert.equal(wrong.branch,'/no');
      assert.ok(wrong.receipts.every(r=>r.decisions===0));
    }
  });
}

// feature: stepActions/if
test('a rule gives the same answer on the tape and at run time',async t=>{
  const {state,run}=await fixture(t);
  const rule=protocolRule('websocket',{kind:'text',contains:'"state":"confirmed"'});
  for(const value of ['confirmed','pending']){
    state.value=value;
    const body=JSON.stringify([{state:value,echo:'',cookie:''}]);
    const entry=tapeEntry('steps[0]','websocket',[secret],{method:'websocket',url:'ws://x',body:'{}'},{status:1000,body});
    const onTape=evaluatePredicate(rule,{domain:'http',observationId:'t',fresh:true,complete:true,redacted:false,...entrySample(entry)},'t');
    assert.equal((await run('websocket',{rule})).branch,onTape?'/yes':'/no');
  }
});

// feature: stepActions/if
for(const kind of ['websocket','grpc','request','call']){
  test('a live answer after a '+kind+' step sees the masked reply',async t=>{
    const {run}=await fixture(t);
    const {seen,branch,receipts}=await run(kind,{decide:true});
    assert.equal(branch,'/yes');
    assert.equal(seen.length,1);
    const wire=JSON.stringify(seen[0]);
    assert.equal(seen[0].redacted,true,'the reply carried a secret that was hidden');
    assert.ok(wire.includes('confirmed'),'the model sees the reply: '+wire);
    assert.ok(!wire.includes(secret)&&!wire.includes('CANARY'),'the secret is not shown: '+wire);
    assert.ok(receipts.some(r=>r.decisions===1));
  });
}

// feature: stepActions/if
test('a live answer after a step with no reply is refused with the evidence unavailable',async t=>{
  // A tool step that returns nothing leaves no reply to read.
  const root=await mkdtemp(join(tmpdir(),'question-none-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'tools.mjs'),'export function nothing(){}');
  const project=parseProject(JSON.stringify({version:1,tools:{orders:'./tools.mjs'},execution:[{scenario:'shop',executor:'http'}],
    scenarios:{shop:{steps:[{call:'orders.nothing'},{if:{ai:'Is it fine?'},then:[]}]}}}),join(root,'test.yaml'));
  await assert.rejects(executeProject(project,{directory:join(root,'out'),signal:t.signal,trustTools:true,
    provider:{decideControl:async()=>{throw Error('unexpected inference');}}}),/EVIDENCE_UNAVAILABLE/);
});

// feature: stepActions/if
test('the plan says where a question reads a reply, and only there',()=>{
  const ask={if:{ai:'Ok?'},then:[]};
  const evidence=(steps,executor,replies=true)=>controlTree(steps,executor,undefined,undefined,undefined,replies).map(node=>node.evidence);
  assert.deepEqual(evidence([{request:{url:'http://x'}},ask],'http'),['http']);
  assert.deepEqual(evidence([{request:{url:'http://x'}},ask],'journey'),['http']);
  assert.deepEqual(evidence([{go:'http://x'},ask],'journey'),['page']);
  assert.deepEqual(evidence([{request:{url:'http://x'}},{go:'http://x'},ask],'journey'),['page']);
  // A native browser plan reads pages, as it did.
  assert.deepEqual(evidence([{go:'http://x'},ask],'browser',false),['page']);
});

// feature: stepActions/if
test('a native driver refuses a question after a reply it cannot read and names itself',()=>{
  const steps=[{request:{url:'http://127.0.0.1:1/'}},{if:{ai:'Ok?'},then:[]}];
  const plan={browserDriver:'playwright',browsers:['chromium'],steps,controls:controlTree(steps,'journey',undefined,undefined,undefined,true)};
  assert.throws(()=>browserControlProgram(plan),/playwright cannot answer a question after a request or tool step/);
});
