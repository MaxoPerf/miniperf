// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,delimiter} from 'node:path';
import {createProvider} from '../dist/journey/provider.js';

const signal=new AbortController().signal;
const request={method:'GET',url:'https://example.org/items',status:200,followRedirects:false};
const instruction='Get https://example.org/items and expect status 200';
const steps=[{request}];
const compile=provider=>provider.compile(instruction,undefined,undefined,['request']);

async function chat(t,replies,stream=false){
  const calls=[];
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const part of req)body+=part;
    calls.push(JSON.parse(body));
    const reply=replies.shift();
    const content=typeof reply==='string'?reply:JSON.stringify(reply);
    if(stream){
      res.setHeader('content-type','text/event-stream');
      res.end('data: '+JSON.stringify({choices:[{delta:{content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
    }else res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {calls,provider:createProvider({provider:'local',model:'test',signal,stream,apiKey:'private-key',
    endpoint:'http://127.0.0.1:'+server.address().port+'/v1'})};
}

test('explicit request intent selects only the HTTP schema and dedicated prompt over SSE',async t=>{
  const {provider,calls}=await chat(t,[{steps}],true);
  assert.deepEqual(await compile(provider),steps);
  assert.equal(calls.length,1);
  const {response_format,messages}=calls[0];
  const schema=response_format.json_schema.schema.properties.steps;
  assert.equal(schema.minItems,1);
  assert.equal(schema.maxItems,1);
  assert.deepEqual(schema.items.required,['request']);
  assert.deepEqual(schema.items.properties.request.required.sort(),Object.keys(request).sort());
  assert.deepEqual(JSON.parse(messages[1].content),{instruction});
  assert.match(messages[0].content,/HTTP/);
  assert.match(messages[0].content,/followRedirects/);
  assert.doesNotMatch(JSON.stringify(calls),/assertText|click|private-key/);
});

test('request mode preserves the explicit verb, escaped path and expected status',async t=>{
  const rows=['GET','POST','PUT','DELETE'].map(method=>({...request,method,status:404,url:'http://127.0.0.1:8080/a%20b'}));
  const {provider}=await chat(t,rows.map(request=>({steps:[{request}]})));
  for(const request of rows){
    const text=request.method+' '+request.url+' expecting '+request.status;
    assert.deepEqual(await provider.compile(text,undefined,undefined,['request']),[{request}]);
  }
});

test('rejects changed requests, missing fields, browser actions and extra output',async t=>{
  const replies=[steps,{steps:[]},{steps:[...steps,...steps]},{steps:[{click:{css:'button'}}]},
    {steps,tool:{name:'outside'}},{steps:[{request,go:'https://example.org'}]},
    ...[{method:'DELETE'},{method:'get'},{url:'https://example.org/other'},{url:'https://hidden@example.org/items'},
        {status:201},{status:'200'},{status:undefined},{followRedirects:true},{followRedirects:undefined},
        {headers:{authorization:'hidden'}}].map(change=>({steps:[{request:{...request,...change}}]}))];
  const count=replies.length;
  const {provider,calls}=await chat(t,replies);
  for(let i=0;i<count;i++)await assert.rejects(compile(provider),
    error=>error.code==='invalid_response'&&!error.message.includes('hidden'));
  assert.equal(calls.length,count);
});

test('rejects mixed request compilation and unsafe inputs before contacting the provider',async t=>{
  const {provider,calls}=await chat(t,[]);
  for(const sequence of [['request','click'],['request','request'],['type','request']])
    await assert.rejects(provider.compile(instruction,undefined,undefined,sequence));
  await assert.rejects(provider.compile(instruction,undefined,{targets:[]},['request']),/invalid_request/);
  await assert.rejects(provider.compile(instruction,{names:['lookup'],call:assert.fail},undefined,['request']),/invalid_request/);
  for(const url of ['https://example.org/private-key','https://hidden@example.org/items','https://example.org/?token=hidden'])
    await assert.rejects(provider.compile('GET '+url+' and expect 200',undefined,undefined,['request']),/invalid_request/);
  assert.equal(calls.length,0);
});

test('a provider cannot turn an ordinary browser intent into an HTTP request',async t=>{
  const {provider}=await chat(t,[{steps},{steps}]);
  await assert.rejects(provider.compile(instruction),/invalid_response/);
  await assert.rejects(provider.compile(instruction,undefined,undefined,['click']),/invalid_response/);
});

test('installed agent receives a request-only prompt and the host validates its reply',{skip:process.platform==='win32'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'request-compile-'));
  const {PATH,HOME}=process.env;
  t.after(async()=>{
    process.env.PATH=PATH;
    if(HOME===undefined)delete process.env.HOME;
    else process.env.HOME=HOME;
    await rm(dir,{recursive:true,force:true});
  });
  process.env.PATH=dir+delimiter+PATH;
  process.env.HOME=dir;
  await writeFile(join(dir,'codex'),`#!/usr/bin/env node
let input='';
for await(const chunk of process.stdin)input+=chunk;
if(!input.includes('HTTP')||!input.includes('followRedirects')||input.includes('assertText')||
   !process.argv.includes('features.shell_tool=false'))process.exit(1);
console.log(JSON.stringify(${JSON.stringify({steps})}));
`,{mode:0o700});
  const provider=createProvider({provider:'codex',signal,inheritAgentKey:false});
  assert.deepEqual(await compile(provider),steps);
  await assert.rejects(provider.compile('POST https://example.org/items and expect 201',undefined,undefined,['request']),/invalid_response/);
});

test('duplicate method keys cannot disguise an ambiguous request decision',async t=>{
  const duplicate=JSON.stringify({steps}).replace('"method":"GET"','"method":"DELETE","method":"GET"');
  const {provider}=await chat(t,[duplicate]);
  await assert.rejects(compile(provider));
});
