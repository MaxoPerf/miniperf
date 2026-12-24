// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { previewProviderRequest, sendProviderRequest } from '../dist/assistant/provider.js';

test('provider request requires approved preview, redacts secrets and streams local completion', async t => {
  const requests = [];
  const server = createServer(async (req,res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    requests.push({url:req.url,headers:req.headers,body:JSON.parse(body)});
    res.writeHead(200,{'content-type':'Text/Event-Stream; charset=utf-8'});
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

// Bug: rejecting a response before iterating its body left the socket open until timeout.
// Fix: cancel rejected bodies even when the server keeps writing.
for (const [status,type,message] of [
  [503,'text/event-stream','Provider returned HTTP 503'],
  [200,'application/json','Provider did not return an event stream'],
  [200,'text/event-stream-extra','Provider did not return an event stream'],
]) {
  test(`provider releases a held ${status} ${type} response before the deadline`,{timeout:5000},async t=>{
    let response,closed;
    // Keep the response reachable so garbage collection cannot release the socket for us.
    const request=globalThis.fetch;
    t.mock.method(globalThis,'fetch',async (...args)=>response=await request(...args));
    const server=createServer((_req,res)=>{
      closed=new Promise(resolve=>res.once('close',resolve));
      res.writeHead(status,{'content-type':type});
      res.write('data: {"choices":[{"delta":{"content":"unexpected"}}]}\n\ndata: [DONE]\n\n');
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>{server.closeAllConnections();server.close();});
    const options={mode:'local',endpoint:'http://127.0.0.1:'+server.address().port,model:'fixture',prompt:'hi'};
    const chunks=[];
    await assert.rejects(sendProviderRequest(options,{approved:true,previewDigest:previewProviderRequest(options).digest,
      timeoutMs:30000,onText:text=>chunks.push(text)}),{message});
    assert.ok(response.bodyUsed,'the rejected body must be cancelled before returning');
    await closed;
    assert.deepEqual(chunks,[]);
  });
}

test('redacts inline secret assignments, not only header-style lines', async () => {
  const { redactProviderText } = await import('../dist/assistant/provider.js');
  for (const [input, secret] of [['login with password=hunter2 now','hunter2'],['{"user":"a","password":"s3cr3t"}','s3cr3t'],['set api_key=sk-abc123 please','sk-abc123'],['token = abc','abc'],["{'client_secret': 'x y z'}",'x y z']]) {
    const out = redactProviderText(input);
    assert.ok(!out.includes(secret), `${input} -> ${out}`); assert.match(out, /\[REDACTED\]/);
  }
  assert.equal(redactProviderText('run the checkout flow'), 'run the checkout flow');
});

test('redaction stays linear on a long single word', async () => {
  const { redactProviderText } = await import('../dist/assistant/provider.js');
  for (const word of ['a'.repeat(65_536), 'a-'.repeat(32_768), 'a.'.repeat(32_768), '"'+'a'.repeat(65_535)]) {
    const began = Date.now(); redactProviderText(word);
    assert.ok(Date.now() - began < 200, 'redaction took too long');
  }
  assert.match(redactProviderText('"my_api_key": "abc"'), /\[REDACTED\]/);
});

test('redaction covers escaped and unterminated quoted values',async()=>{
  const { redactProviderText } = await import('../dist/assistant/provider.js');
  for (const [input, tail] of [['PASSWORD="ab\\"SECRETTAIL" x','SECRETTAIL'],["token='a\\'SECRETTAIL' x",'SECRETTAIL'],['password="open SECRETTAIL','SECRETTAIL'],["secret: 'a b SECRETTAIL",'SECRETTAIL']]) {
    const out = redactProviderText(input);
    assert.ok(!out.includes(tail), `${input} -> ${out}`);
  }
});

test('provider outages fail with a bounded error that never echoes the prompt context or the server body secrets',async t=>{
  const secret='sk-live-outage-secret';
  const options=port=>({mode:'local',endpoint:`http://127.0.0.1:${port}/v1`,model:'m',prompt:'hi',context:'token: '+secret});
  const send=async port=>sendProviderRequest(options(port),{approved:true,previewDigest:previewProviderRequest(options(port)).digest,timeoutMs:3000});
  // Nothing listens: grab a free port and release it.
  const probe=createServer();
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const free=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  await assert.rejects(send(free),error=>{assert.doesNotMatch(String(error.message)+String(error.cause?.message??''),new RegExp(secret));return true;});
  let calls=0;
  const server=createServer((_req,res)=>{calls++;res.writeHead(503,{'content-type':'text/plain'});res.end('overloaded '+secret+' '.repeat(10)+'x'.repeat(100000));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  await assert.rejects(send(server.address().port),error=>{
    assert.match(error.message,/503|unavailable|failed/i);
    assert.ok(error.message.length<2000,'the error is bounded');
    return true;
  });
  assert.equal(calls,1,'an outage is reported once, not retried silently');
  const garbage=createServer((_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: {not json\n\n');});
  await new Promise(resolve=>garbage.listen(0,'127.0.0.1',resolve));t.after(()=>{garbage.closeAllConnections();garbage.close();});
  await assert.rejects(send(garbage.address().port));
});

// Bug: a provider echo could print the selected API key across successive SSE events.
// Fix: authenticated streams withhold a possible credential suffix before publishing text.
test('a provider cannot echo the approved credential into streamed or final output', {timeout:10_000}, async t=>{
  const apiKey='fixture-only-provider-key';
  const event=content=>'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n';
  const safe='The last request failed because the timeout elapsed.';
  const unicode='📘'+'x'.repeat(apiKey.length-2);
  const replies=[[safe+apiKey],[safe+apiKey.slice(0,8),apiKey.slice(8)], [unicode, ' Try again.']];
  let calls=0;
  const server=createServer((req,res)=>{
    assert.equal(req.headers.authorization,'Bearer '+apiKey);
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(replies[calls++].map(event).join('')+'data: [DONE]\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const options={mode:'local',endpoint:'http://127.0.0.1:'+server.address().port,model:'fixture',prompt:'what failed?'};
  const chunks=[];
  const send=()=>sendProviderRequest(options,{approved:true,apiKey,previewDigest:previewProviderRequest(options).digest,
    onText:text=>chunks.push(text)});
  for(let i=0;i<2;i++){
    await assert.rejects(send(),{message:'Provider response contains the credential'});
    assert.ok(safe.startsWith(chunks.join('')));
    chunks.length=0;
  }
  assert.deepEqual(await send(),{text:unicode+' Try again.'});
  assert.equal(chunks.map(part=>Buffer.from(part).toString()).join(''),unicode+' Try again.');
  assert.equal(calls,3);
});

test('assistant declines a credential in the outbound context before printing or dispatching it', async t=>{
  const {runAssistantCommand}=await import('../dist/assistant/cli.js');
  const apiKey='fixture-only-provider-key';
  let calls=0;
  const server=createServer((_req,res)=>{calls++;res.writeHead(401);res.end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const options={mode:'local',endpoint:'http://127.0.0.1:'+server.address().port,model:'fixture',prompt:'hi',context:'copied '+apiKey};
  const digest=previewProviderRequest(options).digest;
  for(const send of [[],['--send','--approve-digest',digest]]){
    const out=[],err=[];
    const code=await runAssistantCommand(['author','--endpoint',options.endpoint,'--model',options.model,
      '--prompt',options.prompt,'--context',options.context,'--api-key-env','FIXTURE_KEY',...send],process.cwd(),
      {env:{FIXTURE_KEY:apiKey},stdout:text=>out.push(text),stderr:text=>err.push(text)});
    assert.equal(code,1);
    assert.deepEqual(out,[]);
    assert.match(err.join(''),/preview contains the selected credential/);
    assert.ok(!err.join('').includes(apiKey));
  }
  await assert.rejects(sendProviderRequest(options,{approved:true,apiKey,previewDigest:digest}),/preview contains the selected credential/);
  assert.equal(calls,0);
});

// Bug: Fetch trims a header even when the preview and response filter compare the raw key.
// Fix: reject malformed keys before an approval preview or an authenticated request.
test('credential whitespace and controls are refused before assistant preview or dispatch', async t=>{
  const {runAssistantCommand}=await import('../dist/assistant/cli.js');
  const key='fixture-only-provider-key';
  const calls=[];
  const server=createServer((req,res)=>{calls.push(req.url);res.writeHead(401);res.end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const endpoint='http://127.0.0.1:'+server.address().port;
  const malformed=[key+'\n',key+' ', ' '+key, key+'\tpart', key+'\u007fpart', key+'\u0085part'];
  for(const adapter of [undefined,'anthropic']){
    const options={adapter,mode:'local',endpoint,model:'fixture',prompt:'hi'};
    const previewDigest=previewProviderRequest(options,key).digest;
    for(const apiKey of malformed){
      const out=[],err=[];
      const code=await runAssistantCommand(['author','--endpoint',endpoint,'--model',options.model,
        '--prompt','copied '+key,'--api-key-env','FIXTURE_KEY',...(adapter?['--provider',adapter]:[])],
        process.cwd(),{env:{FIXTURE_KEY:apiKey},stdout:text=>out.push(text),stderr:text=>err.push(text)});
      assert.equal(code,1);
      assert.deepEqual(out,[]);
      assert.equal(err.join(''),'assistant: Invalid provider credential\n');
      await assert.rejects(sendProviderRequest(options,{approved:true,apiKey,previewDigest}),
        {message:'Invalid provider credential'});
    }
  }
  assert.deepEqual(calls,[]);
});

test('inference plugins also reject credentials that would change on the wire', async ()=>{
  const {previewInference,runInference}=await import('../dist/assistant/inference-plugin.js');
  const input={operation:'author',mode:'local',endpoint:'http://127.0.0.1:1',model:'fixture',prompt:'hi',context:''};
  const selection={id:'fixture:chat',package:'missing-provider',version:'1.0.0'};
  for(const apiKey of ['fixture-key ', 'fixture-key\n']){
    await assert.rejects(previewInference(process.cwd(),selection.package,selection.id,input,apiKey,'FIXTURE_KEY'),
      {code:'invalid_request'});
    await assert.rejects(runInference(process.cwd(),selection,{version:'1.0',...input},{apiKey},()=>{}),
      {code:'invalid_request'});
  }
});
