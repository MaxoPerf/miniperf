// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createProvider} from '../dist/journey/provider.js';

async function fixture(t,responder){
  const calls=[];
  const server=createServer(async(req,res)=>{
    let data='';
    for await(const chunk of req)data+=chunk;
    calls.push({path:req.url,headers:req.headers,body:JSON.parse(data)});
    const reply=responder(calls.length,res);
    if(reply===undefined)return;
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({type:'message',stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(reply)}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {calls,options:{provider:'anthropic',endpoint:'http://127.0.0.1:'+server.address().port+'/v1/messages',
    model:'claude-test',apiKey:'private-anthropic-key',signal:new AbortController().signal}};
}
const pngBase64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const evidence={mode:'assert',observationId:'obs1',schemaVersion:2,pngBase64};
const decision={observationId:'obs1',schemaVersion:2,kind:'assertion',outcome:'pass'};

test('anthropic provider sends Messages requests with images and host tools',async t=>{
  const steps=[{click:{css:'#order'}}];
  const lookup={tool:{name:'shop.lookup',args:{id:5}}};
  const {options,calls}=await fixture(t,n=>[lookup,{steps},decision][n-1]);
  const provider=createProvider(options);
  assert.deepEqual(await provider.compile('click #order',{names:['shop.lookup'],call:async()=>({sku:'a'})}),steps);
  assert.deepEqual(await provider.decide('Is it visible?',evidence),decision);
  const {path,headers,body}=calls[2];
  assert.equal(path,'/v1/messages');
  assert.equal(headers['x-api-key'],'private-anthropic-key');
  assert.equal(headers['anthropic-version'],'2023-06-01');
  assert.equal(headers.authorization,undefined);
  assert.equal(body.model,'claude-test');
  assert.ok(body.max_tokens>0&&body.system);
  const [image,text]=body.messages[0].content;
  assert.deepEqual(image.source,{type:'base64',media_type:'image/png',data:pngBase64});
  assert.ok(!text.text.includes(pngBase64));
  assert.ok(!JSON.stringify(body).includes('private-anthropic-key'));
});

test('anthropic provider rejects truncation, refusal, tool blocks and HTTP failures without retry',async t=>{
  const replies=[
    res=>res.end(JSON.stringify({stop_reason:'max_tokens',content:[{type:'text',text:'{"steps":[]}'}]})),
    res=>res.end(JSON.stringify({stop_reason:'tool_use',content:[{type:'tool_use',name:'x',input:{}}]})),
    res=>res.end(JSON.stringify({stop_reason:'refusal',content:[]})),
    res=>{res.writeHead(401);res.end('secret');},
    res=>{res.writeHead(529);res.end('secret');},
  ];
  const {options,calls}=await fixture(t,(n,res)=>{replies[n-1](res);});
  const provider=createProvider(options);
  for(const expected of [/invalid_response/,/invalid_response/,/invalid_response/,/unauthorized/,/rate_limited/])
    await assert.rejects(provider.compile('click'),expected);
  assert.equal(calls.length,5);
});

test('anthropic provider needs a key and model, HTTPS or loopback, and has no streaming',()=>{
  const signal=new AbortController().signal;
  const base={provider:'anthropic',model:'m',apiKey:'k',signal};
  assert.doesNotThrow(()=>createProvider(base));
  assert.throws(()=>createProvider({...base,apiKey:undefined}),/invalid_request/);
  assert.throws(()=>createProvider({...base,model:undefined}),/invalid_request/);
  assert.throws(()=>createProvider({...base,endpoint:'http://remote.example/v1/messages'}),/loopback/);
  assert.throws(()=>createProvider({...base,stream:true}),/unsupported_operation/);
});

test('anthropic provider writes one page script and refuses tools or a page',async t=>{
  const script={scriptEval:{vars:{},code:'window.scrollTo(0, 0)'}};
  const {options,calls}=await fixture(t,n=>({steps:n===1?[script]:[script,script]}));
  const provider=createProvider(options);
  const compile=(...rest)=>provider.compile('JavaScript:\n  Scroll up',...rest);
  assert.deepEqual(await compile(undefined,undefined,['scriptEval']),[script]);
  const {body}=calls[0];
  assert.match(body.system,/exactly one page script/);
  assert.deepEqual(body.messages[0].content.map(part=>part.type),['text']);
  assert.deepEqual(JSON.parse(body.messages[0].content[0].text),{instruction:'JavaScript:\n  Scroll up'});
  await assert.rejects(compile(undefined,undefined,['scriptEval']),/invalid_response/);
  await assert.rejects(compile({names:['a'],call:async()=>1},undefined,['scriptEval']),/invalid_request/);
  await assert.rejects(compile(undefined,{targets:[]},['scriptEval']),/invalid_request/);
  assert.equal(calls.length,2);
});
