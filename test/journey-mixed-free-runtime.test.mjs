// tier: integration
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {admitFreeRuntime} from '../dist/journey/free-runtime.js';
import {evaluateApiRuntime} from '../dist/journey/api-runtime.js';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const instruction='Check stock\nAvailable?';
const assertion={ai:{action:'assert',directives:['Check stock'],instruction:'Available?'}};
const browser={executor:'browser',steps:[assertion]};
const http={executor:'http',steps:[{if:'ready',then:[{transaction:'local-only',steps:[
  {repeat:2,steps:[{request:{url:'https://private.example'}},assertion]},
]}],else:[assertion]}]};
const api=()=>({schemaVersion:2,mode:'assert',observationId:randomUUID(),redacted:false,
  response:{status:200,body:'available'}});
const frame=()=>({mode:'assert',observationId:randomUUID()});

async function fixture(t,remaining=30){
  const calls=[],usage=[];
  const resetAt=new Date(Date.now()+3600000).toISOString();
  const server=createServer(async(req,res)=>{
    let data='';
    for await(const part of req)data+=part;
    const body=JSON.parse(data);
    const operation=req.url.split('/').at(-1);
    calls.push({operation,body,authorization:req.headers.authorization});
    if(operation==='admit')return res.end(JSON.stringify({code:'admitted',execution:hash(body),
      token:'b'.repeat(43),expiresAt:resetAt,remaining,freeRemaining:12,resetAt}));
    if(operation==='cancel')return res.end('{"code":"cancelled"}');
    res.end(JSON.stringify({code:'ok',remaining:--remaining,freeRemaining:13-calls.length,resetAt,
      decision:{kind:'assertion',schemaVersion:2,observationId:body.observation.observationId,outcome:'pass'}}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const settings={origin:'http://127.0.0.1:'+server.address().port,onUsage:x=>usage.push(x)};
  return {calls,usage,settings,open:(...plans)=>admitFreeRuntime({plans},settings,t.signal)};
}

test('mixed journeys admit one distinct hash per mode and share usage and closure',async t=>{
  const {calls,usage,open}=await fixture(t);
  const session=await open(http,browser);
  const run=calls[0].body;
  assert.deepEqual(run,{nonce:run.nonce,steps:[hash(['api-assert',instruction]),hash(['assert',instruction])]});
  const receipt=await evaluateApiRuntime(instruction,{
    status:200,headers:{authorization:'Bearer private-header'},
    body:JSON.stringify({name:'Atlas',password:'private-field',other:'private-header'}),
  },{provider:session,signal:t.signal,budget:{remaining:1},allowRuntime:true});
  assert.equal(receipt.outcome,'passed');
  const screenshot=frame();
  assert.equal((await session.decide(instruction,screenshot,t.signal)).outcome,'pass');
  await Promise.all([session.close(),session.close()]);
  assert.deepEqual(calls.map(c=>c.operation),['admit','evaluate','evaluate','cancel']);
  assert.deepEqual(calls[1].body,{run,step:{mode:'api-assert',instruction},observation:{
    schemaVersion:2,observationId:receipt.observationId,mode:'assert',redacted:true,
    response:{status:200,body:'{"name":"Atlas","other":"[REDACTED]"}'}}});
  assert.deepEqual(calls[2].body,{run,step:{mode:'assert',instruction},observation:{observationId:screenshot.observationId}});
  assert.equal(calls[0].authorization,undefined);
  for(const call of calls.slice(1))assert.equal(call.authorization,'Runtime '+hash(run)+'.'+'b'.repeat(43));
  assert.deepEqual(usage.map(u=>[u.remaining,u.freeRemaining]),[[30,12],[29,11],[28,10]]);
  assert.doesNotMatch(JSON.stringify(calls),/private-|local-only|private\.example/);
});

test('one shared admission rejects cross-mode evidence, duplicates and extra concurrent calls',async t=>{
  const {calls,open}=await fixture(t,2);
  const session=await open(browser,http);
  await assert.rejects(session.decide(instruction,api(),t.signal));
  await assert.rejects(session.decide(instruction,{...frame(),mode:'api-assert'},t.signal));
  for(const invalid of [frame(),{...api(),pngBase64:'PRIVATE'},{...api(),response:{status:200,body:'Bearer PRIVATE'}}])
    await assert.rejects(session.decideApi(instruction,invalid,t.signal));
  const evidence=api();
  await assert.rejects(session.decideApi('Different',evidence,t.signal));
  assert.equal(calls.length,1);
  const results=await Promise.allSettled([
    session.decideApi(instruction,evidence,t.signal),
    session.decideApi(instruction,evidence,t.signal),
    session.decide(instruction,frame(),t.signal),
    session.decideApi(instruction,api(),t.signal),
  ]);
  assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected','fulfilled','rejected']);
  await session.close();
  assert.equal(calls.filter(c=>c.operation==='evaluate').length,2);
});

test('API runtime has assertion-only permission and cannot borrow a browser grant',async t=>{
  const {calls,open}=await fixture(t);
  for(const change of [{action:'read'},{input:'private'},{tools:['shop.get']},{instruction:'Bearer PRIVATE'},
    {instruction:'${secret.ACCOUNT}'}]){
    await assert.rejects(open(browser,{executor:'http',steps:[{ai:{...assertion.ai,...change}}]}));
  }
  assert.equal(calls.length,0);
  const browserOnly=await open(browser);
  await assert.rejects(browserOnly.decideApi(instruction,api(),t.signal));
  await browserOnly.close();
  const apiOnly=await open(http);
  await assert.rejects(apiOnly.decide(instruction,frame(),t.signal));
  await apiOnly.close();
  assert.deepEqual(calls.map(c=>c.operation),['admit','cancel','admit','cancel']);
});

test('one local runJourney uses a single free session for a real Chrome page and HTTP response',{
  skip:!process.env.MINIPERF_TEST_CHROME||process.platform!=='linux',timeout:60000,
},async t=>{
  const {runJourney}=await import('../dist/journey/api.js');
  const {calls,settings}=await fixture(t);
  const root=await mkdtemp(join(tmpdir(),'mixed-free-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const site=createServer((req,res)=>{
    if(req.url==='/stock')return res.writeHead(200,{'content-type':'application/json'})
      .end(JSON.stringify({available:true,token:'private-value'}));
    res.writeHead(200,{'content-type':'text/html'}).end('<p>Available</p>');
  });
  site.listen(0,'127.0.0.1');
  await once(site,'listening');
  t.after(()=>{site.closeAllConnections();site.close();});
  const origin='http://127.0.0.1:'+site.address().port;
  const file=join(root,'shop.yaml');
  await writeFile(file,`version: 1
execution:
  - {executor: http, scenario: inventory}
  - {executor: browser, scenario: shelf}
scenarios:
  inventory:
    steps:
      - request: {url: "${origin}/stock", status: 200}
      - ai: {mode: runtime, action: assert, instruction: "Available?"}
  shelf:
    steps:
      - go: "${origin}/"
      - ai: {mode: runtime, action: assert, instruction: "Available?"}
`);
  const result=await runJourney(file,{directory:join(root,'results'),signal:t.signal,freeRuntime:settings});
  assert.equal(result.failed,0);
  assert.equal(result.completed,2);
  assert.deepEqual(calls.map(c=>c.operation),['admit','evaluate','evaluate','cancel']);
  assert.deepEqual(calls[0].body.steps,[hash(['api-assert','Available?']),hash(['assert','Available?'])]);
  const observations=Object.fromEntries(calls.slice(1,3).map(({body})=>[body.step.mode,body.observation]));
  assert.deepEqual(observations['api-assert'].response,{status:200,body:'{"available":true}'});
  assert.equal(observations['api-assert'].redacted,true);
  assert.equal(observations['api-assert'].pngBase64,undefined);
  assert.ok(observations.assert.pngBase64.length>0);
  assert.equal(observations.assert.response,undefined);
  assert.doesNotMatch(JSON.stringify(calls),/private-value/);
});
