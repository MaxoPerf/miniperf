// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewHostedIntent, sendHostedIntent } from '../dist/assistant/hosted.js';

test('a hosted intent cannot send its bearer token as prompt text',async()=>{
  // The CLI-only check left the direct send path unguarded. Even an approved
  // digest must fail before transport if the prompt contains the selected key.
  const accessToken='fixture-"quoted"\\key';
  const request={origin:'https://managed.example.test',accountId:'acn-0000000001',surface:'load-profile.section',
    aiSessionId:'550e8400-e29b-41d4-a716-446655440000',text:'copy '+accessToken,context:{testId:'tst-0000000002'}};
  const {digest}=previewHostedIntent(request);
  let calls=0;
  await assert.rejects(sendHostedIntent(request,{approved:true,previewDigest:digest,accessToken,
    transport:async()=>{calls++;return new Response('',{status:403});}}),/Hosted preview contains the selected credential/);
  assert.equal(calls,0);
});

test('hosted intent client requires approved scoped request and propagates denial', async () => {
  const request = {origin:'https://managed.example.test',accountId:'acn-0000000001',surface:'load-profile.section',aiSessionId:'550e8400-e29b-41d4-a716-446655440000',text:'ramp to 2',context:{testId:'tst-0000000002'}};
  const preview = previewHostedIntent(request);
  let calls=0;
  const transport = async (url, init) => { calls++; assert.equal(url,'https://managed.example.test/v1/ai-intent/convert'); assert.equal(init.headers['X-Account-Id'],'acn-0000000001'); assert.equal(init.headers.Authorization,'Bearer credential'); assert.deepEqual(JSON.parse(init.body).context,{testId:'tst-0000000002'}); return new Response('',{status:403}); };
  await assert.rejects(sendHostedIntent(request,{approved:false,previewDigest:preview.digest,accessToken:'credential',transport}),/approval/i); assert.equal(calls,0);
  await assert.rejects(sendHostedIntent(request,{approved:true,previewDigest:preview.digest,accessToken:'credential',transport}),/403/); assert.equal(calls,1);
});

test('hosted intent serialization works with an isolated HTTP contract server', async t => {
  const {createServer} = await import('node:http');
  const server = createServer(async (req,res) => {
    let body=''; for await (const chunk of req) body+=chunk;
    assert.equal(req.url,'/v1/ai-intent/convert');
    const parsed=JSON.parse(body); assert.equal(parsed.surface,'load-profile.section');
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({object:{concurrency:2},surface:parsed.surface,aiSessionId:parsed.aiSessionId,sourceText:{text:parsed.text},warnings:[],usage:{inputTokens:1,outputTokens:2},latencyMs:32}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); t.after(()=>new Promise(resolve=>server.close(resolve)));
  const request = {origin:'https://managed.example.test',accountId:'acn-0000000001',surface:'load-profile.section',aiSessionId:'550e8400-e29b-41d4-a716-446655440000',text:'ramp to 2',context:{testId:'tst-0000000002'}};
  const preview=previewHostedIntent(request);
  const transport=(_url,init)=>fetch(`http://127.0.0.1:${server.address().port}/v1/ai-intent/convert`,init);
  const result=await sendHostedIntent(request,{approved:true,previewDigest:preview.digest,accessToken:'credential',transport});
  assert.equal(result.object.concurrency,2);
});

test('approved authoring validates response identity, allows test-only schedule and rejects a different session',async () => {
  const request = {origin:'https://managed.example.test',accountId:'acn-0000000001',surface:'schedule.cron',aiSessionId:'550e8400-e29b-41d4-a716-446655440000',text:'weekdays at noon',context:{testId:'tst-0000000002'}};
  const {digest}=previewHostedIntent(request);
  const payload = {object:{cron:'0 12 * * 1-5'},surface:request.surface,aiSessionId:'00000000-0000-4000-8000-000000000000',
    sourceText:{text:request.text},warnings:[],usage:{inputTokens:2,outputTokens:4},latencyMs:12};
  await assert.rejects(sendHostedIntent(request,{approved:true,previewDigest:digest,accessToken:'test-token',transport:async()=>Response.json(payload)}),/Invalid hosted intent response/);
  const before = new AbortController(); before.abort();
  let calls=0;
  await assert.rejects(sendHostedIntent(request,{approved:true,previewDigest:digest,accessToken:'test-token',signal:before.signal,
    transport:async()=>{calls++;return Response.json(payload);}}),/interrupted/);
  assert.equal(calls,0);
});
