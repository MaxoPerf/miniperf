// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {freeRuntimeAllowance} from '../dist/index.js';

const available=()=>({code:'available',freeRemaining:47,remaining:30,resetAt:new Date(Date.now()+3600000).toISOString()});
async function endpoint(t,respond){
  const calls=[];
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const part of req)body+=part;
    calls.push({url:req.url,method:req.method,headers:req.headers,body});
    res.setHeader('content-type','application/json');
    respond(res,calls.length);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {origin:'http://127.0.0.1:'+server.address().port,calls};
}

test('allowance is a fresh anonymous GET with no admission, evidence or credentials',async t=>{
  const replies=[available(),{...available(),freeRemaining:1},
    {...available(),code:'exhausted',freeRemaining:0},
    // The session cap may be reached while decisions remain.
    {...available(),code:'exhausted',freeRemaining:7}];
  const {origin,calls}=await endpoint(t,(res,n)=>res.end(JSON.stringify(replies[n-1])));
  for(const reply of replies)assert.deepEqual(await freeRuntimeAllowance({origin}),reply);
  assert.equal(calls.length,replies.length);
  for(const call of calls){
    assert.equal(call.url,'/v1/miniperf/runtime/allowance');
    assert.equal(call.method,'GET');
    assert.equal(call.body,'');
    assert.match(call.headers['cache-control'],/no-cache|no-store/);
    for(const name of ['cookie','authorization','x-account-id'])assert.ok(!(name in call.headers));
  }
});

test('fields added to the allowance reply are ignored and never surfaced',async t=>{
  const {origin}=await endpoint(t,res=>res.end(JSON.stringify({...available(),tier:'beta',token:'PRIVATE'})));
  const value=await freeRuntimeAllowance({origin});
  assert.ok(!JSON.stringify(value).includes('PRIVATE'));
  assert.deepEqual(Object.keys(value).sort(),['code','freeRemaining','remaining','resetAt']);
});

test('a spent soft allowance is exhaustion even while the server hard cap stays open',async t=>{
  const reply={...available(),freeRemaining:0};
  const {origin}=await endpoint(t,res=>res.end(JSON.stringify(reply)));
  assert.deepEqual(await freeRuntimeAllowance({origin}),{...reply,code:'exhausted'});
});

test('reject malformed, stale, contradictory or overlong allowance replies without printing their contents',async t=>{
  const good=available();
  const bodies=[
    ...[{code:'admitted'},{code:'exhausted',freeRemaining:-1},
      {freeRemaining:1.5},{freeRemaining:'5'},{freeRemaining:Number.MAX_SAFE_INTEGER+1},{freeRemaining:undefined},
      {remaining:29},{remaining:'30'},{resetAt:'2020-01-02T00:00:00.000Z'},
      {resetAt:'2099-02-31T00:00:00Z'},{resetAt:'2099-03-01T00:00:00+01:00'},
      {resetAt:'2099-01-01T00:00:00'}].map(patch=>JSON.stringify({...good,...patch})),
    '{"code":"PRIVATE",',JSON.stringify(good).replace('{','{"co\\u0064e":"exhausted",'),
    JSON.stringify(good)+' '.repeat(8192),
  ];
  const {origin,calls}=await endpoint(t,(res,n)=>res.end(bodies[n-1]));
  for(const index of bodies.keys())
    await assert.rejects(freeRuntimeAllowance({origin}),e=>/unavailable/.test(e.message)&&!e.message.includes('PRIVATE'),'body '+index);
  assert.equal(calls.length,bodies.length);
});

test('rejects unsafe origins, redirects and non-200 responses without retrying',async t=>{
  const statuses=[307,204,206,429,503];
  const {origin,calls}=await endpoint(t,(res,n)=>{
    res.writeHead(statuses[n-1]??200,{location:'/other'}).end(JSON.stringify(available()));
  });
  for(const address of ['http://example.org',origin+'/public',origin.replace('http://','http://name:password@')])
    await assert.rejects(freeRuntimeAllowance({origin:address}),/HTTPS/);
  assert.equal(calls.length,0);
  for(const status of statuses)await assert.rejects(freeRuntimeAllowance({origin}),/unavailable/,String(status));
  assert.equal(calls.length,statuses.length);
  assert.ok(calls.every(call=>call.url.endsWith('/allowance')));
});

test('cancellation and the SDK deadline stop a stalled allowance response', {timeout:5000}, async t=>{
  const caller=new AbortController(),expired=new AbortController();
  const {origin,calls}=await endpoint(t,(res,n)=>{
    res.write('{');
    if(n===1)caller.abort(Error('caller stopped'));
    else expired.abort();
  });
  await assert.rejects(freeRuntimeAllowance({origin,signal:caller.signal}),/caller stopped/);
  await assert.rejects(freeRuntimeAllowance({origin,signal:caller.signal}),/caller stopped/);
  assert.equal(calls.length,1);
  const deadline=t.mock.method(AbortSignal,'timeout',()=>expired.signal);
  await assert.rejects(freeRuntimeAllowance({origin,signal:t.signal}),/unavailable/);
  assert.equal(deadline.mock.calls[0].arguments[0],10000);
  assert.equal(calls.length,2);
});
