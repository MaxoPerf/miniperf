// tier: e2e
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import * as grpc from '@grpc/grpc-js';
import protobuf from 'protobufjs';
import {stringify} from 'yaml';
import {websocketPeers} from './websocket-server.mjs';

const proto=`syntax = "proto3"; package shop;
message Order { string id = 1; }
service Orders { rpc Get (Order) returns (Order); }`;
const grpcOrder=id=>({grpc:{url:'${config.grpc}',proto:'orders.proto',method:'shop.Orders/Get',message:{id},extract:{order:'$.id'}}});
const socket=(row,expected)=>({websocket:{url:'${config.socket}/'+row,send:{order:7},'assert-jsonpath':[{jsonpath:'$[0].order','expected-value':expected}]}});
const verify=instruction=>({ai:{mode:'runtime',action:'assert',instruction}});
const pages=(question,saw)=>({while:{ai:question},maxAttempts:3,timeout:'10s',interval:'1ms',refresh:{url:'/list'},steps:[saw('page')]});

// name: [steps, what the server must receive, steps that must fail, the reason, what it receives before that].
// `saw(value)` is a request that tells the server.
const actions={
  request:[()=>[{request:{method:'POST',url:'/saw/request/order',json:{tea:2}}}],['order {"tea":2}'],()=>[{request:{url:'/gone',status:200}}],/unexpected status/],
  transaction:[saw=>[{transaction:'Checkout',steps:[saw('pay')]}],['pay'],saw=>[{transaction:'Refund',steps:[{assert:'1 == 2'},saw('late')]}],/condition is false/],
  if:[saw=>[{if:'2 > 1',then:[saw('then')],else:[saw('else')]},{if:'2 < 1',then:[saw('then')],else:[saw('else')]}],['then','else'],
    saw=>[{if:'2 > 1',then:[{assert:'1 == 2'},saw('late')]}],/condition is false/],
  repeat:[saw=>[{repeat:3,counter:{name:'n',start:5},steps:[saw('${n}')]},{repeat:0,steps:[saw('never')]}],['5','6','7'],
    saw=>[{repeat:3,counter:{name:'n',start:1},steps:[saw('${n}'),{assert:'n == "1"'}]}],/condition is false/,['1','2']],
  'for-each':[saw=>[{'for-each':['a','b'],as:'item',steps:[saw('${item}')]}],['a','b'],
    saw=>[{'for-each':['a','b','c'],as:'item',steps:[saw('${item}'),{assert:'item != "b"'}]}],/condition is false/,['a','b']],
  use:[saw=>[{use:'greet.yaml',with:{who:'Ada'},save:{greeting:'answer'}},saw('${answer}')],['Hello-Ada'],
    ()=>[{use:'greet.yaml',with:{who:'nobody'}}],/condition is false/],
  websocket:[()=>[socket('websocket',7)],['{"order":7}'],()=>[socket('websocket-wrong',8)],/JSON value differs/,['{"order":7}']],
  grpc:[saw=>[grpcOrder('o-1'),saw('${order}')],['call o-1','o-1'],()=>[grpcOrder('missing')],/^step failed$/,['call missing']],
  assert:[saw=>[{assert:'${note} == "none"'},saw('held')],['held'],saw=>[{assert:'${note} == "changed"'},saw('late')],/condition is false/],
  resetVariables:[saw=>[{call:'shop.greet',with:{who:'Eve'},save:'note'},saw('${note}'),{resetVariables:['note']},saw('${note}')],['Hello-Eve','none']],
  ai:[saw=>[saw('list'),verify('The list is complete'),saw('checked')],['list','checked'],
    saw=>[saw('list'),verify('The list is empty'),saw('late')],/^step failed$/,['list']],
  call:[saw=>[{call:'shop.greet',with:{who:'Bob'},save:'answer'},saw('${answer}')],['Hello-Bob']],
  plugin:[saw=>[{plugin:'store:publish',with:{message:'tea'},save:'receipt'},saw('${receipt}')],['sent-tea']],
  decide:[saw=>[saw('list'),{decide:{ai:'Which size?',choices:['small','large']},save:'size'},saw('${size}')],['list','large']],
  switch:[saw=>[saw('list'),{switch:{ai:'Which size?'},cases:{small:[saw('small')],large:[saw('big')]}}],['list','big']],
  while:[saw=>[saw('list'),pages('Another page?',saw)],['list','page','page']],
};
// These failures end the whole run, so each one gets its own: [steps, the message, what the server receives before it].
const stops={
  call:[saw=>[{call:'shop.greet',with:{who:'nobody'}},saw('late')],/Tool shop\.greet failed/],
  plugin:[saw=>[{plugin:'store:publish',with:{message:'nothing'}},saw('late')],/store:publish run\(\) failed at .*: broker refused nothing/],
  decide:[saw=>[saw('list'),{decide:{ai:'Which colour?',choices:['red','green']},save:'size'},saw('late')],/RUNTIME_AI_DECISION_INVALID/,['list']],
  switch:[saw=>[saw('list'),{switch:{ai:'Which colour?'},cases:{red:[saw('red')],green:[saw('green')]}}],/RUNTIME_AI_DECISION_INVALID/,['list']],
  while:[saw=>[saw('list'),pages('Always more?',saw),saw('late')],/RUNTIME_AI_ATTEMPTS_EXHAUSTED/,['list','page','page','page']],
};
const answers={'The list is complete':'pass','The list is empty':'fail','Which size?':'large','Which colour?':'blue','Always more?':true};

const seen={};
const record=(row,value)=>(seen[row]??=[]).push(value);
const stopped={};
let root,result,failures,kpis;
before(async()=>{
  root=await mkdtemp(join(tmpdir(),'step-actions-'));
  let more=2;
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const part of req)body+=part;
    const [,area,row,value]=decodeURIComponent(req.url).split('/');
    if(area==='saw')record(row,value+(body&&' '+body));
    if(area==='v1'){
      const {instruction,evidence:{observationId,mode}}=JSON.parse(JSON.parse(body).messages[1].content);
      const value=answers[instruction]??more-->0;
      const decision=mode==='decide'?{schemaVersion:3,kind:'decision',observationId,value}:{schemaVersion:2,kind:'assertion',observationId,outcome:value};
      return res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({decision})},finish_reason:'stop'}]}));
    }
    res.writeHead(area==='gone'?404:200,{'content-type':'application/json'}).end('{"items":[1,2]}');
  });
  const peers=websocketPeers(server,(peer,req)=>peer.on('message',data=>{record(req.url.slice(1),data);peer.send(data);}));
  await new Promise(ready=>server.listen(0,'127.0.0.1',ready));
  const Order=protobuf.parse(proto).root.lookupType('shop.Order');
  const calls=new grpc.Server();
  calls.addService({Get:{path:'/shop.Orders/Get',requestStream:false,responseStream:false,requestDeserialize:data=>Order.decode(data),
    responseSerialize:order=>Buffer.from(Order.encode(order).finish()),requestSerialize:x=>x,responseDeserialize:x=>x}},
  {Get({request},callback){
    record(request.id==='missing'?'grpc-wrong':'grpc','call '+request.id);
    callback(request.id==='missing'?{code:grpc.status.NOT_FOUND}:null,request);
  }});
  const port=await new Promise((ready,fail)=>calls.bindAsync('127.0.0.1:0',grpc.ServerCredentials.createInsecure(),(error,value)=>error?fail(error):ready(value)));
  const host='127.0.0.1:'+server.address().port,baseURL='http://'+host;
  const rows=Object.entries(actions).flatMap(([name,[right,,wrong]])=>[[name,right],...wrong?[[name+'-wrong',wrong]]:[]]);
  const project=(rows,extra)=>stringify({...extra,baseURL,config:{socket:'ws://'+host,grpc:'grpc://127.0.0.1:'+port},variables:{note:'none'},
    tools:{shop:'./shop.mjs'},plugins:['./store.mjs'],
    execution:rows.map(([scenario])=>({scenario,executor:'http'})),
    scenarios:Object.fromEntries(rows.map(([row,steps])=>[row,{steps:steps(value=>({request:'/saw/'+row+'/'+value}))}]))});
  await writeFile(join(root,'orders.proto'),proto);
  await writeFile(join(root,'shop.mjs'),"export function greet({who}){if(who==='nobody')throw Error('nobody here');return 'Hello-'+who;}");
  await writeFile(join(root,'greet.yaml'),stringify({parameters:{who:{type:'string'}},outputs:['greeting'],steps:[{assert:'"${who}" != "nobody"'},{call:'shop.greet',with:{who:'${who}'},save:'greeting'}]}));
  await writeFile(join(root,'store.mjs'),`export const contributions={steps:{publish:{run({message}){
    if(message==='nothing')throw Error('broker refused '+message);return 'sent-'+message;}}}};`);
  await writeFile(join(root,'actions.yaml'),project(rows,{reporting:[{module:'passfail',criteria:['fail > 0%']}]}));
  await writeFile(join(root,'stops.yaml'),project(Object.entries(stops).map(([name,[steps]])=>[name+'-stop',steps])));
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run',...args,'--trust-tools','--json',
    '--runtime-provider','local','--runtime-model','reader','--runtime-endpoint',baseURL+'/v1'],{cwd:root,timeout:30000}).catch(error=>error);
  try{
    result=await cli('actions.yaml','--output','out');
    failures=JSON.parse(await readFile(join(root,'out/run-summary.json'),'utf8').catch(()=>assert.fail(result.stderr))).failures;
    kpis=(await readFile(join(root,'out/maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    for(const name of Object.keys(stops))stopped[name]=await cli('stops.yaml','--scenario',name+'-stop','--output','out-'+name);
  }finally{
    for(const peer of peers)peer.terminate();
    server.closeAllConnections();
    server.close();
    calls.forceShutdown();
  }
},{timeout:70000});
after(()=>rm(root,{recursive:true,force:true}));

// feature: stepActions/request stepActions/transaction stepActions/if stepActions/repeat stepActions/for-each stepActions/use
// feature: stepActions/websocket stepActions/grpc stepActions/assert stepActions/resetVariables stepActions/ai
// feature: stepActions/call stepActions/plugin stepActions/decide stepActions/switch stepActions/while
test('every control and request step reaches the server as written, and a failing one ends only its user',async t=>{
  for(const [name,[,expected,wrong,reason,before]] of Object.entries(actions))await t.test(name,()=>{
    assert.deepEqual(seen[name],expected);
    assert.ok(!failures.some(({scenario})=>scenario===name));
    if(!wrong)return;
    assert.match(failures.find(({scenario})=>scenario===name+'-wrong')?.reason??'no failure',reason);
    assert.deepEqual(seen[name+'-wrong'],before);
  });
  assert.equal(result.code,3,result.stderr);
  const measured=label=>kpis.filter(row=>row.sample_kind==='transaction'&&row.label===label&&row.outcome==='all').map(({succ,fail})=>[succ,fail]);
  assert.deepEqual([measured('Checkout'),measured('Refund')],[[[1,0]],[[0,1]]]);
});

// feature: stepActions/call stepActions/plugin stepActions/decide stepActions/switch stepActions/while
test('a failed tool, plugin or AI decision ends the run with its reason',async t=>{
  for(const [name,[,message,before]] of Object.entries(stops))await t.test(name,()=>{
    assert.equal(stopped[name].code,1);
    assert.match(stopped[name].stderr,message);
    assert.deepEqual(seen[name+'-stop'],before);
  });
});
