// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {createProvider} from '../dist/journey/provider.js';

const signal=new AbortController().signal;
const order={id:'c-'+'a'.repeat(64),producer:'checkout',path:'$.order.id',consumer:'receipt',parameter:'orderId',ambiguous:true};
const other={...order,id:'c-'+'b'.repeat(64),path:'$.user.id'};
const user={...other,id:'c-'+'c'.repeat(64),parameter:'userId',ambiguous:false};
const candidates=[order,other,user];

async function chat(t,replies,stream=false){
  const calls=[];
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    calls.push({url:req.url,...JSON.parse(body)});
    const content=JSON.stringify(replies.shift());
    if(stream){
      res.setHeader('content-type','text/event-stream');
      res.end('data: '+JSON.stringify({choices:[{delta:{content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
    }else res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const provider=createProvider({provider:'local',model:'test',signal,stream,apiKey:'private-key',
    endpoint:'http://127.0.0.1:'+server.address().port+'/v1'});
  return {calls,provider};
}

test('correlation sends only the reviewed metadata and constrains the response IDs',async t=>{
  const ids=[order.id,user.id];
  const {provider,calls}=await chat(t,[{ids},{ids:[]}]);
  assert.deepEqual(await provider.selectCorrelation(candidates,signal),ids);
  assert.deepEqual(await provider.selectCorrelation(candidates,signal),[]);
  assert.equal(calls.length,2);
  const {url,messages,response_format,tools}=calls[0];
  assert.equal(url,'/v1/chat/completions');
  assert.equal(tools,undefined);
  assert.deepEqual(JSON.parse(messages[1].content),{candidates});
  assert.match(messages[0].content,/Never invoke tools/);
  assert.doesNotMatch(JSON.stringify(calls),/private-key/);
  assert.deepEqual(response_format.json_schema.schema.properties.ids.items.enum,candidates.map(c=>c.id));
});

test('selection validates a snapshot before yielding to the caller',async t=>{
  const {provider,calls}=await chat(t,[{ids:[order.id]}],true);
  const mutable={...order};
  const pending=provider.selectCorrelation([mutable],signal);
  mutable.id=other.id;
  assert.deepEqual(await pending,[order.id]);
  assert.deepEqual(JSON.parse(calls[0].messages[1].content),{candidates:[order]});
});

test('rejects invented, duplicate, conflicting and tool replies without retry or disclosure',async t=>{
  const replies=[{ids:['c-'+'f'.repeat(64)]},{ids:[order.id,order.id]},{ids:[order.id,other.id]},
    {ids:[order.id],tool:{name:'private-tool',args:{}}},[order.id],{ids:'private-output'}];
  const count=replies.length;
  const {provider,calls}=await chat(t,replies,true);
  for(let i=0;i<count;i++)await assert.rejects(provider.selectCorrelation(candidates,signal),
    e=>/invalid_response/.test(e.message)&&!e.message.includes('private'));
  assert.equal(calls.length,count);
});

test('rejects unsafe metadata before dispatch and never invokes serialization hooks',async t=>{
  const {provider,calls}=await chat(t,[]);
  let touched=false;
  for(const rows of [
    [{...order,value:'private-value'}],[{...order,producer:'private-key'}],[{...order,consumer:'sk-'+'x'.repeat(28)}],[{...order,parameter:'private\ncode'}],
    [{...order,path:'$.id;private()'}],[{...order,id:'private'}],[order,order],
    [{...order,path:'$.user.password'}],[{...order,path:'$.constructor'}],[{...order,parameter:'sessionId'}],
    [{...order,get consumer(){touched=true;return 'receipt';}}],
    Array.from({length:129},(_,i)=>({...order,id:'c-'+i.toString(16).padStart(64,'0')})),
  ])await assert.rejects(provider.selectCorrelation(rows,signal),
    e=>/invalid_request|limit_exceeded/.test(e.message)&&!e.message.includes('private'));
  assert.equal(touched,false);
  assert.deepEqual(await provider.selectCorrelation([],signal),[]);
  await assert.rejects(provider.selectCorrelation(candidates,AbortSignal.abort()),/timeout|cancelled/);
  assert.equal(calls.length,0);
});

test('installed agent uses stdin in restricted mode and returns only a proposal',{skip:process.platform==='win32'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'correlation-'));
  const {PATH,HOME}=process.env;
  t.after(async()=>{
    process.env.PATH=PATH;
    if(HOME===undefined)delete process.env.HOME;
    else process.env.HOME=HOME;
    await rm(dir,{recursive:true,force:true});
  });
  process.env.PATH=dir+delimiter+PATH;
  process.env.HOME=dir;
  await writeFile(join(dir,'claude'),`#!/usr/bin/env node
let input='';
for await(const chunk of process.stdin)input+=chunk;
const args=process.argv.slice(2);
if(!args.includes('--restricted')||!args.includes('--strict-mcp-config')||args[args.indexOf('--tools')+1]!==''||
   !input.includes('Never invoke tools')||input.includes('private-key'))process.exit(1);
const {candidates}=JSON.parse(input.trim().split('\\n').at(-1));
console.log(JSON.stringify({ids:[candidates[0].id]}));
`,{mode:0o700});
  const provider=createProvider({provider:'claude',signal,apiKey:'private-key'});
  assert.deepEqual(await provider.selectCorrelation(candidates,signal),[order.id]);
});

// feature: cliFlags/runtime-budget
test('native API CLI rejects agent streaming before launching k6',{skip:process.platform==='win32'},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'native-agent-stream-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const k6=join(cwd,'k6');
  await writeFile(k6,'#!/bin/sh\n: > "$0.started"\nexit 42\n',{mode:0o700});
  await writeFile(join(cwd,'api.yaml'),`version: 1
execution:
  - executor: http
    scenario: shop
scenarios:
  shop:
    steps:
      - request: {url: 'http://127.0.0.1:1/', status: 200}
      - ai: {mode: runtime, action: assert, instruction: 'Is the shop open?'}
`);
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const run=(...flags)=>spawnSync(process.execPath,[cli,'run','api.yaml','--runtime-provider','codex',
    ...flags,'--runtime-budget','1','--executor','k6','--allow-generated'],{
    cwd,encoding:'utf8',timeout:15000,env:{...process.env,TMPDIR:cwd,MINIPERF_K6_PATH:k6}
  });
  const denied=run('--runtime-stream');
  assert.equal(denied.status,1,denied.stderr);
  assert.equal(existsSync(k6+'.started'),false,denied.stderr);
  assert.match(denied.stderr,/unsupported_operation/);

  // The otherwise identical configuration must reach this exact executable.
  const allowed=run();
  assert.equal(existsSync(k6+'.started'),true,allowed.stderr);
  assert.match(allowed.stderr,/k6 exited 42/);
});

test('AI sees only public canonical header paths and may only select reviewed IDs',async t=>{
  const candidate={...order,path:'header:x-order-id',ambiguous:false};
  const {provider,calls}=await chat(t,[{ids:[candidate.id]}]);
  assert.deepEqual(await provider.selectCorrelation([candidate],signal),[candidate.id]);
  assert.deepEqual(JSON.parse(calls[0].messages[1].content),{candidates:[candidate]});
  for(const path of ['header:Authorization','header:x-session-id','header:x-creden-tial-id','header:X-Order-Id','header:x-order-id=private']){
    await assert.rejects(async()=>provider.selectCorrelation([{...candidate,path}],signal));
  }
  assert.equal(calls.length,1);
});

test('redirect recommendations accept only public Location metadata',async t=>{
  const candidate={...order,path:'location:orderId',ambiguous:false};
  const {provider,calls}=await chat(t,[{ids:[candidate.id]}]);
  assert.deepEqual(await provider.selectCorrelation([candidate],signal),[candidate.id]);
  assert.deepEqual(JSON.parse(calls[0].messages[1].content),{candidates:[candidate]});
  for(const path of ['location:token','location:code','location:csrf','location:/next?ref=hidden','location:orderId=hidden']){
    await assert.rejects(async()=>provider.selectCorrelation([{...candidate,path}],signal));
  }
  assert.equal(calls.length,1);
});

test('AI may recommend named public form and text fields but cannot supply selectors or values',async t=>{
  const choices=[{...order,path:'form:orderId'},{...user,path:'text:customerId'}];
  const ids=choices.map(c=>c.id);
  const {provider,calls}=await chat(t,[{ids}]);
  assert.deepEqual(await provider.selectCorrelation(choices,signal),ids);
  assert.deepEqual(JSON.parse(calls[0].messages[1].content),{candidates:choices});
  for(const path of ['form:token','text:code','form:csrf','form:ref=hidden','text:.*']){
    await assert.rejects(async()=>provider.selectCorrelation([{...order,path}],signal));
  }
  assert.equal(calls.length,1);
});
