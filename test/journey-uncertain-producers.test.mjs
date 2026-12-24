// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {connect as tcpConnect,createServer as tcpServer} from 'node:net';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {stringify} from 'yaml';
import * as grpc from '@grpc/grpc-js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {runJourney} from '@maxoperf/miniperf';
import {request} from '../dist/journey/http.js';
import {protocolRequest} from '../dist/journey/protocols.js';
import {interruption} from '../dist/journey/outcomes.js';
import {RuntimeFailure} from '../dist/journey/runtime.js';
import {stepTools} from '../dist/journey/runtime-step.js';
import {createTools} from '../dist/journey/tools.js';
import {startBridge} from '../dist/connect.js';

// One group per producer P3..P10. Each makes the fault land on both sides of "did bytes or a command
// leave before it failed?" with real loopback servers and reads the resulting outcome.

const context=(extra={})=>({root:process.cwd(),headers:{},signal:new AbortController().signal,cookies:new Map(),...extra});
const isUncertain=error=>error?.name==='UncertainError';

async function closedPort(){
  const s=tcpServer();
  s.listen(0,'127.0.0.1');
  await once(s,'listening');
  const {port}=s.address();
  s.close();
  await once(s,'close');
  return port;
}
async function listen(t,server){
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  server.on('connection',socket=>{socket.on('error',()=>{});t.after(()=>socket.destroy());});
  t.after(()=>{server.close();});
  return server.address().port;
}
// Reads the whole request, then drops the connection without answering.
const resetAfterRequest=socket=>{socket.once('data',()=>socket.destroy());};
const post=url=>({url,method:'POST',body:'x'});

// ---- P3: runtime-step tool receipts ----
test('P3 a lost tool outcome settles a failed runtime step as ACTION_UNCERTAIN',async()=>{
  const access=error=>({names:['t.go'],call:async()=>{throw error;}});
  const receipt=reasonCode=>({outcome:'operational_failure',reasonCode});
  const refused=stepTools(['t.go'],access(Error('AI tool failed. Verify the call outcome before retrying.')));
  await refused.model.call('t.go',{}).catch(()=>{});
  assert.equal(refused.uncertain(),false);
  assert.equal(refused.settle(receipt('RUNTIME_AI_TIMEOUT')).reasonCode,'RUNTIME_AI_TIMEOUT');
  const lost=stepTools(['t.go'],access(new DOMException('lost','UncertainError')));
  await lost.model.call('t.go',{}).catch(()=>{});
  assert.equal(lost.uncertain(),true);
  assert.equal(lost.settle(receipt('RUNTIME_AI_TIMEOUT')).reasonCode,'RUNTIME_AI_ACTION_UNCERTAIN');
  // A verdict receipt is not an operational failure: no action ran, so a lost call does not rewrite it.
  const verdict={outcome:'uncertain',reasonCode:'RUNTIME_AI_ASSERTION_UNCERTAIN'};
  assert.equal(lost.settle(verdict),verdict);
});

test('P3 a tool call still open when the step ends is uncertain, a finished one is not',async()=>{
  let release;
  // conservative: a call still open when the step ends may have applied.
  const open=stepTools(['t.go'],{names:['t.go'],call:()=>new Promise(done=>{release=done;})});
  const pending=open.model.call('t.go',{});
  assert.equal(open.uncertain(),true);
  release();
  await pending;
  assert.equal(open.uncertain(),false);
});

// ---- P4: tools are uncertain from dispatch on ----
async function toolRun(t,source,steps,stopAfter){
  const root=await mkdtemp(join(tmpdir(),'p4-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'tool.mjs'),source);
  const file=join(root,'p.yaml'),directory=join(root,'out');
  await writeFile(file,stringify({tools:{shop:{module:'./tool.mjs'}},
    execution:[{scenario:'s',concurrency:1,iterations:1}],scenarios:{s:{steps:steps(root)}}}));
  const stop=new AbortController();
  const run=runJourney(file,{trustTools:true,directory,signal:stop.signal}).then(()=>undefined,error=>error);
  await stopAfter(root,stop);
  const error=await run;
  const rows=(await readFile(join(directory,'journey-outcomes.jsonl'),'utf8').catch(()=>'')).trim().split('\n').filter(Boolean)
    .map(line=>JSON.parse(line));
  return {error,rows};
}
async function appears(path){
  for(let i=0;i<500;i++){if(await readFile(path).then(()=>true,()=>false))return;await delay(10);}
}

test('P4 a tool cancelled after it started is uncertain',{timeout:20000},async t=>{
  const r=await toolRun(t,`import {writeFile} from 'node:fs/promises';
export async function hold(a){await writeFile(a.file,'');await new Promise(done=>setTimeout(done,3000));}`,
  root=>[{call:'shop.hold',with:{file:join(root,'mark')}}],async(root,stop)=>{await appears(join(root,'mark'));stop.abort();});
  assert.ok(r.rows.some(row=>row.outcome==='uncertain'),JSON.stringify(r.rows));
});

test('P4 a tool refused before dispatch is not uncertain',async t=>{
  const r=await toolRun(t,'export async function hold(){}',()=>[{call:'shop.missing'}],async()=>{});
  assert.ok(r.error&&!isUncertain(r.error));
  assert.ok(!r.rows.some(row=>row.outcome==='uncertain'),JSON.stringify(r.rows));
});

test('P4 an AI tool call refused before dispatch is a plain failure, a lost reply after dispatch is uncertain',async t=>{
  const root=await mkdtemp(join(tmpdir(),'p4ai-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'tool.mjs'),`export async function go(){throw Error('boom');}`);
  const tools=createTools({tools:{shop:{module:'./tool.mjs',functions:{go:{ai:true,parameters:['a']}}}}},root,new AbortController().signal);
  const access=tools.aiAccess(['shop.go'],{phase:'runtime'});
  // Wrong arguments never reach the tool.
  await assert.rejects(access.call('shop.go',{}),error=>!isUncertain(error));
  // The tool ran and then failed: its effect is unknown.
  await assert.rejects(access.call('shop.go',{a:1}),isUncertain);
  await tools.close();
});

// ---- P5: HTTP writes ----
test('P5 http write reset after body is uncertain',async t=>{
  const port=await listen(t,tcpServer(resetAfterRequest));
  await assert.rejects(request(post('http://127.0.0.1:'+port),context()),isUncertain);
});

test('P5 http write refused connection is not uncertain',async()=>{
  const port=await closedPort();
  await assert.rejects(request(post('http://127.0.0.1:'+port),context()),error=>!isUncertain(error));
});

test('P5 http GET reset is not uncertain',async t=>{
  const port=await listen(t,tcpServer(resetAfterRequest));
  await assert.rejects(request({url:'http://127.0.0.1:'+port},context()),error=>!isUncertain(error));
});

test('P5 http write aborted after the server read it is uncertain',async t=>{
  let seen;
  const got=new Promise(done=>{seen=done;});
  const port=await listen(t,tcpServer(socket=>{socket.once('data',()=>seen());}));
  const stop=new AbortController();
  const pending=request(post('http://127.0.0.1:'+port),context({signal:stop.signal}));
  await got;
  stop.abort();
  await assert.rejects(pending,isUncertain);
});

test('P5 http write whose signal was already aborted is not uncertain',async()=>{
  const stop=new AbortController();
  stop.abort();
  await assert.rejects(request(post('http://127.0.0.1:1'),context({signal:stop.signal})),error=>!isUncertain(error));
});

// conservative: fetch exposes no connect or write hook, so an abort that lands after fetch took the
// write but before the socket opened cannot be told from one that landed mid-flight.
test('P5 http write aborted in the same tick it was issued stays uncertain',async t=>{
  const port=await listen(t,tcpServer(()=>{}));
  const stop=new AbortController();
  const pending=request(post('http://127.0.0.1:'+port),context({signal:stop.signal}));
  stop.abort();
  await assert.rejects(pending,isUncertain);
});

// ---- P6: WebSocket and gRPC ----
test('P6 websocket 1006 after a send is uncertain',async t=>{
  const {websocketPeers}=await import('./websocket-server.mjs');
  const server=createServer();
  const peers=websocketPeers(server,socket=>socket.on('message',()=>socket.terminate()));
  const port=await listen(t,server);
  t.after(()=>{for(const peer of peers)peer.terminate();});
  await assert.rejects(protocolRequest('websocket',{url:'ws://127.0.0.1:'+port,send:'x',timeout:'2s'},context()),isUncertain);
});

test('P6 websocket 1006 before any send is not uncertain',async t=>{
  const {websocketPeers}=await import('./websocket-server.mjs');
  const server=createServer();
  const peers=websocketPeers(server,socket=>socket.terminate());
  const port=await listen(t,server);
  t.after(()=>{for(const peer of peers)peer.terminate();});
  await assert.rejects(protocolRequest('websocket',{url:'ws://127.0.0.1:'+port,receive:1,timeout:'2s'},context()),
    error=>!isUncertain(error));
});

async function abortedWebsocket(t,request){
  const {websocketPeers}=await import('./websocket-server.mjs');
  let seen;
  const got=new Promise(done=>{seen=done;});
  const server=createServer();
  const peers=websocketPeers(server,socket=>{socket.on('message',()=>seen());if(!request.send)seen();});
  const port=await listen(t,server);
  t.after(()=>{for(const peer of peers)peer.terminate();});
  const stop=new AbortController();
  const outcome=protocolRequest('websocket',{url:'ws://127.0.0.1:'+port,timeout:'5s',...request},context({signal:stop.signal}))
    .then(()=>undefined,error=>error);
  await got;
  stop.abort();
  return outcome;
}
test('P6 websocket aborted after a send is uncertain',async t=>{
  assert.equal(isUncertain(await abortedWebsocket(t,{send:'x',receive:1})),true);
});

test('P6 websocket aborted with nothing sent is not uncertain',async t=>{
  const error=await abortedWebsocket(t,{receive:1});
  assert.ok(error&&!isUncertain(error));
});

test('P6 websocket refused connection is not uncertain',async()=>{
  const port=await closedPort();
  await assert.rejects(protocolRequest('websocket',{url:'ws://127.0.0.1:'+port,send:'x'},context()),error=>!isUncertain(error));
});

const proto=`syntax = "proto3";
package shop;
message Id { string id = 1; }
message Order { string id = 1; }
service Orders {
  rpc Get (Id) returns (Order);
  rpc Peek (Id) returns (Order) { option idempotency_level = NO_SIDE_EFFECTS; }
}
`;
async function grpcRun(t,port,method,{abort}={}){
  const root=await mkdtemp(join(tmpdir(),'p6-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'orders.proto'),proto);
  const ctx=context({root,...(abort&&{signal:abort.signal})});
  return protocolRequest('grpc',{url:'grpc://127.0.0.1:'+port,proto:'orders.proto',method:'shop.Orders/'+method,
    message:{id:'a'},timeout:'3s'},ctx);
}
async function dyingGrpcServer(t,onCall){
  const server=new grpc.Server();
  const die=onCall??(()=>server.forceShutdown());
  const passthrough=path=>({path,requestStream:false,responseStream:false,requestDeserialize:x=>x,
    responseSerialize:x=>x,requestSerialize:x=>x,responseDeserialize:x=>x});
  server.addService({Get:passthrough('/shop.Orders/Get'),Peek:passthrough('/shop.Orders/Peek')},{Get:die,Peek:die});
  const port=await new Promise((done,fail)=>server.bindAsync('127.0.0.1:0',grpc.ServerCredentials.createInsecure(),
    (error,value)=>error?fail(error):done(value)));
  t.after(()=>server.forceShutdown());
  return port;
}
test('P6 grpc UNAVAILABLE after the call was sent is uncertain for an unsafe method and not for an idempotent one',async t=>{
  const port=await dyingGrpcServer(t);
  await assert.rejects(grpcRun(t,port,'Get'),isUncertain);
  await assert.rejects(grpcRun(t,await dyingGrpcServer(t),'Peek'),error=>!isUncertain(error));
});

// The server takes the call and never answers, so the abort lands after the request was sent.
async function abortedGrpc(t,method){
  let seen;
  const got=new Promise(done=>{seen=done;});
  const port=await dyingGrpcServer(t,()=>seen());
  const stop=new AbortController();
  const outcome=grpcRun(t,port,method,{abort:stop}).then(()=>undefined,error=>error);
  await got;
  stop.abort();
  return outcome;
}
test('P6 grpc aborted after the call was sent is uncertain for an unsafe method',async t=>{
  assert.equal(isUncertain(await abortedGrpc(t,'Get')),true);
});

test('P6 grpc aborted after the call was sent is not uncertain for an idempotent method',async t=>{
  const error=await abortedGrpc(t,'Peek');
  assert.ok(error&&!isUncertain(error));
});

test('P6 grpc refused port is not uncertain even for an unsafe method',async t=>{
  await assert.rejects(grpcRun(t,await closedPort(),'Get'),error=>!isUncertain(error));
});

// ---- P7: engine cancel ----
async function cancelRun(t,method,iterations){
  const root=await mkdtemp(join(tmpdir(),'p7-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let seen;
  const got=new Promise(done=>{seen=done;});
  const port=await listen(t,createServer(()=>seen()));
  const file=join(root,'p.yaml'),directory=join(root,'out');
  await writeFile(file,stringify({execution:[{scenario:'s',concurrency:1,iterations}],
    scenarios:{s:{steps:[{request:{url:'http://127.0.0.1:'+port+'/x',method,...(method==='POST'&&{body:'x'})}}]}}}));
  const stop=new AbortController();
  const run=runJourney(file,{directory,signal:stop.signal}).then(()=>undefined,error=>error);
  await got;
  stop.abort();
  await run;
  const rows=(await readFile(join(directory,'journey-outcomes.jsonl'),'utf8').catch(()=>'')).trim().split('\n').filter(Boolean)
    .map(line=>JSON.parse(line));
  return rows.filter(row=>row.outcome!==undefined);
}
test('P7 cancel with a write in flight is uncertain and queued iterations never start',{timeout:20000},async t=>{
  const rows=await cancelRun(t,'POST',3);
  assert.ok(rows.some(row=>row.outcome==='uncertain'),JSON.stringify(rows));
  // Only the iteration in flight is uncertain; the queued ones never start.
  assert.ok(rows.every(row=>row.iteration===1),JSON.stringify(rows));
});

test('P7 cancel with a GET in flight is not uncertain',{timeout:20000},async t=>{
  const rows=await cancelRun(t,'GET',3);
  assert.ok(!rows.some(row=>row.outcome==='uncertain'),JSON.stringify(rows));
});

async function followUp(t,method,serve){
  const root=await mkdtemp(join(tmpdir(),'p7ai-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const base=await listen(t,createServer((req,res)=>res.end('{}')));
  const target=await serve();
  const file=join(root,'p.yaml');
  const allow={origins:['http://127.0.0.1:'+target],methods:['GET','POST'],calls:5};
  await writeFile(file,stringify({version:1,execution:[{executor:'http',scenario:'s',iterations:1}],
    scenarios:{s:{steps:[{request:{url:'http://127.0.0.1:'+base+'/'}},
      {ai:{mode:'runtime',action:'act',instruction:'go',allow}}]}}}));
  const receipts=[];
  const error=await runJourney(file,{directory:join(root,'out'),signal:t.signal,
    runtimeProvider:{async decideApi(_p,evidence){
      return {schemaVersion:2,observationId:evidence.observationId,kind:'request',method,url:'http://127.0.0.1:'+target+'/x'};
    }},onRuntimeReceipt:r=>receipts.push(r)}).then(()=>undefined,e=>e);
  return {error,reasons:receipts.map(r=>r.reasonCode)};
}
test('P7 runtime AI follow-up reset after the write was sent is ACTION_UNCERTAIN',async t=>{
  const r=await followUp(t,'POST',()=>listen(t,tcpServer(resetAfterRequest)));
  assert.deepEqual(r.reasons,['RUNTIME_AI_ACTION_UNCERTAIN'],String(r.error));
});

test('P7 runtime AI follow-up refused connection is not ACTION_UNCERTAIN',async t=>{
  const r=await followUp(t,'POST',closedPort);
  assert.ok(r.error);
  assert.ok(!r.reasons.includes('RUNTIME_AI_ACTION_UNCERTAIN'),r.reasons.join()+' '+r.error);
});

// ---- P8: native driver drain grace ----
const fakeK6=(mark,holdMs)=>`#!${process.execPath}
const fs=require('node:fs');
(async()=>{
  fs.writeFileSync(${JSON.stringify(mark)},String(process.pid));
  await new Promise(done=>setTimeout(done,${holdMs}));
  const reply=await fetch('http://127.0.0.1:'+process.env.MINIPERF_RUNTIME_PORT+'/v2/evaluate',{method:'POST',
    headers:{authorization:'Bearer '+process.env.MINIPERF_RUNTIME_TOKEN,'content-type':'application/json','x-miniperf-attempt':'a'.repeat(32)},
    body:JSON.stringify({scenario:'books',stepId:/mp-api-[a-f0-9]+/.exec(fs.readFileSync('main.js','utf8'))[0],vu:1,iteration:0,status:200,body:'ready'})});
  if(!reply.ok)process.exit(1);
  const time='2025-01-01T00:00:00Z';
  fs.writeFileSync(process.argv[process.argv.indexOf('--out')+1].slice(5),[
    {type:'Point',metric:'http_req_duration',data:{time,value:1,tags:{name:'lookup',status:'200',expected_response:'true'}}},
    {type:'Point',metric:'checks',data:{time,value:1,tags:{check:'lookup HTTP 200'}}},
  ].map(JSON.stringify).join('\\n'));
})();
`;
async function drained(t,holdMs,graceMs){
  const root=await mkdtemp(join(tmpdir(),'p8-'));
  const binary=join(root,'k6'),mark=join(root,'started');
  await writeFile(binary,fakeK6(mark,holdMs),{mode:0o700});
  const prior=process.env.MINIPERF_K6_PATH;
  process.env.MINIPERF_K6_PATH=binary;
  t.after(async()=>{
    if(prior===undefined)delete process.env.MINIPERF_K6_PATH;else process.env.MINIPERF_K6_PATH=prior;
    await rm(root,{recursive:true,force:true});
  });
  const file=join(root,'books.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{executor:'http',driver:'k6',scenario:'books',concurrency:1,iterations:1}],
    scenarios:{books:{steps:[{id:'lookup',request:{url:'https://example.invalid/',status:200}},
      {id:'checked',ai:{mode:'runtime',action:'assert',instruction:'Ready?'}}]}}}));
  const drain=new AbortController(),samples=[];
  const provider={async decideApi(_i,evidence){return {schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:'pass'};}};
  const run=runJourney(file,{allowGenerated:true,provider,signal:t.signal,drainSignal:drain.signal,drainGraceMs:graceMs,
    directory:join(root,'results'),sample:row=>samples.push(row)});
  for(let i=0;i<500&&!await readFile(mark,'utf8').catch(()=>'');i++)await delay(10);
  drain.abort();
  return {report:await run,samples};
}
const posix={skip:process.platform==='win32',timeout:20000};
test('P8 a native driver still running at grace expiry reports one uncertain sample',posix,async t=>{
  const {report,samples}=await drained(t,15000,200);
  assert.equal(report.cancelled,1);
  assert.equal(samples.filter(s=>s.error?.code==='UNCERTAIN').length,1);
});

test('P8 a native driver that finishes inside the grace reports measured samples and no uncertain one',posix,async t=>{
  const {report,samples}=await drained(t,500,10000);
  assert.equal(report.completed,1);
  assert.ok(samples.length>0);
  assert.ok(!samples.some(s=>s.error?.code==='UNCERTAIN'));
});

// ---- P9: connect bridge ----
async function bridge(t,capabilities,allow){
  const dir=await mkdtemp(resolve('.p9-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'connect.yaml');
  await writeFile(file,JSON.stringify({version:1,capabilities}));
  const audit=[];
  const started=await startBridge({file,allow,ttlMs:60000,tokenDir:join(dir,'tokens'),
    signal:new AbortController().signal,audit:event=>audit.push(event)});
  t.after(()=>started.close());
  const capability=Object.fromEntries(started.capabilities.map(c=>[c.name,c]));
  const token=async name=>readFile(capability[name].tokenFile,'utf8');
  return {dir,audit,capability,token};
}
async function lostApp(t,method){
  const peer=createServer((req,res)=>res.end('ok'));
  const port=await listen(t,peer);
  const b=await bridge(t,{live:{app:'http://127.0.0.1:'+port,paths:['/item'],methods:['GET','POST']}},['live']);
  peer.closeAllConnections();peer.close();await once(peer,'close');
  const url=new URL(b.capability.live.origin);
  const socket=tcpConnect({host:url.hostname,port:Number(url.port)});
  socket.on('error',()=>{});
  socket.write(method+' /item HTTP/1.1\r\nHost: x\r\nMiniperf-Session: '+await b.token('live')+'\r\nContent-Length: 0\r\n\r\n');
  await delay(400);
  socket.destroy();
  return b.audit.filter(e=>e.operation===method+' /item').map(e=>e.outcome);
}
test('P9 connect GET lost is an error and POST lost is uncertain',async t=>{
  assert.deepEqual(await lostApp(t,'GET'),['error']);
  assert.deepEqual(await lostApp(t,'POST'),['uncertain']);
});

async function mcpBridge(t,serverSource){
  const dir=await mkdtemp(resolve('.p9m-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'peer.mjs'),serverSource);
  const file=join(dir,'peer.yaml');
  await writeFile(file,JSON.stringify({version:1,capabilities:{stock:{mcp:{command:process.execPath,args:['peer.mjs']},tools:['ok','die','bad','shape','bare']}}}));
  const audit=[];
  const started=await startBridge({file,allow:['stock'],ttlMs:60000,tokenDir:join(dir,'tokens'),
    signal:new AbortController().signal,audit:event=>audit.push(event)});
  t.after(()=>started.close());
  const capability=started.capabilities.find(c=>c.name==='stock');
  const client=new Client({name:'test',version:'1'});
  await client.connect(new StreamableHTTPClientTransport(new URL(capability.origin+capability.path),
    {requestInit:{headers:{Authorization:'Bearer '+await readFile(capability.tokenFile,'utf8')}}}));
  t.after(()=>client.close().catch(()=>{}));
  return {client,audit};
}
const sdk=name=>JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/'+name));
const peerSource=`import {Server} from ${sdk('server/index.js')};
import {StdioServerTransport} from ${sdk('server/stdio.js')};
import {CallToolRequestSchema,ListToolsRequestSchema,McpError,ErrorCode} from ${sdk('types.js')};
const server=new Server({name:'peer',version:'1'},{capabilities:{tools:{}}});
server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:['ok','die','bad','shape','bare'].map(name=>({name,inputSchema:{type:'object'},
  ...name==='shape'||name==='bare'?{outputSchema:{type:'object',properties:{n:{type:'number'}},required:['n']}}:{}}))}));
server.setRequestHandler(CallToolRequestSchema,async({params})=>{
  if(params.name==='die'){setTimeout(()=>process.exit(1),20);await new Promise(()=>{});}
  if(params.name==='bad')throw new McpError(ErrorCode.InvalidParams,'bad arguments');
  if(params.name==='shape')return {content:[{type:'text',text:'ok'}],structuredContent:{n:'not a number'}};
  return {content:[{type:'text',text:'ok'}]};
});
await server.connect(new StdioServerTransport());
`;
test('P9 connect tool write lost mid-call is uncertain',async t=>{
  const {client,audit}=await mcpBridge(t,peerSource);
  await assert.rejects(client.callTool({name:'die'}));
  assert.ok(audit.some(e=>e.operation==='tool die'&&e.outcome==='uncertain'),JSON.stringify(audit));
});

test('P9 connect tool call the peer rejected for its arguments is an error, not uncertain',async t=>{
  const {client,audit}=await mcpBridge(t,peerSource);
  await assert.rejects(client.callTool({name:'bad'}));
  assert.deepEqual(audit.filter(e=>e.operation==='tool bad').map(e=>e.outcome),['error']);
});

// The client rejects these after the peer ran the tool, so they are not "the call never ran".
test('P9 connect tool whose result misses its output schema is uncertain, the write ran',async t=>{
  const {client,audit}=await mcpBridge(t,peerSource);
  await assert.rejects(client.callTool({name:'shape'}));
  assert.deepEqual(audit.filter(e=>e.operation==='tool shape').map(e=>e.outcome),['uncertain']);
});

test('P9 connect tool with an output schema and no structured result is uncertain',async t=>{
  const {client,audit}=await mcpBridge(t,peerSource);
  await assert.rejects(client.callTool({name:'bare'}));
  assert.deepEqual(audit.filter(e=>e.operation==='tool bare').map(e=>e.outcome),['uncertain']);
});

// ---- P10: outcome precedence ----
test('P10 interruption maps errors to outcomes with a fixed precedence',()=>{
  const named=name=>Object.assign(Error('x'),{name});
  const table=[
    [new DOMException('x','UncertainError'),'uncertain'],
    [named('TimeoutError'),'timed_out'],
    [Object.assign(named('TimeoutError'),{uncertain:true}),'uncertain'],
    [Object.assign(Error('x'),{uncertain:true}),'uncertain'],
    [new RuntimeFailure('TIMEOUT'),'timed_out'],
    [new RuntimeFailure('ACTION_UNCERTAIN'),'uncertain'],
    [new RuntimeFailure('TARGET_UNCERTAIN'),'uncertain'],
    [new AggregateError([named('TimeoutError'),new DOMException('x','UncertainError')]),'timed_out'],
    [Error('plain'),undefined],
    ['not an error',undefined],
  ];
  for(const [error,outcome] of table)assert.equal(interruption(error),outcome,String(error?.name)+' '+String(error?.message));
});
