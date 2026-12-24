// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer as createTcpServer} from 'node:net';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as grpc from '@grpc/grpc-js';
import protobuf from 'protobufjs';
import {websocketPeers} from './websocket-server.mjs';
import {protocolRequest} from '../dist/journey/protocols.js';
import {parseProject} from '../dist/journey/project.js';
import {executeProject} from '../dist/journey/engine.js';
import {bundleJourney} from '../dist/journey/bundle.js';
import {inferVersion,validate} from '../dist/schemas/index.js';

const proto=`syntax = "proto3";
package shop;
message Id { string id = 1; int32 count = 2; int64 big = 3; }
message Order { string id = 1; string password = 2; int64 total = 3; }
service Orders {
  rpc Get (Id) returns (Order);
  rpc Peek (Id) returns (Order) { option idempotency_level = NO_SIDE_EFFECTS; }
  rpc Watch (Id) returns (stream Order);
}
`;

async function directory(t){
  const root=await mkdtemp(join(tmpdir(),'protocols-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'orders.proto'),proto);
  return root;
}
const context=(root,extra={})=>({root,headers:{},signal:new AbortController().signal,cookies:new Map(),...extra});

async function websocketServer(t,handler){
  const server=createServer();
  const clients=websocketPeers(server,handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{for(const s of clients)s.terminate();server.closeAllConnections();server.close();});
  return 'ws://127.0.0.1:'+server.address().port;
}

async function grpcServer(t){
  const root=protobuf.parse(proto,{keepCase:true}).root;
  root.resolveAll();
  const Id=root.lookupType('shop.Id'),Order=root.lookupType('shop.Order');
  const seen=[];
  const method=(name,responseStream)=>({path:'/shop.Orders/'+name,requestStream:false,responseStream,
    requestDeserialize:data=>Id.toObject(Id.decode(data),{longs:String,defaults:true}),
    responseSerialize:message=>Buffer.from(Order.encode(Order.fromObject(message)).finish()),
    requestSerialize:x=>x,responseDeserialize:x=>x});
  const unary=(call,callback)=>{
    seen.push({request:call.request,metadata:call.metadata.getMap()});
    const {id}=call.request;
    if(id==='missing')return callback({code:grpc.status.NOT_FOUND,details:'secret detail '+id});
    if(id==='slow')return;
    const headers=new grpc.Metadata();
    headers.set('x-trace','abc');
    call.sendMetadata(headers);
    callback(null,{id,password:'p',total:'9007199254740993'});
  };
  const server=new grpc.Server();
  server.addService({Get:method('Get',false),Peek:method('Peek',false),Watch:method('Watch',true)},{
    Get:unary,Peek:unary,
    Watch(call){
      for(let i=1;i<=3;i++)call.write({id:'row'+i});
      if(call.request.id!=='endless')call.end();
    },
  });
  const port=await new Promise((resolve,reject)=>server.bindAsync('127.0.0.1:0',grpc.ServerCredentials.createInsecure(),
    (error,value)=>error?reject(error):resolve(value)));
  t.after(()=>server.forceShutdown());
  return {url:'grpc://127.0.0.1:'+port,seen};
}

test('websocket sends, awaits replies, asserts, extracts and carries headers and cookies',async t=>{
  let upgrade;
  const url=await websocketServer(t,(socket,req)=>{
    upgrade=req.headers;
    socket.on('message',data=>{socket.send(String(data));socket.send('done');});
  });
  const root=await directory(t);
  const cookies=new Map([[JSON.stringify([url.replace('ws','http'),'/','sid']),JSON.stringify({value:'1',expires:null})]]);
  const result=await protocolRequest('websocket',{url,headers:{'x-b':'2','x-a':null},send:{id:7},receive:2,
    assert:{contains:'done'},extract:{id:'$[0].id'}},context(root,{headers:{'x-a':'1'},cookies}));
  assert.deepEqual([result.status,result.extracted.id],[1000,7]);
  assert.deepEqual([upgrade['x-b'],upgrade['x-a'],upgrade.cookie],['2',undefined,'sid=1']);
  await assert.rejects(protocolRequest('websocket',{url,send:'a',receive:2,assert:{contains:'nope'}},context(root)),
    {name:'AssertionError',responseCode:'1000'});
});

test('websocket close codes, timeouts, cancellation and uncertain sends are distinct',async t=>{
  const url=await websocketServer(t,(socket,req)=>{
    if(req.url==='/policy')socket.on('message',()=>socket.close(1008,'token abc'));
    if(req.url==='/drop')socket.on('message',()=>socket.terminate());
  });
  const root=await directory(t);
  const run=(path,input,ctx=context(root))=>protocolRequest('websocket',{url:url+path,timeout:'300ms',...input},ctx);
  assert.equal((await run('/policy',{send:'x',status:1008})).status,1008);
  await assert.rejects(run('/policy',{send:'x'}),error=>error.responseCode==='1008'&&!error.message.includes('token'));
  await assert.rejects(run('/policy',{send:'x',status:1000}),{name:'AssertionError'});
  await assert.rejects(run('/drop',{send:'x'}),{name:'UncertainError'});
  await assert.rejects(run('/silent',{send:'x'}),{name:'UncertainError'});
  await assert.rejects(run('/silent',{receive:1}),{name:'TimeoutError'});
  const cancel=new AbortController();
  const pending=run('/silent',{receive:1,timeout:'5s'},context(root,{signal:cancel.signal}));
  setTimeout(()=>cancel.abort(),50);
  await assert.rejects(pending,{name:'AbortError'});
  await assert.rejects(protocolRequest('websocket',{url:'ws://127.0.0.1:1',send:'x'},context(root)),/connection or upgrade failed/);
  await assert.rejects(run('/',{headers:{'x-a':'secret\nvalue'}}),error=>!error.message.includes('secret'));
  await assert.rejects(run('/',{status:101}),/close code/);
  // A peer that ignores the close frame must still lose the connection.
  let released;
  const closed=new Promise(resolve=>{released=resolve;});
  const stuck=createServer();
  stuck.on('upgrade',(req,socket)=>{
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+
      createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')+'\r\n\r\n');
    socket.on('data',()=>{});
    socket.on('end',()=>{socket.destroy();released();});
    socket.on('error',released);
  });
  stuck.listen(0,'127.0.0.1');
  await once(stuck,'listening');
  t.after(()=>stuck.close());
  await assert.rejects(protocolRequest('websocket',{url:'ws://127.0.0.1:'+stuck.address().port,receive:1,timeout:'200ms'},context(root)),
    {name:'TimeoutError'});
  await closed;
});

test('a websocket cancelled or timed out before the upgrade keeps that outcome',async t=>{
  // Accepts TCP and never answers the upgrade, so the socket stays connecting.
  const sockets=new Set();
  const silent=createTcpServer(socket=>{sockets.add(socket);socket.on('error',()=>{});});
  silent.listen(0,'127.0.0.1');
  await once(silent,'listening');
  t.after(()=>{for(const socket of sockets)socket.destroy();silent.close();});
  const root=await directory(t);
  const url='ws://127.0.0.1:'+silent.address().port;
  const cancel=new AbortController();
  const pending=protocolRequest('websocket',{url,receive:1,timeout:'5s'},context(root,{signal:cancel.signal}));
  setTimeout(()=>cancel.abort(),50);
  await assert.rejects(pending,{name:'AbortError'});
  await assert.rejects(protocolRequest('websocket',{url,receive:1,timeout:'100ms'},context(root)),{name:'TimeoutError'});
});

test('grpc unary and server streaming map status, metadata, assertions and extraction',async t=>{
  const {url,seen}=await grpcServer(t);
  const root=await directory(t);
  const call=(method,input,ctx=context(root))=>protocolRequest('grpc',{url,proto:'orders.proto',method:'shop.Orders/'+method,...input},ctx);
  const result=await call('Get',{message:{id:'a',count:2,big:'5'},headers:{'x-team':'t'},
    'assert-jsonpath':[{jsonpath:'$.id','expected-value':'a'}],extract:{total:'$.total',trace:{header:'x-trace'}}},
    context(root,{headers:{'content-type':'application/json',authorization:'Bearer k'}}));
  assert.deepEqual(result.extracted,{total:'9007199254740993',trace:'abc'});
  assert.equal(seen[0].metadata.authorization,'Bearer k');
  assert.equal(seen[0].metadata['x-team'],'t');
  assert.equal((await call('Get',{message:{id:'missing'},status:'NOT_FOUND'})).status,5);
  await assert.rejects(call('Get',{message:{id:'missing'}}),error=>error.responseCode==='5'&&error.message==='gRPC status NOT_FOUND');
  await assert.rejects(call('Get',{message:{id:'a'},status:5}),{name:'AssertionError',responseCode:'0'});
  assert.deepEqual((await call('Watch',{extract:{ids:'$[*].id'}})).extracted.ids,['row1','row2','row3']);
  assert.deepEqual((await call('Watch',{message:{id:'endless'},receive:2,extract:{ids:'$[*].id'}})).extracted.ids,['row1','row2']);
  await assert.rejects(call('Get',{message:{id:'slow'},timeout:'200ms'}),{name:'UncertainError'});
  await assert.rejects(call('Peek',{message:{id:'slow'},timeout:'200ms'}),{name:'TimeoutError'});
  assert.equal((await call('Get',{message:{id:'slow'},timeout:'200ms',status:'DEADLINE_EXCEEDED'})).status,4);
  const cancel=new AbortController();
  const pending=call('Get',{message:{id:'slow'}},context(root,{signal:cancel.signal}));
  setTimeout(()=>cancel.abort(),100);
  await assert.rejects(pending,{name:'UncertainError'});
  await assert.rejects(call('Get',{message:{idd:'a'}}),/message\.idd/);
  await assert.rejects(call('Get',{message:{count:'two'}}),/message\.count/);
  await assert.rejects(protocolRequest('grpc',{url:'grpc://127.0.0.1:1',proto:'orders.proto',method:'shop.Orders/Get'},context(root)),
    {responseCode:'14'});
  await writeFile(join(root,'imports.proto'),'syntax = "proto3"; import "other.proto";');
  await assert.rejects(protocolRequest('grpc',{url,proto:'imports.proto',method:'a.B/C'},context(root)),/List every imported/);
});

// feature: stepActions/websocket stepActions/grpc
test('journey steps run both protocols with variables, outcomes, bundles and the 1.20.0 schema',async t=>{
  const {url}=await grpcServer(t);
  const ws=await websocketServer(t,socket=>socket.on('message',data=>socket.send(String(data))));
  const root=await directory(t);
  const text=`version: 1
scenarios:
  orders:
    steps:
      - grpc:
          url: ${url}
          proto: orders.proto
          method: shop.Orders/Get
          message: {id: '42'}
          extract: {orderId: $.id}
      - websocket:
          url: ${ws}
          send: {order: '\${orderId}'}
          assert-jsonpath: [{jsonpath: '$[0].order', expected-value: '42'}]
      - grpc:
          url: ${url}
          proto: orders.proto
          method: shop.Orders/Get
          message: {id: missing}
`;
  const file=join(root,'project.yml');
  await writeFile(file,text);
  const samples=[];
  const outputs=join(root,'out');
  await assert.rejects(executeProject(parseProject(text,file),{directory:outputs,signal:new AbortController().signal,
    sample:s=>samples.push(s)}),/NOT_FOUND/);
  assert.deepEqual(samples.filter(s=>s.sampleKind==='request').map(s=>[s.outcome,s.responseCode]),
    [['passed','0'],['passed','1000'],['failed_error_code','5']]);
  const bundle=bundleJourney(file);
  assert.ok(bundle.files['orders.proto']);
  const {parse}=await import('yaml');
  assert.equal(inferVersion('journey-project',parse(text)),'1.20.0');
  assert.deepEqual(validate('journey-project','1.20.0',parse(text)),[]);
  assert.ok(validate('journey-project','1.19.0',parse(text)).length);
});

test('protocol extractions mark sensitive values for redaction',async t=>{
  const {url}=await grpcServer(t);
  const root=await directory(t);
  const marks=[];
  await protocolRequest('grpc',{url,proto:'orders.proto',method:'shop.Orders/Get',message:{id:'42'},
    extract:{password:'$.password',orderId:'$.id',total:{jsonpath:'$.total',sensitive:true}}},
  context(root,{onSensitive:(value,explicit)=>marks.push([value,explicit])}));
  assert.deepEqual(marks,[['p',false],['9007199254740993',true]]);
});

test('a drained user past the grace cancels its pending websocket step',{timeout:10000},async t=>{
  const drain=new AbortController();
  const url=await websocketServer(t,socket=>socket.on('message',()=>drain.abort()));
  const root=await directory(t);
  const file=join(root,'project.yml');
  const text=JSON.stringify({version:1,scenarios:{orders:{steps:[{websocket:{url,send:'x'}}]}}});
  await writeFile(file,text);
  const samples=[];
  const report=await executeProject(parseProject(text,file),{directory:join(root,'out'),signal:new AbortController().signal,
    drainSignal:drain.signal,drainGraceMs:100,sample:s=>samples.push(s)});
  assert.equal(report.cancelled,1);
  assert.equal(samples.find(s=>s.sampleKind==='request').error.code,'UNCERTAIN');
});

test('websocket applies headerRules for its HTTP origin and leaves other origins alone',async t=>{
  const seen=[];
  const url=await websocketServer(t,(socket,req)=>{seen.push(req.headers);socket.on('message',data=>socket.send(String(data)));});
  const root=await directory(t);
  const origin=url.replace('ws','http');
  const layers=[{headers:{'x-plain':'p'}},{match:{origin,path:'/'},headers:{'x-rule':'r'}},
    {match:{origin:'http://other.invalid',path:'/'},headers:{'x-other':'o'}}];
  await protocolRequest('websocket',{url,send:'a',receive:1},context(root,{layers}));
  assert.deepEqual([seen[0]['x-plain'],seen[0]['x-rule'],seen[0]['x-other']],['p','r',undefined]);
});
