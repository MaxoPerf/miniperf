import {test,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {cloudSessionProviders,mapVendorFailure} from '../dist/journey/session-providers-cloud.js';
import {SessionError} from '../dist/journey/session-provider.js';

// TASK-1973 SUBTASK-02: every vendor HTTP call is mocked; the credential below is a planted placeholder.
const SECRET='planted-placeholder-secret';
const env={CLOUD_KEY:`someuser:${SECRET}`,BB_KEY:`${SECRET}:proj-1`};
const signal=()=>new AbortController().signal;
const realFetch=globalThis.fetch;
afterEach(()=>{globalThis.fetch=realFetch;});
function mock(handler){const calls=[];globalThis.fetch=async(url,init)=>{calls.push({url:String(url),init});return handler(String(url),init,calls.length);};return calls;}
const json=(status,body={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const providers=Object.fromEntries(cloudSessionProviders(env).map(p=>[p.id,p]));
const ids=['browserstack','lambdatest','browserbase','saucelabs'];
const req=id=>({browser:id==='saucelabs'?'chrome':'chromium',credentialsRef:id==='browserbase'?'env:BB_KEY':'env:CLOUD_KEY',capabilities:{os:id==='browserbase'?'linux':'windows'}});
const okFor=(url,init)=>{
  if(url.includes('browserbase.com')&&init?.method==='POST'&&url.endsWith('/v1/sessions')) return json(200,{id:'bb-1',connectUrl:'wss://connect.browserbase.com/?sessionId=bb-1'});
  if(url.includes('plan.json')) return json(200,{parallel_sessions_running:0,parallel_sessions_max_allowed:5});
  if(url.includes('concurrency')) return json(200,{concurrency:{organization:{allowed:{vms:5},current:{vms:0}}}});
  return json(200,{});
};

test('U1 each vendor registers with a real named matrix and correct protocols',()=>{
  assert.deepEqual(Object.keys(providers).sort(),[...ids].sort());
  for(const id of ids){
    const c=providers[id].capabilities();
    assert.equal(providers[id].kind,'third-party');
    assert.ok(c.browsers.length>0);
  }
  assert.ok(providers.browserstack.capabilities().browsers.includes('firefox'));
  assert.deepEqual(providers.browserbase.capabilities().protocols,{playwright:true,cdp:true,webdriver:false});
  assert.deepEqual(providers.saucelabs.capabilities().protocols,{playwright:false,cdp:false,webdriver:true});
  for(const id of ['browserstack','lambdatest']) assert.deepEqual(providers[id].capabilities().protocols,{playwright:true,cdp:true,webdriver:true});
});

test('U2 request outside the matrix is capability-unsupported with no network call',async()=>{
  for(const id of ids){
    const calls=mock(okFor);
    await assert.rejects(providers[id].launch({...req(id),capabilities:{os:'solaris'}},signal()),
      e=>e instanceof SessionError&&e.code==='capability-unsupported'&&/Supported os: .*(windows|linux)/.test(e.message));
    await assert.rejects(providers[id].launch({...req(id),capabilities:{device:'pixel-8'}},signal()),
      e=>e.code==='capability-unsupported'&&/device farm|desktop/.test(e.message));
    assert.equal(calls.length,0,id);
  }
});

for(const [num,status,code] of [['U3',401,'auth-failed'],['U3',403,'auth-failed'],['U4',402,'quota-exceeded'],['U4',429,'quota-exceeded'],['U5',503,'provider-unavailable']]) {
  test(`${num} vendor ${status} maps to ${code} and leaks no secret`,async()=>{
    for(const id of ids){
      mock(()=>json(status,{message:`bad key ${SECRET}`}));
      await assert.rejects(providers[id].launch(req(id),signal()),e=>{
        assert.ok(e instanceof SessionError);assert.equal(e.code,code,id);
        assert.ok(!e.message.includes(SECRET)&&!String(e.stack).includes(SECRET),id);return true;});
    }
  });
}

test('U5 network failure and timeout map to provider-unavailable',async()=>{
  for(const id of ids){
    globalThis.fetch=async()=>{throw new TypeError(`fetch failed ${SECRET}`);};
    await assert.rejects(providers[id].launch(req(id),signal()),e=>e.code==='provider-unavailable'&&!e.message.includes(SECRET));
  }
});

test('U4 vendor concurrency exhausted is quota-exceeded',async()=>{
  mock(url=>url.includes('plan.json')?json(200,{parallel_sessions_running:5,parallel_sessions_max_allowed:5}):json(200,{}));
  await assert.rejects(providers.browserstack.launch(req('browserstack'),signal()),e=>e.code==='quota-exceeded');
  mock(()=>json(200,{concurrency:{organization:{allowed:{vms:2},current:{vms:2}}}}));
  await assert.rejects(providers.saucelabs.launch(req('saucelabs'),signal()),e=>e.code==='quota-exceeded');
});

test('credentialsRef naming a missing or malformed variable is auth-failed naming only the variable',async()=>{
  for(const id of ids){
    const calls=mock(okFor);
    await assert.rejects(providers[id].launch({...req(id),credentialsRef:'env:NOPE_NOT_SET'},signal()),e=>e.code==='auth-failed'&&/NOPE_NOT_SET/.test(e.message));
    assert.equal(calls.length,0);
  }
  const p=cloudSessionProviders({BAD:'nocolon'}).find(x=>x.id==='lambdatest');
  await assert.rejects(p.launch({browser:'chromium',credentialsRef:'env:BAD'},signal()),e=>e.code==='auth-failed'&&!e.message.includes('nocolon'));
});

test('U6 successful allocate returns the exact session shape per vendor',async()=>{
  mock(okFor);
  const bs=await providers.browserstack.launch(req('browserstack'),signal());
  assert.match(bs.endpoint,/^wss:\/\/cdp\.browserstack\.com\/playwright\?caps=/);
  assert.equal(bs.cdpEndpoint,bs.endpoint);
  assert.deepEqual(bs.protocols,{playwright:true,cdp:true,webdriver:true});
  assert.equal(bs.webdriver.endpoint,'https://hub-cloud.browserstack.com/wd/hub');
  const caps=JSON.parse(new URL(bs.endpoint).searchParams.get('caps'));
  assert.equal(caps['browserstack.username'],'someuser');assert.equal(caps.os,'Windows');

  const lt=await providers.lambdatest.launch(req('lambdatest'),signal());
  assert.match(lt.endpoint,/^wss:\/\/cdp\.lambdatest\.com\/playwright\?capabilities=/);
  assert.deepEqual(lt.protocols,{playwright:true,cdp:true,webdriver:true});

  const bb=await providers.browserbase.launch(req('browserbase'),signal());
  assert.deepEqual({...bb},{id:'bb-1',browser:'chromium',endpoint:'wss://connect.browserbase.com/?sessionId=bb-1',
    cdpEndpoint:'wss://connect.browserbase.com/?sessionId=bb-1',protocols:{playwright:true,cdp:true,webdriver:false}});

  const sl=await providers.saucelabs.launch(req('saucelabs'),signal());
  assert.equal(sl.endpoint,undefined);assert.equal(sl.cdpEndpoint,undefined);
  assert.equal(sl.webdriver.endpoint,'https://ondemand.us-west-1.saucelabs.com/wd/hub');
  assert.equal(sl.webdriver.capabilities.browserName,'chrome');
  assert.deepEqual(sl.protocols,{playwright:false,cdp:false,webdriver:true});
  const eu=await providers.saucelabs.launch({...req('saucelabs'),capabilities:{os:'windows',region:'eu-central-1'}},signal());
  assert.equal(eu.webdriver.endpoint,'https://ondemand.eu-central-1.saucelabs.com/wd/hub');
});

test('U7 close releases once and is idempotent',async()=>{
  const calls=mock(okFor);
  const s=await providers.browserbase.launch(req('browserbase'),signal());
  const before=calls.length;
  await providers.browserbase.close(s.id);await providers.browserbase.close(s.id);
  const rel=calls.slice(before);
  assert.equal(rel.length,1);
  assert.match(rel[0].url,/\/v1\/sessions\/bb-1$/);
  assert.equal(JSON.parse(rel[0].init.body).status,'REQUEST_RELEASE');
  for(const id of ['browserstack','lambdatest','saucelabs']){
    const x=await providers[id].launch(req(id),signal());const n=calls.length;
    await providers[id].close(x.id);await providers[id].close(x.id);
    assert.equal(calls.length,n,`${id} has no vendor release call`);
  }
});

test('U8 mapVendorFailure taxonomy',()=>{
  const m=s=>mapVendorFailure(s).code;
  assert.deepEqual([401,403,402,429,500,502,0,400,404].map(m),
    ['auth-failed','auth-failed','quota-exceeded','quota-exceeded','provider-unavailable','provider-unavailable','provider-unavailable','capability-unsupported','capability-unsupported']);
});
