// tier: integration
import {test} from 'node:test';
import {startApiRuntimeBridge} from '../dist/journey/api-runtime-bridge.js';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {k6RuntimePlugin} from '../dist/executors/load/k6-runtime-plugin.js';

const binary=process.env.MINIPERF_NATIVE_K6_BINARY;
const native={skip:!binary && 'Requires native k6',timeout:30000};

test('k6 runtime export is deterministic and requires a fixed step list and finite deadline',()=>{
  const module=k6RuntimePlugin(['order.confirm','check-2'],120000);
  assert.equal(module,k6RuntimePlugin(['order.confirm','check-2'],120000));
  for(const ids of [[],Array(1),['a','a'],[''],['a\nb'],['*'],['x'.repeat(129)],[1]]){
    assert.throws(()=>k6RuntimePlugin(ids,1));
  }
  for(const ms of [0,-1,Infinity,NaN,1.5,120001,'1'])assert.throws(()=>k6RuntimePlugin(['a'],ms));
});

async function fixture(t){
  const cwd=await mkdtemp(join(tmpdir(),'k6-runtime-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const token=randomBytes(32).toString('base64url');
  const decisions=[],visits=[];
  const server=createServer(async(req,res)=>{
    if(req.url!=='/evaluate'){
      visits.push(req.url);
      if(req.url==='/json')return res.writeHead(201,{'Content-Type':'Application/Vnd.Book+JSON; charset=UTF-8'}).end('{"title":"Forest"}');
      if(req.url==='/invalid-json')return res.writeHead(201,{'Content-Type':'application/json'}).end('not json');
      if(req.url==='/html')return res.writeHead(201,{'Content-Type':'text/html'}).end('unsupported');
      res.writeHead(201,{'Set-Cookie':'session=test-only; HttpOnly','X-Api-Key':'response-key'});
      if(req.url==='/header')return res.end('{"text":"response\\u002dkey"}');
      if(req.url==='/cookie')return res.end('test-only');
      if(req.url==='/manual-cookie')return res.end('explicit-secret');
      if(req.url==='/auth')return res.end(req.headers.authorization.slice(7));
      if(req.url==='/large')return res.end('é'.repeat(16385));
      if(req.url==='/boundary')return res.end('é'.repeat(16384));
      if(req.url==='/expanded')return res.end('\0'.repeat(32768));
      return res.end('book 🦉');
    }
    const chunks=[];
    for await(const part of req)chunks.push(part);
    const input=JSON.parse(Buffer.concat(chunks));
    decisions.push({input,method:req.method,authorized:req.headers.authorization==='Bearer '+token,cookie:req.headers.cookie});
    if(input.stepId==='timeout')return;
    if(input.stepId==='truncated')return res.writeHead(200,{'Content-Length':64,Connection:'close'}).end('{"outcome":"pass"}');
    if(input.stepId==='redirect')return res.writeHead(307,{Location:'/redirected'}).end();
    res.writeHead(input.stepId==='error'?503:200,{'Content-Type':'application/json'});
    if(input.stepId==='invalid')return res.end('invalid private detail');
    if(input.stepId==='duplicate')return res.end('{"outcome":"fail","outcome":"pass"}');
    if(input.stepId==='extra')return res.end('{"outcome":"pass","error":"private detail"}');
    res.end(JSON.stringify({outcome:input.stepId==='fail'?'fail':'pass'}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const port=String(server.address().port);
  const run=async(step,{iterations=1,vus=1,path='/book',threshold=true,env={}}={})=>{
    visits.length=decisions.length=0;
    const plugin=k6RuntimePlugin(['order.confirm','fail','truncated','redirect','invalid','duplicate','extra','error','timeout'],step==='timeout'?150:3000);
    await writeFile(join(cwd,'runtime.js'),plugin);
    await writeFile(join(cwd,'main.js'),`
import http from 'k6/http';
import {evaluate,runtimeThresholds} from './runtime.js';
export const options={thresholds:${threshold?'runtimeThresholds':'{}'},
  scenarios:{read:{executor:'per-vu-iterations',vus:${vus},iterations:${iterations}}}};
export default function(){
  const target='http://127.0.0.1:${port}';
  const options=${JSON.stringify(path==='/auth'?{headers:{Authorization:'Bearer request-key'}}:
    path==='/manual-cookie'?{headers:{Cookie:'id=explicit-secret; theme=light'}}:{})};
  evaluate(${JSON.stringify(step)},http.get(target+'${path}',options));
  http.get(target+'/next');
}`);
    const args=['run','--quiet','--no-summary','--address','','--no-usage-report','--out','json=points.json','main.js'];
    const result=await promisify(execFile)(binary,args,{cwd,signal:t.signal,env:{
      PATH:process.env.PATH,HOME:cwd,MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token,...env,
    }}).then(out=>({...out,code:0}),error=>error);
    const raw=await readFile(join(cwd,'points.json'),'utf8');
    assert.ok(![plugin,raw,result.stdout,result.stderr].some(text=>text.includes(token)||text.includes('private detail')));
    const points=raw.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(p=>p.type==='Point');
    return {code:result.code,stderr:result.stderr,points};
  };
  return {run,decisions,visits};
}

test('native k6 sends only authorized response evidence and separates internal requests across VUs',native,async t=>{
  const {run,visits,decisions}=await fixture(t);
  const {code,stderr,points}=await run('order.confirm',{vus:2,iterations:2});
  assert.equal(code,0,stderr);
  assert.equal(visits.filter(path=>path==='/next').length,4);
  assert.deepEqual(decisions.map(d=>d.input.vu).sort(),[1,1,2,2]);
  assert.deepEqual(decisions.map(d=>d.input.iteration).sort(),[0,1,2,3]);
  for(const {input,method,authorized,cookie} of decisions){
    assert.equal(method,'POST');
    assert.equal(authorized,true);
    assert.equal(cookie,undefined);
    assert.deepEqual(input,{stepId:'order.confirm',scenario:'read',iteration:input.iteration,vu:input.vu,status:201,body:'book 🦉'});
  }
  const requests=points.filter(p=>p.metric==='http_req_duration');
  assert.equal(requests.length,12);
  assert.equal(requests.filter(p=>p.data.tags.miniperf_internal==='runtime'&&p.data.tags.name==='__miniperf_runtime').length,4);
  assert.deepEqual(points.filter(p=>p.metric==='checks').map(p=>p.data.value),[1,1,1,1]);
});

test('native k6 negative assertions stop dependent traffic, keep other iterations and fail the threshold',native,async t=>{
  const {run,visits,decisions}=await fixture(t);
  const {code,stderr,points}=await run('fail',{iterations:2});
  assert.equal(code,99,stderr);
  assert.equal(decisions.length,2);
  assert.deepEqual(visits,['/book','/book']);
  assert.deepEqual(points.filter(p=>p.metric==='checks').map(p=>p.data.value),[0,0]);
});

test('k6 runtime measures response evidence and escaped payload in UTF-8 bytes',native,async t=>{
  const {run,decisions}=await fixture(t);
  const {code,stderr}=await run('order.confirm',{path:'/boundary'});
  assert.equal(code,0,stderr);
  assert.equal(Buffer.byteLength(decisions[0].input.body),32768);
  for(const path of ['/large','/expanded']){
    assert.equal((await run('order.confirm',{path})).code,108);
    assert.equal(decisions.length,0);
  }
});

test('k6 runtime refuses echoes of credentials before sharing evidence with the bridge',native,async t=>{
  const {run,decisions}=await fixture(t);
  for(const path of ['/header','/cookie','/auth','/manual-cookie']){
    const {code,stderr}=await run('order.confirm',{path});
    assert.equal(code,108,path);
    assert.match(stderr,/Unsafe MiniPerf runtime evidence/);
    assert.doesNotMatch(stderr,/response-key|test-only|request-key/);
    assert.equal(decisions.length,0);
  }
});

test('native k6 aborts on invalid bridge input, redirect, timeout, malformed verdict or unavailable evaluator',native,async t=>{
  const {run,visits,decisions}=await fixture(t);
  for(const [step,options,sent] of [
    ['unknown',{},0],
    ['order.confirm',{env:{MINIPERF_RUNTIME_PORT:'123@localhost'}},0],
    ['order.confirm',{env:{MINIPERF_RUNTIME_TOKEN:''}},0],
    ['order.confirm',{threshold:false},0],
    ['truncated',{},1],['redirect',{},1],['timeout',{},1],['duplicate',{},1],['invalid',{},1],['extra',{},1],['error',{},1],
  ]){
    const {code,stderr}=await run(step,options);
    assert.equal(code,108,step+' '+stderr);
    if(step==='timeout')assert.match(stderr,/MiniPerf runtime bridge timed out/);
    assert.equal(decisions.length,sent,step);
    assert.ok(visits.every(path=>path==='/book'||path==='/large'));
  }
});

test('k6 accepts vendor JSON through the real bridge and blocks unsupported evidence before dispatch',native,async t=>{
  const {run,decisions}=await fixture(t);
  const evidence=[];
  const bridge=await startApiRuntimeBridge({
    steps:[{scenario:'read',stepId:'order.confirm',instruction:'Is this the Forest book?'}],
    maxCalls:1,maxCallsPerUser:1,parallelism:1,allowRuntime:true,signal:t.signal,
    provider:{async decideApi(_,observation){
      evidence.push(observation.response);
      return {schemaVersion:2,kind:'assertion',observationId:observation.observationId,outcome:'pass'};
    }},
  });
  t.after(()=>bridge.close());
  const {code,stderr}=await run('order.confirm',{path:'/json',env:bridge.environment});
  assert.equal(code,0,stderr);
  assert.deepEqual(evidence,[{status:201,body:'{"title":"Forest"}'}]);
  for(const path of ['/html','/invalid-json']){
    const result=await run('order.confirm',{path});
    assert.equal(result.code,108,path);
    assert.equal(decisions.length,0);
  }
});
