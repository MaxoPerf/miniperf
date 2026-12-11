import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewHostedIntent, sendHostedIntent } from '../dist/assistant/hosted.js';

test('hosted intent client requires approved scoped request and propagates denial', async () => {
  const request = {origin:'https://managed.example.test',accountId:'acn-123',surface:'load-profile.section',aiSessionId:'550e8400-e29b-41d4-a716-446655440000',text:'ramp to 2',context:{testId:'tst-123'}};
  const preview = previewHostedIntent(request);
  let calls=0;
  const transport = async (url, init) => { calls++; assert.equal(url,'https://managed.example.test/v1/ai-intent/convert'); assert.equal(init.headers['X-Account-Id'],'acn-123'); assert.equal(init.headers.Authorization,'Bearer credential'); assert.deepEqual(JSON.parse(init.body).context,{testId:'tst-123'}); return new Response('',{status:403}); };
  await assert.rejects(sendHostedIntent(request,{approved:false,previewDigest:preview.digest,accessToken:'credential',transport}),/approval/i); assert.equal(calls,0);
  await assert.rejects(sendHostedIntent(request,{approved:true,previewDigest:preview.digest,accessToken:'credential',transport}),/403/); assert.equal(calls,1);
});

test('hosted intent serialization works with an isolated HTTP contract server', async t => {
  const {createServer} = await import('node:http');
  const server = createServer(async (req,res) => {
    let body=''; for await (const chunk of req) body+=chunk;
    assert.equal(req.url,'/v1/ai-intent/convert');
    const parsed=JSON.parse(body); assert.equal(parsed.surface,'load-profile.section');
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({object:{concurrency:2},surface:parsed.surface,warnings:[]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); t.after(()=>new Promise(resolve=>server.close(resolve)));
  const request = {origin:'https://managed.example.test',accountId:'acn-123',surface:'load-profile.section',aiSessionId:'550e8400-e29b-41d4-a716-446655440000',text:'ramp to 2',context:{testId:'tst-123'}};
  const preview=previewHostedIntent(request);
  const transport=(_url,init)=>fetch(`http://127.0.0.1:${server.address().port}/v1/ai-intent/convert`,init);
  const result=await sendHostedIntent(request,{approved:true,previewDigest:preview.digest,accessToken:'credential',transport});
  assert.equal(result.object.concurrency,2);
});
