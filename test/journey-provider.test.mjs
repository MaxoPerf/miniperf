import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createProvider} from '../dist/journey/provider.js';

async function fixture(t, responder) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    calls.push({path:req.url, auth:req.headers.authorization, ...JSON.parse(data)});
    const result = responder(calls.length, res);
    if (result !== undefined) {
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const control = new AbortController();
  const options = {provider:'local', endpoint:'http://127.0.0.1:'+server.address().port+'/v1', model:'native', signal:control.signal};
  return {options,calls,control,server};
}

const pngBase64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const evidence={mode:'assert',observationId:'obs1',schemaVersion:2,elements:[],viewport:{width:1,height:1},pngBase64};
const decision={observationId:'obs1',schemaVersion:2,kind:'assertion',outcome:'pass'};

test('local provider keeps screenshot separate from metadata and returns structured steps and decisions',async t=>{
  const steps=[{click:{css:'#order'}}];
  const {options,calls}=await fixture(t,n=>n===1?{steps}:decision);
  const provider=createProvider({...options,apiKey:'loopback-secret'});
  assert.deepEqual(await provider.compile('click #order'),steps);
  assert.deepEqual(await provider.decide('Is the page visible?',evidence),decision);
  assert.equal(calls[0].path,'/v1/chat/completions');
  assert.equal(calls[0].auth,'Bearer loopback-secret');
  assert.equal(calls[0].model,'native');
  assert.ok(!JSON.stringify(calls[0].messages).includes('loopback-secret'));
  const [text,image]=calls[1].messages.at(-1).content;
  assert.ok(!text.text.includes(pngBase64));
  assert.equal(image.image_url.url,'data:image/png;base64,'+pngBase64);
});

test('rejects invalid provider output, stale decision and rate limit without retries or disclosure',async t=>{
  const {options,calls}=await fixture(t,(n,res)=>{
    if(n===1)return {steps:'secret-output'};
    if(n===2)return {...decision,observationId:'different'};
    res.writeHead(429);res.end('secret-output');
  });
  const provider=createProvider(options);
  await assert.rejects(provider.compile('click'),/invalid_response/);
  await assert.rejects(provider.decide('inspect',evidence),/invalid_response/);
  await assert.rejects(provider.compile('click'),/rate_limited/);
  assert.equal(calls.length,3);
});

test('rejects unsafe endpoint selection and aborts in-flight inference',async t=>{
  const {options,control,server}=await fixture(t,()=>undefined);
  assert.throws(()=>createProvider({...options,endpoint:'https://remote.example/v1'}),/loopback/);
  assert.throws(()=>createProvider({...options,provider:'byo'}),/HTTPS/);
  const received=once(server,'request');
  const pending=createProvider(options).compile('Search');
  await received;
  control.abort();
  await assert.rejects(pending,/cancelled/);
});

test('provider refuses unsupported image delivery before invoking a text-only CLI', async()=>{
  for(const name of ['agy','cursor']){
    const client=createProvider({provider:name,signal:new AbortController().signal});
    await assert.rejects(client.decide('Inspect the cover image',evidence),/unsupported_operation/);
  }
});

test('scoped agent environment, stdin-only requests and cleanup', {skip:process.platform==='win32'}, async t=>{
  const {mkdtemp, writeFile, rm, readdir}=await import('node:fs/promises');
  const {resolve,join}=await import('node:path');
  const root=await mkdtemp(resolve('.provider-agent-'));
  const saved={PATH:process.env.PATH,HOME:process.env.HOME};
  t.after(async()=>{
    Object.assign(process.env,saved);
    delete process.env.JOURNEY_EXTERNAL_VALUE;
    await rm(root,{recursive:true,force:true});
  });
  const script=`#!/usr/bin/env node
    let input=''; for await (const chunk of process.stdin) input+=chunk;
    if (!input.includes('private-task') || process.argv.join(' ').includes('private-task') ||
        process.env.JOURNEY_EXTERNAL_VALUE || !process.argv.includes('--ephemeral') ||
        !process.argv.includes('read-only')) process.exit(1);
    console.log(JSON.stringify({steps:[{click:{css:'#submit'}}]}));
  `;
  await writeFile(join(root,'codex'),script,{mode:0o700});
  process.env.PATH=root+':'+saved.PATH;
  process.env.HOME=root;
  process.env.JOURNEY_EXTERNAL_VALUE='unrelated';
  const client=createProvider({provider:'codex',signal:new AbortController().signal});
  assert.deepEqual(await client.compile('private-task'),[{click:{css:'#submit'}}]);
  assert.deepEqual(await readdir(join(root,'.cache','miniperf','agents')),[]);
});
