// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {launchBrowser,validateBrowser,cloudSessionProviders} from '../dist/journey/browser.js';
import {SessionError} from '../dist/journey/session-provider.js';

// TASK-1973: `browser.provider` resolves through BrowserSessionManager before the remote connect branch.
const real=[...cloudSessionProviders];
const never=()=>new AbortController().signal;
function fake(id,{playwright=true}={}) {
  const calls={launch:0,close:0,request:undefined};
  return {calls,provider:{kind:'third-party',id,
    capabilities:()=>({browsers:['chromium','chrome'],install:false,pause:false,takeover:false,video:false,trace:false,har:false,
      protocols:{playwright,cdp:false,webdriver:!playwright}}),
    discover:async()=>[],
    // Unroutable endpoint: connect fails, which proves the merged wsEndpoint reached the connect branch.
    launch:async request=>{calls.launch++;calls.request=request;return {id:'s1',browser:'chromium',endpoint:'ws://127.0.0.1:1/x',protocols:{playwright,cdp:false,webdriver:false}};},
    close:async()=>{calls.close++;}}};
}
const opts={provider:'browserstack',credentialsRef:'env:MP_TEST_PROVIDER_KEY',capabilities:{os:'windows'},timeout:'2s'};

test('provider and wsEndpoint are exclusive, naming both',()=>{
  assert.throws(()=>validateBrowser('chromium',{...opts,wsEndpoint:'ws://a/b'}),/provider.*wsEndpoint/);
  assert.throws(()=>validateBrowser('chromium',{...opts,cdp:'http://a'}),/provider.*cdp/);
});
test('credentialsRef must be env:NAME',()=>{
  assert.throws(()=>validateBrowser('chromium',{...opts,credentialsRef:'file:/x'}),/credentialsRef/);
});
test('missing credentialsRef env var gives auth-failed naming only the variable',async()=>{
  delete process.env.MP_TEST_PROVIDER_KEY;
  const f=fake('browserstack');cloudSessionProviders.splice(0,cloudSessionProviders.length,f.provider);
  try {
    await assert.rejects(launchBrowser('chromium',opts,never()),e=>e instanceof SessionError&&e.code==='auth-failed'&&e.message.includes('MP_TEST_PROVIDER_KEY'));
    assert.equal(f.calls.launch,0);
  } finally {cloudSessionProviders.splice(0,cloudSessionProviders.length,...real);}
});
test('provider launch endpoint reaches the remote connect branch; session closed once',async()=>{
  process.env.MP_TEST_PROVIDER_KEY='planted-secret';
  const f=fake('browserstack');cloudSessionProviders.splice(0,cloudSessionProviders.length,f.provider);
  try {
    await assert.rejects(launchBrowser('chromium',opts,never()),e=>{
      assert.match(e.message,/session\. Check the browser endpoint/);assert.ok(!e.message.includes('planted-secret'));return true;});
    assert.equal(f.calls.launch,1);
    assert.equal(f.calls.request.credentialsRef,'env:MP_TEST_PROVIDER_KEY');
    assert.deepEqual(f.calls.request.capabilities,{os:'windows'});
    assert.equal(f.calls.close,1,'failed connect still releases the cloud session exactly once');
  } finally {cloudSessionProviders.splice(0,cloudSessionProviders.length,...real);}
});
test('WebDriver-only provider is refused before any session is allocated',async()=>{
  process.env.MP_TEST_PROVIDER_KEY='planted-secret';
  const f=fake('browserstack',{playwright:false});cloudSessionProviders.splice(0,cloudSessionProviders.length,f.provider);
  try {
    await assert.rejects(launchBrowser('chromium',opts,never()),e=>e instanceof SessionError&&e.code==='capability-unsupported'&&/Playwright/.test(e.message));
    await assert.rejects(launchBrowser('chromium',{...opts,provider:'saucelabs'},never()),e=>e.code==='capability-unsupported');
    assert.equal(f.calls.launch,0);
  } finally {cloudSessionProviders.splice(0,cloudSessionProviders.length,...real);}
});
test('unregistered provider is provider-unavailable',async()=>{
  process.env.MP_TEST_PROVIDER_KEY='planted-secret';
  cloudSessionProviders.splice(0,cloudSessionProviders.length);
  try {await assert.rejects(launchBrowser('chromium',opts,never()),e=>e.code==='provider-unavailable');}
  finally {cloudSessionProviders.splice(0,cloudSessionProviders.length,...real);}
});
test('abort mid-run closes the provider session once',async()=>{
  process.env.MP_TEST_PROVIDER_KEY='planted-secret';
  const f=fake('browserstack');cloudSessionProviders.splice(0,cloudSessionProviders.length,f.provider);
  const ac=new AbortController();
  try {
    f.provider.launch=async()=>{f.calls.launch++;ac.abort();return {id:'s1',browser:'chromium',endpoint:'ws://127.0.0.1:1/x'};};
    await assert.rejects(launchBrowser('chromium',opts,ac.signal));
    assert.equal(f.calls.close,1);
  } finally {cloudSessionProviders.splice(0,cloudSessionProviders.length,...real);}
});
