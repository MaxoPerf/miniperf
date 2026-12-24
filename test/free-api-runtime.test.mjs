// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {admitFreeApiRuntime,admitFreeRuntime} from '../dist/journey/free-runtime.js';
import {evaluateApiRuntime} from '../dist/journey/api-runtime.js';

const instruction='Check the book is available';
const steps=[{instruction:' '+instruction+' ',scenario:'local-only',stepId:'read'}];
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const evidence=()=>({schemaVersion:2,observationId:randomUUID(),mode:'assert',
  response:{status:200,body:'available'},redacted:false});
async function fixture(t,patch={},reply,onRequest){
  const calls=[],usage=[],token='a'.repeat(43);
  const resetAt=new Date(Date.now()+3600000).toISOString();
  const server=createServer(async(req,res)=>{
    let data='';
    for await(const part of req)data+=part;
    const body=JSON.parse(data);
    calls.push({url:req.url,headers:req.headers,body});
    onRequest?.();
    const result=req.url.endsWith('/admit')?
      {code:'admitted',execution:hash(body),token,expiresAt:new Date(Date.now()+60000).toISOString(),
        remaining:30,freeRemaining:12,resetAt,...patch}:
      req.url.endsWith('/cancel')?{code:'cancelled'}:
      {code:'ok',remaining:29,freeRemaining:11,resetAt,decision:reply??{
        kind:'assertion',schemaVersion:2,observationId:body.observation.observationId,outcome:'pass'}};
    res.end(JSON.stringify(result));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const settings={origin:'http://127.0.0.1:'+server.address().port,onUsage:x=>usage.push(x)};
  return {calls,usage,token,resetAt,settings,open:(count=1)=>admitFreeApiRuntime(steps,count,settings,t.signal)};
}

test('native admission binds only trimmed API assertion hashes and evaluation sends the masked API envelope',async t=>{
  const {calls,usage,token,settings}=await fixture(t);
  const {provider,close}=await admitFreeApiRuntime([...steps,{instruction}],2,settings,t.signal);
  const {body:run,headers}=calls[0];
  assert.deepEqual(run,{nonce:run.nonce,steps:[hash(['api-assert',instruction])]});
  assert.equal(headers.authorization,undefined);
  assert.equal(headers.cookie,undefined);
  const receipt=await evaluateApiRuntime(instruction,{
    status:200,headers:{authorization:'Bearer hidden-header'},
    body:JSON.stringify({book:'available',password:'hidden-password',value:'hidden-header',other:'hidden-secret'}),
  },{provider,allowRuntime:true,budget:{remaining:2},signal:t.signal,secrets:['hidden-secret']});
  assert.equal(receipt.outcome,'passed');
  await Promise.all([close(),close()]);
  assert.deepEqual(calls.map(c=>c.url),['admit','evaluate','cancel'].map(name=>'/v1/miniperf/runtime/'+name));
  const observation={schemaVersion:2,observationId:receipt.observationId,mode:'assert',redacted:true,
    response:{status:200,body:'{"book":"available","other":"[REDACTED]","value":"[REDACTED]"}'}};
  assert.deepEqual(calls[1].body,{run,step:{mode:'api-assert',instruction},observation});
  assert.deepEqual(calls[2].body,{});
  for(const call of calls.slice(1))assert.equal(call.headers.authorization,'Runtime '+hash(run)+'.'+token);
  assert.doesNotMatch(JSON.stringify(calls.map(c=>c.body)),/local-only|hidden-|password|pngBase64/);
  assert.deepEqual(usage.map(r=>[r.remaining,r.freeRemaining]),[[30,12],[29,11]]);
  assert.ok(!JSON.stringify(usage).includes(token));
  await assert.rejects(provider.decideApi(instruction,evidence(),t.signal));
  assert.equal(calls.length,3);
});

test('reject invalid plans and budgets before creating a free session',async t=>{
  const {calls,settings,open}=await fixture(t);
  for(const count of [0,-1,1.5,31,NaN])await assert.rejects(open(count),/30/);
  for(const bad of [[],[...steps,...steps],[{instruction:''}],[{instruction:' '.repeat(5)}],
    [{instruction:'a'.repeat(2001)}],[{instruction:'Bearer PRIVATE'}],[{instruction:'${secret.VALUE}'}]])
    await assert.rejects(admitFreeApiRuntime(bad,1,settings,t.signal),e=>!e.message.includes('PRIVATE'));
  await assert.rejects(admitFreeApiRuntime(steps,1,settings,AbortSignal.abort()));
  assert.deepEqual(calls,[]);
});

// feature: errorCodes/free_exhausted
test('cancel insufficient admissions before returning a provider and offer reset and alternate provider',async t=>{
  for(const patch of [{freeRemaining:1},{remaining:1}]){
    const {open,calls,resetAt}=await fixture(t,patch);
    await assert.rejects(open(2),e=>e.code==='free_exhausted'&&e.message.includes(resetAt)&&/another runtime provider/.test(e.message)&&/--runtime-api-key-env/.test(e.message)&&/Nothing was charged/.test(e.message));
    assert.deepEqual(calls.map(c=>c.url.split('/').at(-1)),['admit','cancel']);
  }
  for(const patch of [{resetAt:'2020-01-01T00:00:00Z'},{expiresAt:'2020-01-01T00:00:00Z'}]){
    const {open,calls}=await fixture(t,patch);
    await assert.rejects(open(),/unavailable/);
    assert.deepEqual(calls.map(c=>c.url.split('/').at(-1)),['admit','cancel']);
  }
});

test('free API and browser grants never interchange evidence or authorize additional attempts',async t=>{
  const {calls,open,settings}=await fixture(t);
  const browser=await admitFreeRuntime({plans:[{steps:[{ai:{action:'assert',instruction}}]}]},settings,t.signal);
  const {provider,close}=await open(2);
  assert.deepEqual(calls[0].body.steps,[hash(['assert',instruction])]);
  await assert.rejects(browser.decide(instruction,evidence()));
  await assert.rejects(provider.decideApi('another',evidence(),t.signal));
  for(const bad of [{observationId:'invalid'},{mode:'api-assert'},{mode:'read'},{pngBase64:'PRIVATE'},
    {response:{...evidence().response,headers:{cookie:'PRIVATE'}}},{response:{status:200,body:'Bearer PRIVATE'}}])
    await assert.rejects(provider.decideApi(instruction,{...evidence(),...bad},t.signal),e=>!e.message.includes('PRIVATE'));
  assert.equal(calls.length,2);
  const first=evidence();
  await provider.decideApi(instruction,first,t.signal);
  await assert.rejects(provider.decideApi(instruction,first,t.signal));
  await provider.decideApi(instruction,evidence(),t.signal);
  await assert.rejects(provider.decideApi(instruction,evidence(),t.signal));
  await Promise.all([browser.close(),close()]);
  assert.equal(calls.filter(c=>c.url.endsWith('/evaluate')).length,2);
});

test('free API decisions require an assertion tied to the current observation',async t=>{
  for(const reply of [{kind:'assertion',outcome:'pass'},{kind:'wait',ms:1}]){
    const {open}=await fixture(t,{}, {schemaVersion:2,observationId:'stale',...reply});
    const {provider,close}=await open();
    await assert.rejects(provider.decideApi(instruction,evidence(),t.signal),/unavailable/);
    await close();
  }
});

test('free API grants returned during cancellation are closed exactly once',async t=>{
  for(const phase of ['request','usage']){
    const controller=new AbortController();
    const abort=()=>controller.abort(Error('cancelled by caller'));
    const {calls,settings}=await fixture(t,{},undefined,phase==='request'?abort:undefined);
    if(phase==='usage')settings.onUsage=abort;
    await assert.rejects(admitFreeApiRuntime(steps,1,settings,controller.signal),/cancelled by caller/);
    assert.deepEqual(calls.map(c=>c.url.split('/').at(-1)),['admit','cancel']);
  }
});
