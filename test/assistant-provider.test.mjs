import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { previewProviderRequest, sendProviderRequest } from '../dist/assistant/provider.js';

test('provider request requires approved preview, redacts secrets and streams local completion', async t => {
  const requests = [];
  const server = createServer(async (req,res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    requests.push({url:req.url,headers:req.headers,body:JSON.parse(body)});
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write('data: {"choices":[{"delta":{"content":"hello "}}]}\n\n');
    res.end('data: {"choices":[{"delta":{"content":"world"}}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); t.after(()=>new Promise(resolve=>server.close(resolve)));
  const options = {mode:'local', endpoint:`http://127.0.0.1:${server.address().port}/v1`,model:'local-model',prompt:'Explain p95',context:'token: super-secret\nURL https://user:pw@example.test/a?token=key'};
  const preview = previewProviderRequest(options);
  assert.doesNotMatch(JSON.stringify(preview),/super-secret|user:pw|token=key/);
  await assert.rejects(sendProviderRequest(options,{approved:false,previewDigest:preview.digest}),/approval/i);
  assert.equal(requests.length,0);
  const chunks = []; const result = await sendProviderRequest(options,{approved:true,previewDigest:preview.digest,onText:t=>chunks.push(t)});
  assert.equal(result.text,'hello world'); assert.deepEqual(chunks,['hello ','world']);
  assert.equal(requests[0].url,'/v1/chat/completions');
  assert.equal(requests[0].body.stream,true);
  assert.doesNotMatch(JSON.stringify(requests),/super-secret|user:pw|token=key/);
});

test('rejects stale provider approval, unsupported hosted mode and unsafe local endpoints', async () => {
  const options = {mode:'local',endpoint:'http://127.0.0.1:1234/v1',model:'m',prompt:'safe'};
  const preview = previewProviderRequest(options);
  await assert.rejects(sendProviderRequest({...options,prompt:'different'},{approved:true,previewDigest:preview.digest}),/preview/i);
  assert.throws(()=>previewProviderRequest({...options,endpoint:'http://example.test/v1'}),/loopback/i);
  assert.throws(()=>previewProviderRequest({...options,mode:'hosted'}),/unavailable/i);
});

test('provider request respects cancellation and never accepts a truncated stream', async t => {
  const server=createServer((_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); t.after(()=>new Promise(resolve=>server.close(resolve)));
  const options={mode:'local',endpoint:`http://127.0.0.1:${server.address().port}/v1`,model:'m',prompt:'hi'};
  const preview=previewProviderRequest(options);
  await assert.rejects(sendProviderRequest(options,{approved:true,previewDigest:preview.digest}),/without completion/);
  const controller=new AbortController(); controller.abort();
  await assert.rejects(sendProviderRequest(options,{approved:true,previewDigest:preview.digest,signal:controller.signal}));
});

test('provider deadline releases a stalled stream and DONE stops delivery even on an open connection',{timeout:10000},async t=>{
  const closed=[];
  const server=createServer((req,res)=>{
    closed.push(new Promise(resolve=>res.once('close',resolve)));
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write('data: {"choices":[{"delta":{"content":"approved"}}]}\n\n');
    if(closed.length===2)res.write('data: [DONE]\n\ndata: {"choices":[{"delta":{"content":"late"}}]}\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const options={mode:'local',endpoint:'http://127.0.0.1:'+server.address().port,model:'fixture',prompt:'hi'};
  const chunks=[];
  const send=()=>sendProviderRequest(options,{approved:true,previewDigest:previewProviderRequest(options).digest,
    timeoutMs:1500,onText:text=>chunks.push(text)});
  await assert.rejects(send(),error=>['TimeoutError','AbortError'].includes(error.name));
  assert.deepEqual(chunks,['approved']);
  await closed[0];
  assert.deepEqual(await send(),{text:'approved'});
  await closed[1];
  assert.equal(closed.length,2);
  assert.deepEqual(chunks,['approved','approved']);
});
