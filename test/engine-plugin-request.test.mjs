// tier: e2e
// Request plugins on the request path: transports, request hooks, extractors, checks and plugin steps.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHmac} from 'node:crypto';
import {getEventListeners,once} from 'node:events';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import * as grpc from '@grpc/grpc-js';
import protobuf from 'protobufjs';
import {compileJourney,loadParts,runJourney} from '../dist/journey/api.js';
import {checkProject} from '../dist/journey/engine.js';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {checkedRequest,request} from '../dist/journey/http.js';
import {inspectors} from '../dist/journey/http-transport.js';
import {judgeResponse} from '../dist/journey/judge-step.js';
import {countSteps,parseProject,readProject} from '../dist/journey/project.js';
import {createRequestParts,pluginSteps,protocolRequest} from '../dist/journey/protocols.js';
import {skipSteps} from '../dist/journey/outcomes.js';
import {websocketPeers} from './websocket-server.mjs';

const seen=[];
const routes={
  '/retry':(req,res)=>{res.statusCode=seen.filter(row=>row.path==='/retry').length<2?503:200;res.end('ok');},
  '/same':(req,res)=>{res.writeHead(307,{location:'/landed'});res.end();},
  '/away':(req,res)=>{res.writeHead(302,{location:other+'/landed'});res.end();},
  '/cookies':(req,res)=>{res.writeHead(200,{'set-cookie':['a=1','b=2'],'x-token':'t-1'});res.end('{"id":"i-7"}');},
};
async function listen(){
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    seen.push({path:req.url,method:req.method,headers:req.headers,body:Buffer.concat(chunks),port:server.address().port});
    (routes[req.url]??((_,response)=>response.end('{"id":"i-7","stock":3}')))(req,res);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  server.unref();
  return 'http://127.0.0.1:'+server.address().port;
}
const origin=await listen(),other=await listen();

const redact=text=>text.replaceAll('hunter2-secret','[REDACTED]');
const never=()=>new Promise(()=>{});
const step={user:1,iteration:1,label:'Order'};
const hooks=(...list)=>({step,redact,hooks:list.map((hook,i)=>({name:'h:'+i,hook}))});
const transport=send=>({step,redact,transport:{name:'t:x',transport:{send}}});
const context=(parts,extra={})=>({signal:new AbortController().signal,cookies:new Map(),parts,...extra});
const send=(spec,parts,extra)=>request({url:origin+'/',...spec},context(parts,extra));
const reply=(status=200,body=['{}'],headers={})=>({status,headers,body:body.map(part=>Buffer.from(part))});
const message=text=>error=>{assert.equal(error.message,text);return true;};
async function quiet(spec,parts,expected,extra){
  const before=seen.length;
  await assert.rejects(send(spec,parts,extra),expected);
  assert.equal(seen.length,before,'no request leaves');
}

test('a hook runs after headers and cookies, and signing covers what it changed',async()=>{
  const cookies=new Map([[JSON.stringify([origin,'/','sid']),JSON.stringify({value:'9',expires:null})]]);
  let view,info;
  const changed=new Uint8Array([0,255,1,2]);
  await send({method:'POST',body:'text',headers:{'x-a':'1','content-length':'4'},sign:{secret:'k'}},hooks({
    beforeRequest(req,at){
      view=structuredClone(req);info=at;
      req.url+='signed?v=1';
      req.headers['x-hook']='yes';
      delete req.headers['x-a'];
      req.body=changed;
    },
  }),{cookies});
  assert.equal(view.headers.cookie,'sid=9');
  assert.equal(view.headers['x-a'],'1');
  assert.equal(view.headers['x-signature'],undefined,'signed after the hook');
  assert.equal(view.body,'text');
  assert.deepEqual([info.user,info.iteration,info.label,info.signal.aborted],[1,1,'Order',false]);
  const got=seen.at(-1);
  assert.equal(got.path,'/signed?v=1');
  assert.deepEqual([got.headers['x-hook'],got.headers['x-a'],got.headers['content-length']],['yes',undefined,'4']);
  assert.deepEqual(got.body,Buffer.from(changed));
  assert.equal(got.headers['x-signature'],createHmac('sha256','k').update('POST\n/signed?v=1\n').update(changed).digest('hex'));
});

test('a hook gets a copy of multipart bytes',async()=>{
  await send({method:'POST',multipart:{a:'b'}},hooks({beforeRequest(req){req.body.fill(0,0,2);req.body=req.body.subarray(0,5);}}));
  assert.equal(seen.at(-1).headers['content-length'],'5');
  assert.equal(seen.at(-1).body.length,5);
});

test('a hook cannot change the origin or method, or add a body',async()=>{
  const cannot=message('h:0 beforeRequest() failed: it cannot change the method or add a body.');
  const moved=message('h:0 beforeRequest() failed: it changed the request origin. Set the address in the journey.');
  for(const url of [other+'/','https://127.0.0.1/','nonsense',origin.replace('//','//u:p@')+'/'])
    await quiet({},hooks({beforeRequest(req){req.url=url;}}),moved);
  await quiet({},hooks({beforeRequest(req){req.method='POST';}}),cannot);
  await quiet({},hooks({beforeRequest(req){req.body='x';}}),cannot);
  await quiet({method:'POST'},hooks({beforeRequest(req){req.body='x';}}),cannot);
  await quiet({method:'POST',body:'a'},hooks({beforeRequest(req){req.body={};}}),message('h:0 beforeRequest() failed: it set a request body that is not text or bytes.'));
  for(const value of [1,'a\r\nb: c'])
    await quiet({},hooks({beforeRequest(req){req.headers.x=value;}}),message('h:0 beforeRequest() failed: it set an invalid HTTP header name or value.'));
});

test('a throwing hook is named and masked, and nothing is sent',async()=>{
  await quiet({},hooks({beforeRequest(){throw Error('no key hunter2-secret');}}),message('h:0 beforeRequest() failed: no key [REDACTED]'));
  await quiet({},hooks({beforeRequest(){assert.fail('stale');}}),{name:'AssertionError',message:'h:0 beforeRequest() failed: stale'});
});

test('a hook that ignores its signal ends with the request timeout or the user signal',async()=>{
  const stuck=hooks({beforeRequest:never});
  await quiet({timeout:'100ms'},stuck,{name:'TimeoutError'});
  await quiet({method:'POST',timeout:'100ms'},stuck,{name:'TimeoutError'});
  const cancel=new AbortController();
  setTimeout(()=>cancel.abort(Error('stopped')),20);
  await quiet({},stuck,message('stopped'),{signal:cancel.signal});
  await assert.rejects(send({timeout:'100ms'},hooks({afterResponse:never})),{name:'TimeoutError'});
});

test('hooks run on every attempt and same-origin hop, and never after leaving the origin',async()=>{
  const calls=[];
  const tag=hooks({beforeRequest(req){calls.push(new URL(req.url).pathname);req.headers['x-hook']='secret';}});
  seen.length=0;
  await send({url:origin+'/retry',retry:{attempts:2,delayMs:1,statuses:[503]}},tag);
  assert.deepEqual(calls.splice(0),['/retry','/retry']);
  await send({url:origin+'/same'},tag);
  assert.deepEqual(calls.splice(0),['/same','/landed']);
  seen.length=0;
  await send({url:origin+'/away',sign:{secret:'k'}},tag);
  assert.deepEqual(calls.splice(0),['/away']);
  assert.equal(seen.at(-1).headers['x-hook'],undefined);
  // A follow-up to another origin starts outside them.
  await send({},tag,{scopedHeadersOnly:true});
  assert.deepEqual(calls,[]);
});

test('a hook cannot turn a retried GET into a write',async()=>{
  seen.length=0;
  let attempt=0;
  await assert.rejects(send({url:origin+'/retry',retry:{attempts:2,delayMs:1,statuses:[503]}},
    hooks({beforeRequest(req){if(++attempt===2)req.method='POST';}})),message('h:0 beforeRequest() failed: it cannot change the method or add a body.'));
  assert.deepEqual(seen.map(row=>row.method),['GET']);
});

test('afterResponse changes what extraction and checks see',async()=>{
  const result=await send({url:origin+'/cookies',extract:{id:'$.id',added:{header:'x-added'},first:{cookie:'a'}},
    assert:{subject:'headers',contains:['set-cookie: a=1','set-cookie: b=2']}},
  hooks({afterResponse(res){assert.equal(res.status,200);res.body='{"id":"changed"}';res.headers['x-added']=res.headers['x-token'];}}));
  assert.deepEqual(result.extracted,{id:'changed',added:'t-1',first:'1'});
  assert.equal(result.body,'{"id":"changed"}');
  await assert.rejects(send({},hooks({afterResponse(){throw Error('bad hunter2-secret');}})),
    {message:'h:0 afterResponse() failed: bad [REDACTED]',status:200});
  await assert.rejects(send({},hooks({afterResponse(res){res.body=1;}})),/^Error: h:0 afterResponse\(\) failed: afterResponse must keep/);
});

test('evidence masks the headers and body that a hook changed',async()=>{
  let evidence;
  await checkedRequest({url:origin+'/',method:'POST',json:{password:'authored-pass'}},
    context(hooks({beforeRequest(req){req.headers['x-k']='hook-header';req.body='{"token":"hook-token"}';}})),
    undefined,undefined,data=>{evidence=data;});
  assert.ok(evidence.secrets.includes('hook-header'));
  assert.ok(evidence.secrets.includes('hook-token'));
  assert.ok(!evidence.secrets.includes('authored-pass'),'never sent');
});

test('a plugin transport sends the composed request and the host decodes and follows',async()=>{
  const calls=[];
  const result=await send({url:'http://shop.test/a',method:'POST',body:'hi',followRedirects:true},transport(async req=>{
    calls.push(req);
    return calls.length===1?reply(303,[],{location:'/b'}):
      {status:200,headers:{'content-encoding':'gzip'},body:[gzipSync('{"ok":1}')]};
  }));
  assert.equal(result.body,'{"ok":1}');
  assert.deepEqual(calls.map(call=>[call.url,call.method,call.body,call.headers['content-length'],call.signal.aborted]),
    [['http://shop.test/a','POST','hi','2',false],['http://shop.test/b','GET',undefined,undefined,false]]);
});

test('an unknown delivery of a plugin write is uncertain and sent once, notSent is a plain failure',async()=>{
  const uncertain={name:'UncertainError'};
  for(const [method,thrown,expected] of [
    ['POST',Error('reset'),uncertain],
    ['DELETE',Object.assign(Error('reset'),{notSent:'yes'}),uncertain],
    ['POST',Object.assign(Error('down hunter2-secret'),{notSent:true}),{name:'Error',message:'t:x send() failed: down [REDACTED]'}],
    ['GET',Error('reset'),{name:'Error',message:'t:x send() failed: reset'}],
  ]){
    let calls=0;
    await assert.rejects(send({method},transport(async()=>{calls++;throw thrown;})),expected,method);
    assert.equal(calls,1);
  }
  await assert.rejects(send({method:'POST'},transport(async()=>{throw Error('reset hunter2-secret');})),
    {name:'UncertainError',message:/^HTTP delivery uncertain\..* t:x send\(\) failed.*: reset \[REDACTED\]$/});
});

test('a transport that ignores its signal ends with the timeout, and a late response is released',async()=>{
  let released=0;
  const slow=transport(async()=>{await sleep(200);return {...reply(),discard(){released++;}};});
  await assert.rejects(send({timeout:'50ms'},slow),{name:'TimeoutError'});
  await assert.rejects(send({method:'POST',timeout:'50ms'},slow),{name:'UncertainError'});
  await sleep(250);
  assert.equal(released,2);
});

test('the size limit and the timeout hold for any body a plugin returns',async()=>{
  let released=0;
  const answer=body=>transport(async()=>({status:200,headers:{},body,discard(){released++;}}));
  const endless=size=>({async *[Symbol.asyncIterator](){for(;;)yield new Uint8Array(size);}});
  await assert.rejects(send({},answer(endless(1024)),{maxResponseBytes:4096}),/exceeded the configured byte limit/);
  await assert.rejects(send({timeout:'100ms'},answer(endless(0))),{name:'TimeoutError'});
  await assert.rejects(send({method:'HEAD',timeout:'100ms'},answer(endless(8))),{name:'TimeoutError'});
  const stuck={[Symbol.asyncIterator]:()=>({next:never})};
  await assert.rejects(send({timeout:'100ms'},answer(stuck)),{name:'TimeoutError'});
  await sleep(10);
  assert.equal(released,4);
  await assert.rejects(send({},answer(['text']),{maxResponseBytes:1}),message('t:x send() failed: t:x returned a body chunk that is not bytes'));
  const broken={async *[Symbol.asyncIterator](){throw Error('cut hunter2-secret');}};
  await assert.rejects(send({},answer(broken)),message('t:x send() failed: cut [REDACTED]'));
});

test('an invalid transport response is refused',async()=>{
  for(const response of [undefined,{},{status:'200',headers:{},body:[]},{status:200,body:[]},{status:200,headers:{}}])
    await assert.rejects(send({},transport(async()=>response)),message('t:x send() failed: t:x returned an invalid response'));
});

// Real parts, loaded from a project file as a run loads them.
const burst=`const log=globalThis.pluginLog;
const never=()=>new Promise(()=>{});
export const contributions={
  transports:{t:{
    schema:{type:'object',properties:{key:{type:'string'},mode:{type:'string'}}},
    create(options,context){
      log.push(['create t',options,context.scenario]);
      if(options.mode==='throw')throw Error('bad key '+options.key);
      if(options.mode==='hang')return never();
      if(options.mode==='nothing')return {};
      return {send:async()=>({status:201,headers:{},body:[]}),close(){log.push(['close t']);if(options.mode==='stuck')return never();}};
    },
  }},
  requestHooks:{h:{create(options){
    log.push(['create h',options]);
    if(options.mode==='throw')throw Error('bad key '+options.key);
    return {close(){log.push(['close h']);}};
  }}},
  extractors:{e:{
    schema:{type:'object',properties:{field:{type:'string'}}},
    extract(response,{field,mode}){
      log.push(['extract',field,response.url]);
      if(mode==='throw')throw Error('no '+response.body);
      if(mode==='promise')return Promise.reject(Error('late'));
      return JSON.parse(response.body)[field??'id'];
    },
  }},
  checks:{c:{
    schema:{type:'object',properties:{min:{type:'number'}}},
    check(response,{min=1,mode}){
      log.push(['check',min]);
      if(mode==='throw')throw Error('check hunter2-secret');
      if(mode==='promise')return Promise.resolve(true);
      if(mode==='false')return false;
      return JSON.parse(response.body).stock>=min||'only '+JSON.parse(response.body).stock+' hunter2-secret';
    },
  }},
  steps:{
    publish:{
      schema:{type:'object',properties:{topic:{type:'string'},message:{type:'string'},mode:{type:'string'}}},
      async run(options,context){
        log.push(['run',options,context.user,context.iteration,context.label,context.scenario]);
        if(options.mode==='hang')return never();
        if(options.mode==='throw')throw Error('broker refused '+options.message);
        if(options.mode==='assert'){const error=Error('wrong '+options.message);error.name='AssertionError';throw error;}
        return 'receipt '+options.message;
      },
      close(){log.push(['close publish']);},
    },
    idle:{run(){},close(){log.push(['close idle']);return never();}},
  },
};
`;
function folder(t,files){
  const root=mkdtempSync(join(tmpdir(),'engine-request-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const [name,text] of Object.entries(files)){
    mkdirSync(dirname(join(root,name)),{recursive:true});
    writeFileSync(join(root,name),text);
  }
  return root;
}
const journey=(steps='    - request: {url: http://127.0.0.1/}',scenario='')=>`plugins: [./plugins/burst.mjs]
execution:
- scenario: buy
  executor: http
scenarios:
  buy:${scenario}
    steps:
${steps}
`;
async function loaded(t,secrets={}){
  const log=globalThis.pluginLog=[];
  const root=folder(t,{'buy.yaml':journey(),'plugins/burst.mjs':burst});
  const {parts}=await loadParts(readProject(join(root,'buy.yaml')),{trustTools:true,secrets});
  return {parts,log};
}
const path='scenarios.buy.steps[0].request';
const pluginsOf=parts=>({step,redact,inspect:inspectors(parts,path,redact)});

test('extractors and checks read the response, with options checked once for a fixed row',async t=>{
  const {parts,log}=await loaded(t);
  const spec={url:origin+'/',extract:{order:{plugin:'burst:e',with:{field:'id'}}},assert:[{status:200},{plugin:'burst:c',with:{min:2}}]};
  const marked=[];
  const {parseRequest}=await import('../dist/journey/http.js');
  const parsed=parseRequest(spec),inspect=pluginsOf(parts);
  let checks=0;
  const counted={...parts,options:(...args)=>{checks++;return parts.options(...args);}};
  const once=pluginsOf(counted);
  for(let i=0;i<3;i++)assert.deepEqual((await request(parsed,context(once))).extracted,{order:'i-7'});
  assert.equal(checks,2);
  await request(spec,context(inspect,{onSensitive:(value,explicit)=>marked.push([value,explicit])}));
  assert.deepEqual(marked,[]);
  await request({...spec,extract:{token:{plugin:'burst:e'}}},context(inspect,{onSensitive:(value,explicit)=>marked.push([value,explicit])}));
  await request({...spec,extract:{order:{plugin:'burst:e',sensitive:true}}},context(inspect,{onSensitive:(value,explicit)=>marked.push([value,explicit])}));
  assert.deepEqual(marked,[['i-7',false],['i-7',true]]);
  assert.ok(log.some(row=>row[0]==='extract'&&row[2]===origin+'/'));
});

test('extractor and check failures name the plugin and are masked',async t=>{
  const {parts}=await loaded(t);
  const inspect=pluginsOf(parts);
  const at=key=>' at '+path+'.'+key;
  const check=extra=>send({assert:[{plugin:'burst:c',with:extra}]},inspect);
  const extract=extra=>send({extract:{order:{plugin:'burst:e',with:extra}}},inspect);
  await assert.rejects(check({min:5}),{name:'AssertionError',message:'HTTP assertion failed: burst:c: only 3 [REDACTED]',status:200});
  await assert.rejects(check({mode:'throw'}),message('burst:c check() failed'+at('assert[0]')+': check [REDACTED]'));
  await assert.rejects(check({mode:'promise'}),message('burst:c check() failed'+at('assert[0]')+': it must return a value, not a promise.'));
  await assert.rejects(check({mode:'false'}),message('burst:c check() failed'+at('assert[0]')+': it must return true or a reason.'));
  await assert.rejects(extract({field:'absent'}),{name:'AssertionError',message:'HTTP assertion failed: missing extraction for order'});
  await assert.rejects(extract({mode:'promise'}),message('burst:e extract() failed'+at('extract.order')+': it must return a value, not a promise.'));
  await assert.rejects(extract({mode:'throw'}),/^Error: burst:e extract\(\) failed at \S+\.extract\.order: no \{/);
  await assert.rejects(extract({field:7}),message('Invalid options for burst:e at '+path+'.extract.order (buy.yaml:8): /field must be string'));
  await assert.rejects(check({min:'2'}),/Invalid options for burst:c at scenarios\.buy\.steps\[0\]\.request\.assert\[0\]/);
  await assert.rejects(send({assert:{plugin:'burst:gone'}},inspect),/^Error: Unknown check "burst:gone" at scenarios\.buy\.steps\[0\]\.request\.assert /);
});

test('a plugin row without its loaded part never passes',async()=>{
  await assert.rejects(send({assert:[{plugin:'burst:in-stock'}]}),message('Plugin check burst:in-stock is not available here'));
  await assert.rejects(send({extract:{a:{plugin:'burst:e'}}}),message('Plugin extractor burst:e is not available here'));
  await assert.rejects(judgeResponse({assert:[{plugin:'burst:in-stock'}]},{},{status:200,headers:{},body:'{}'},{redact}),
    {name:'AssertionError',message:/Plugin check burst:in-stock is not available here/});
  await assert.rejects(send({'extract-jsonpath':{a:{plugin:'burst:e'}}}),/Invalid HTTP request at extract-jsonpath/);
});

test('extractors and checks work on WebSocket steps',async t=>{
  const {parts}=await loaded(t);
  const server=createServer();
  websocketPeers(server,socket=>socket.on('message',()=>socket.send('{"id":"w-1","stock":1}')));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const run=min=>protocolRequest('websocket',{url:'ws://127.0.0.1:'+server.address().port,send:'x',
    extract:{order:{plugin:'burst:e'}},assert:{plugin:'burst:c',with:{min}}},
  {root:'.',headers:{},signal:new AbortController().signal,cookies:new Map(),
    parts:{inspect:inspectors(parts,'scenarios.buy.steps[0].websocket',redact)}});
  // The body is the list of messages.
  await assert.rejects(run(1),{name:'AssertionError',message:/^WebSocket assertion failed: burst:c: /,responseCode:'1000'});
  const ok=await protocolRequest('websocket',{url:'ws://127.0.0.1:'+server.address().port,send:'x',assert:{plugin:'burst:c',with:{mode:'promise'}}},
    {root:'.',headers:{},signal:new AbortController().signal,cookies:new Map()}).catch(error=>error.message);
  assert.equal(ok,'Plugin check burst:c is not available here');
});

const rowContext={signal:new AbortController().signal,runId:'r',scenario:'buy',partition:{index:0,count:1}};

test('one transport and hook per row get resolved options and are closed once',async t=>{
  const {parts,log}=await loaded(t,{KEY:'hunter2-secret'});
  const made=await createRequestParts(parts,{transport:{plugin:'burst:t',with:{key:'${secret.KEY}'}},
    requestHooks:[{plugin:'burst:h'}]},rowContext,1000);
  assert.deepEqual(log,[['create t',{key:'hunter2-secret'},'buy'],['create h',{}]]);
  assert.equal((await send({},{...made,step,redact})).status,201);
  await Promise.all([made.close(),made.close()]);
  assert.deepEqual(log.slice(2),[['close t'],['close h']]);
  const empty=await createRequestParts(parts,{},rowContext,1000);
  assert.deepEqual(Object.keys(empty),['close']);
});

test('a failing or stuck create names the plugin, masks secrets and closes what exists',async t=>{
  const {parts,log}=await loaded(t,{KEY:'hunter2-secret'});
  const make=(scenario,signal)=>createRequestParts(parts,scenario,{...rowContext,...(signal&&{signal})},100);
  const hook={plugin:'burst:h',with:{mode:'throw',key:'${secret.KEY}'}};
  await assert.rejects(make({transport:{plugin:'burst:t'},requestHooks:[hook]}),message('burst:h create failed at scenarios.buy.requestHooks[0] (scenarios.buy.requestHooks[0]): bad key [REDACTED]'));
  assert.deepEqual(log.at(-1),['close t']);
  await assert.rejects(make({transport:{plugin:'burst:t',with:{mode:'throw',key:'${secret.KEY}'}}}),
    message('burst:t create failed at scenarios.buy.transport (scenarios.buy.transport): bad key [REDACTED]'));
  await assert.rejects(make({transport:{plugin:'burst:t',with:{mode:'nothing'}}}),/it returned no usable transport/);
  await assert.rejects(make({transport:{plugin:'burst:t',with:{mode:'hang'}}}),message('Plugin burst:t create() did not finish within 100 ms at scenarios.buy.transport (scenarios.buy.transport)'));
  const cancel=new AbortController();
  setTimeout(()=>cancel.abort(Error('stopped')),10);
  await assert.rejects(make({transport:{plugin:'burst:t',with:{mode:'hang'}}},cancel.signal),message('stopped'));
  const stuck=await make({transport:{plugin:'burst:t',with:{mode:'stuck'}}});
  await assert.rejects(stuck.close(),/^Error: burst:t close\(\) failed at scenarios\.buy\.transport \(scenarios\.buy\.transport\): Plugin burst:t close\(\) did not finish within 100 ms$/);
});

const stepAt=' at scenarios.buy.steps[0]';
function stepRun(parts,sensitive=[]){
  const marked=[];
  const steps=pluginSteps(parts,{runId:'r',partition:{index:0,count:1}},100);
  const call=(extra={})=>({scenario:'buy',path:'scenarios.buy.steps[0]',user:2,iteration:3,label:'Publish',
    signal:new AbortController().signal,
    resolve:value=>JSON.parse(JSON.stringify(value??null).replaceAll('${order}',extra.order??'o-1'))??undefined,
    vars:{contains:value=>sensitive.some(secret=>JSON.stringify(value).includes(secret)),mark:value=>marked.push(value),redact},...extra});
  return {steps,call,marked};
}

test('a plugin step resolves its options per use and closes its type once',async t=>{
  const {parts,log}=await loaded(t);
  const {steps,call,marked}=stepRun(parts,['o-2']);
  const authored={plugin:'burst:publish',with:{topic:'orders',message:'${order}'}};
  assert.equal(await steps.run(authored,call()),'receipt o-1');
  assert.equal(await steps.run(authored,call({order:'o-2'})),'receipt o-2');
  assert.deepEqual(log[0],['run',{topic:'orders',message:'o-1'},2,3,'Publish','buy']);
  assert.deepEqual(marked,['receipt o-2'],'a result made from a secret is masked');
  await assert.rejects(steps.run({plugin:'burst:publish',with:{topic:7}},call()),
    message('Invalid options for burst:publish at scenarios.buy.steps[0] (buy.yaml:8): /topic must be string'));
  await Promise.all([steps.close(),steps.close()]);
  assert.equal(log.filter(row=>row[0]==='close publish').length,1);
  assert.equal(log.some(row=>row[0]==='close idle'),false,'unused types stay closed');
});

test('finished requests, WebSocket steps and plugin steps leave nothing on the signal of the user',async t=>{
  const server=createServer();
  websocketPeers(server,socket=>socket.on('message',()=>socket.send('{}')));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const run=new AbortController(),any=t.mock.method(AbortSignal,'any');
  const ctx={signal:run.signal,cookies:new Map(),headers:{},root:'.',vars:{contains:()=>false,mark(){},redact:text=>text}};
  const steps=pluginSteps({get:()=>({run:()=>1}),options:()=>({}),mask:text=>text},{runId:'r'},1000);
  for(let i=0;i<3;i++){
    await checkedRequest({url:origin+'/'},ctx);
    await protocolRequest('websocket',{url:'ws://127.0.0.1:'+server.address().port,send:'hi'},ctx);
    await steps.run({plugin:'a:b'},{...ctx,scenario:'s',path:'p',user:1,iteration:1,label:'x',resolve:value=>value});
  }
  assert.equal(getEventListeners(run.signal,'abort').length,0);
  assert.equal(any.mock.callCount(),0);
});

test('a plugin step fails like a tool call, masked and bounded',async t=>{
  const {parts}=await loaded(t);
  const {steps,call}=stepRun(parts);
  const run=(mode,extra={},at={})=>steps.run({plugin:'burst:publish',with:{mode,message:'hunter2-secret'},...extra},call(at));
  await assert.rejects(run('throw'),message('burst:publish run() failed'+stepAt+': broker refused [REDACTED]'));
  await assert.rejects(run('assert'),{name:'AssertionError',message:'burst:publish run() failed'+stepAt+': wrong [REDACTED]'});
  await assert.rejects(run('hang',{timeout:'50ms'}),{name:'TimeoutError',uncertain:true,
    message:'burst:publish run() did not finish within 50 ms'+stepAt});
  const cancel=new AbortController();
  setTimeout(()=>cancel.abort(),10);
  await assert.rejects(run('hang',{},{signal:cancel.signal}),{name:'UncertainError'});
  await steps.run({plugin:'burst:idle'},call());
  await assert.rejects(steps.close(),/^Error: burst:idle close\(\) failed at \S+: Plugin burst:idle close\(\) did not finish/);
});

const parsed=yaml=>parseProject(yaml,join(tmpdir(),'buy.yaml'));

test('plugin steps parse in both spellings, nested in groups',()=>{
  const bundle=parsed(journey(`    - transaction: pay
      steps:
      - if: env.A == "1"
        then:
        - {plugin: "burst:publish", label: Publish, with: {keep-this: 1}, save: receipt, sensitive: true, timeout: 10s, hooks: {}}
    - {PLUGIN: "burst:publish"}`.replace('PLUGIN','plugin'),'\n    request-hooks: [{plugin: "burst:h"}]'));
  const kinds=[];
  assert.equal(countSteps(bundle.plans[0].steps,(row,kind)=>kinds.push(kind)),2);
  assert.ok(kinds.includes('plugin'));
  assert.deepEqual(bundle.plans[0].steps[0].steps[0].then[0].with,{'keep-this':1});
});

test('a skipped plugin step is recorded as a step',async()=>{
  const rows=[];
  await skipSteps([{plugin:'burst:publish'}],'',async(kind,position)=>{rows.push([kind,position]);});
  assert.deepEqual(rows,[['step','1']]);
});

test('a plugin step refuses unknown options and a judge step refuses plugin checks',()=>{
  assert.throws(()=>parsed(journey('    - {plugin: "burst:publish", headers: {a: b}}')),/unsupported option headers/);
  assert.throws(()=>parsed(journey('    - {plugin: "burst:publish", timeout: soon}')),/timeout/);
  assert.throws(()=>parsed(journey('    - {plugin: 7}')),/plugin requires a PLUGIN_ID:NAME/);
  assert.throws(()=>parsed(journey('    - {plugin: "burst:publish", request: {url: "http://a.test/"}}')),/request conflicts with plugin/);
  assert.throws(()=>parsed(journey(`    - request:
        url: http://127.0.0.1/
        judge: {rubric: fine}
        assert: [{status: 200}, {plugin: "burst:in-stock"}]`)),
  message('Plugin checks do not work on a judge step. Move burst:in-stock to a request step (buy.yaml:8).'));
});

test('a plugin step comes from a flow file, compiles offline and is refused where it cannot run',async t=>{
  const root=folder(t,{'buy.yaml':journey('    - {use: flows/pay.yaml}'),
    'flows/pay.yaml':'steps: [{plugin: "burst:publish", with: {topic: a}}]\n','plugins/burst.mjs':'throw Error("imported");'});
  const file=join(root,'buy.yaml');
  assert.equal(readProject(file).plans[0].steps[0].plugin,'burst:publish');
  const signal=AbortSignal.timeout(20000);
  await compileJourney(file,{signal,preview:true});
  await assert.rejects(compileJourney(file,{signal,live:true,allowGenerated:true,sharePage:true}),/Live compilation cannot use engine plugins \(burst:publish/);
  for(const driver of ['k6','jmeter'])
    assert.throws(()=>parsed(journey('    - {plugin: "burst:publish"}').replace('executor: http',`executor: http\n  driver: ${driver}`)),
      /Engine plugins need the built-in engine/);
  assert.throws(()=>apiNativePlan(journey()),message('Cannot export a journey that uses engine plugins.'));
});

// Whole journeys through the engine.

const wired=`import {request} from 'node:http';
import {appendFileSync} from 'node:fs';
const note=(...row)=>{globalThis.pluginLog?.push(row);if(process.env.PLUGIN_LOG)appendFileSync(process.env.PLUGIN_LOG,row.join(' ')+'\\n');};
export const contributions={
  transports:{wire:{create({key='plain'},context){
    note('create wire',context.scenario);
    return {
      send:({url,method,headers,body,signal})=>new Promise((resolve,reject)=>{
        const out=request(url,{method,headers:{...headers,'x-transport':key},signal},
          res=>resolve({status:res.statusCode,headers:res.headers,body:res,discard(){res.destroy();}}));
        out.on('error',reject);
        out.end(body);
      }),
      close(){note('close wire');},
    };
  }}},
  requestHooks:{stamp:{create({fail}){
    if(fail)throw Error('cannot sign with '+fail);
    note('create stamp');
    const timer=setInterval(()=>{},1000);
    return {
      beforeRequest(req,{user,iteration,label}){req.headers['x-stamp']=user+':'+iteration+':'+label;},
      close(){clearInterval(timer);note('close stamp');},
    };
  }}},
  extractors:{id:{extract:(response,{field='id'})=>response.body.match('"'+field+'":"([^"]+)"')?.[1]}},
  checks:{has:{check:(response,{want})=>response.body.includes(want)||'no '+want}},
  steps:(()=>{
    let socket;
    return {publish:{
      async run({message,fail}){
        const {createServer}=await import('node:net');
        socket??=createServer().listen(0,'127.0.0.1');
        note('run publish',message);
        if(fail)throw Error('broker refused '+message);
        return 'r-'+message;
      },
      close(){socket?.close();note('close publish');},
    }};
  })(),
};
`;
async function echo(t){
  const hits=[];
  const server=createServer(async(req,res)=>{
    for await(const _ of req);
    hits.push({path:req.url,headers:req.headers});
    if(req.url==='/never')return;
    res.statusCode=req.url==='/fail'?500:200;
    res.end(JSON.stringify({id:req.url.split('/').at(-1),token:'tok-private-9'}));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  return {hits,url:'http://127.0.0.1:'+server.address().port,server};
}
const every=(url,extra='')=>`plugins: [./plugins/all.mjs]
execution:
- {scenario: buy, executor: http, concurrency: 2, iterations: 3}
scenarios:
  buy:
    transport: {plugin: "all:wire", with: {key: "\${secret.KEY}"}}
    requestHooks: [{plugin: "all:stamp"}]
    steps:
    - label: Order
      request:
        url: ${url}/order/\${user.id}-\${iteration.id}
        extract:
          order: {plugin: "all:id"}
          token: {plugin: "all:id", with: {field: token}}
        assert: [{status: 200}, {plugin: "all:has", with: {want: "\${user.id}-\${iteration.id}"}}]
    - {plugin: "all:publish", label: Publish, with: {message: "\${order}"}, save: receipt}
    - {label: Receipt, request: {url: "${url}/receipt/\${receipt}", headers: {authorization: "\${token}"}}}
${extra}`;
const files=directory=>readdirSync(directory,{recursive:true,withFileTypes:true})
  .filter(entry=>entry.isFile()).map(entry=>readFileSync(join(entry.parentPath,entry.name),'utf8')).join('\n');
const closed=(log,name)=>log.filter(row=>row[0]===name).length;

// integration feature: scenarioKeys/transport scenarioKeys/requestHooks stepActions/plugin
test('a journey uses every request part for 2 users and 3 iterations, and samples agree with the server',async t=>{
  const site=await echo(t);
  const root=folder(t,{'buy.yaml':every(site.url),'plugins/all.mjs':wired});
  const log=globalThis.pluginLog=[],samples=[];
  const report=await runJourney(join(root,'buy.yaml'),{directory:join(root,'out'),trustTools:true,
    secrets:{KEY:'hunter2-secret'},sample:sample=>samples.push(sample)});
  assert.deepEqual([report.completed,report.failed],[6,0]);
  const expected=[1,2].flatMap(user=>[1,2,3].flatMap(i=>['/order/'+user+'-'+i,'/receipt/r-'+user+'-'+i]));
  assert.deepEqual(site.hits.map(hit=>hit.path).sort(),expected.sort());
  for(const hit of site.hits){
    const [,user,i]=hit.path.match(/(\d)-(\d)$/);
    assert.equal(hit.headers['x-transport'],'hunter2-secret');
    assert.equal(hit.headers['x-stamp'],user+':'+i+':'+(hit.path.startsWith('/order')?'Order':'Receipt'));
  }
  const passed=kind=>samples.filter(row=>row.sampleKind===kind&&row.outcome==='passed').length;
  assert.deepEqual([passed('request'),passed('step'),passed('transaction'),samples.length],[12,18,6,36]);
  for(const name of ['create wire','create stamp','close wire','close stamp','close publish'])assert.equal(closed(log,name),1,name);
  assert.equal(closed(log,'run publish'),6);
  assert.doesNotMatch(files(join(root,'out')),/hunter2-secret|tok-private-9/);
});

test('failures of parts keep secrets out of errors and result files',async t=>{
  const site=await echo(t);
  const root=folder(t,{'buy.yaml':every(site.url).replace('"all:stamp"}','"all:stamp", with: {fail: "${secret.KEY}"}}'),'plugins/all.mjs':wired});
  const log=globalThis.pluginLog=[];
  const run=()=>runJourney(join(root,'buy.yaml'),{directory:join(root,'out'),trustTools:true,secrets:{KEY:'hunter2-secret'}});
  await assert.rejects(run(),message('all:stamp create failed at scenarios.buy.requestHooks[0] (buy.yaml:7): cannot sign with [REDACTED]'));
  assert.equal(site.hits.length,0);
  assert.equal(closed(log,'close wire'),1);
  writeFileSync(join(root,'buy.yaml'),every(site.url).replace('message: "${order}"','message: "${token}", fail: true'));
  rmSync(join(root,'out'),{recursive:true,force:true});
  log.length=0;
  await assert.rejects(run(),error=>/all:publish run\(\) failed at [^:]+ \([^)]+\): broker refused \[REDACTED\]/.test(error.message));
  assert.doesNotMatch(files(join(root,'out')),/tok-private-9|hunter2-secret/);
  for(const name of ['close wire','close stamp','close publish'])assert.equal(closed(log,name),1,name);
});

test('each part is closed once and the process exits by itself after a passing, failing and cancelled run',{timeout:60000},async t=>{
  const site=await echo(t);
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const journeyFor=path=>every(site.url,path?'    - request: {url: "'+site.url+path+'"}\n':'')
    .replace('with: {key: "${secret.KEY}"}','with: {key: k}').replace('concurrency: 2, iterations: 3','concurrency: 1, iterations: 1');
  for(const [mode,path,code] of [['pass','',0],['fail','/fail',1],['cancel','/never']]){
    const root=folder(t,{'buy.yaml':journeyFor(path),'plugins/all.mjs':wired}),log=join(root,'log');
    let child;
    const done=new Promise(resolve=>{
      const started=Date.now();
      child=execFile(process.execPath,[cli,'run',join(root,'buy.yaml'),'--trust-tools','--output',join(root,'out')],
        {env:{...process.env,PLUGIN_LOG:log},timeout:20000},(_,stdout,stderr)=>resolve({text:stdout+stderr,ms:Date.now()-started}));
    });
    if(mode==='cancel'){
      while(!site.hits.some(hit=>hit.path==='/never'))await sleep(20);
      child.kill('SIGINT');
    }
    const {text,ms}=await done;
    t.diagnostic(mode+' exit '+child.exitCode+' after '+ms+' ms');
    assert.equal(child.signalCode,null,mode+' '+text);
    if(code===undefined)assert.notEqual(child.exitCode,0,text);
    else assert.equal(child.exitCode,code,mode+' '+text);
    assert.doesNotMatch(text,/left work running|tok-private-9/,mode);
    assert.ok(existsSync(log),mode+' '+text);
    const rows=readFileSync(log,'utf8').split('\n');
    for(const name of ['close wire','close stamp','close publish'])
      assert.equal(rows.filter(row=>row===name).length,1,mode+' '+name+'\n'+text);
  }
});

test('an HTTP runtime follow-up goes through the transport and hooks',async t=>{
  const site=await echo(t);
  const root=folder(t,{'plugins/all.mjs':wired,'buy.yaml':`plugins: [./plugins/all.mjs]
execution:
- {scenario: buy, executor: http}
scenarios:
  buy:
    transport: {plugin: "all:wire"}
    requestHooks: [{plugin: "all:stamp"}]
    steps:
    - request: {url: "${site.url}/first"}
    - label: Open
      ai: {mode: runtime, action: act, instruction: Open the next item, allow: {origins: ["${site.url}"], calls: 1}}
`});
  await runJourney(join(root,'buy.yaml'),{directory:join(root,'out'),trustTools:true,runtimeProvider:{supportsVision:false,
    async decideApi(_,{observationId}){return {schemaVersion:2,kind:'request',observationId,method:'GET',url:site.url+'/next'};}}});
  assert.deepEqual(site.hits.map(hit=>[hit.path,hit.headers['x-transport'],hit.headers['x-stamp']]),
    [['/first','plain','1:1:Step 1'],['/next','plain','1:1:Open']]);
});

test('extractors and checks work on WebSocket and gRPC steps of a journey',async t=>{
  const site=await echo(t);
  const sockets=createServer();
  const clients=websocketPeers(sockets,socket=>socket.on('message',()=>socket.send('{"id":"w-1"}')));
  await new Promise(done=>sockets.listen(0,'127.0.0.1',done));
  t.after(()=>{for(const socket of clients)socket.terminate();sockets.close();});
  const proto='syntax = "proto3"; package shop; message Id { string id = 1; } service Orders { rpc Get (Id) returns (Id); }';
  const Id=protobuf.parse(proto).root.lookupType('shop.Id');
  const rpc=new grpc.Server();
  const codec=value=>Buffer.from(Id.encode(value).finish());
  rpc.addService({Get:{path:'/shop.Orders/Get',requestStream:false,responseStream:false,requestSerialize:codec,
    responseSerialize:codec,requestDeserialize:data=>Id.toObject(Id.decode(data)),responseDeserialize:x=>x}},
  {Get:(call,done)=>done(null,{id:'g-'+call.request.id})});
  const port=await new Promise((done,fail)=>rpc.bindAsync('127.0.0.1:0',grpc.ServerCredentials.createInsecure(),
    (error,value)=>error?fail(error):done(value)));
  t.after(()=>rpc.forceShutdown());
  const yaml=want=>`plugins: [./plugins/all.mjs]
execution:
- {scenario: buy, executor: http}
scenarios:
  buy:
    steps:
    - websocket:
        url: ws://127.0.0.1:${sockets.address().port}
        send: x
        extract: {socket: {plugin: "all:id"}}
        assert: {plugin: "all:has", with: {want: w-1}}
    - grpc:
        url: grpc://127.0.0.1:${port}
        proto: orders.proto
        method: shop.Orders/Get
        message: {id: "\${socket}"}
        extract: {call: {plugin: "all:id"}}
        assert: {plugin: "all:has", with: {want: ${want}}}
    - request: {url: "${site.url}/saved/\${call}"}
`;
  const root=folder(t,{'buy.yaml':yaml('g-w-1'),'orders.proto':proto,'plugins/all.mjs':wired});
  const run=()=>runJourney(join(root,'buy.yaml'),{directory:join(root,'out'),trustTools:true});
  await run();
  assert.deepEqual(site.hits.map(hit=>hit.path),['/saved/g-w-1']);
  writeFileSync(join(root,'buy.yaml'),yaml('absent'));
  rmSync(join(root,'out'),{recursive:true,force:true});
  await assert.rejects(run(),/gRPC assertion failed: all:has: no absent/);
});

test('a journey with request plugins records no failed exchanges',()=>{
  const eligible=yaml=>checkProject(parsed(yaml),{workers:1,trustTools:true,evaluator:false}).journeyEvidenceEligible;
  const plain='    - request: {url: "http://a.test/"}';
  assert.equal(eligible(journey(plain).replace(/plugins:.*\n/,'')),true);
  for(const yaml of [journey(plain,'\n    transport: {plugin: "burst:t"}'),journey(plain,'\n    requestHooks: [{plugin: "burst:h"}]'),
    journey(plain+'\n    - {plugin: "burst:publish"}'),
    journey('    - request: {url: "http://a.test/", assert: {plugin: "burst:c"}}')])
    assert.equal(eligible(yaml),false,yaml);
});
