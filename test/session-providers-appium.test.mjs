// tier: unit
import {test,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {appiumProvider} from '../dist/journey/session-providers-appium.js';
import {SessionError} from '../dist/journey/session-provider.js';

// TASK-1973 SUBTASK-03: the Appium server is mocked; the URL below is a planted placeholder.
const URL_VALUE='http://appium-host.invalid:4723';
const env={APPIUM_SERVER_URL:URL_VALUE};
const signal=()=>new AbortController().signal;
const realFetch=globalThis.fetch;
afterEach(()=>{globalThis.fetch=realFetch;});
function mock(handler){const calls=[];globalThis.fetch=async(url,init)=>{calls.push({url:String(url),init});return handler(String(url),init);};return calls;}
const json=(status,body={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const server=()=>mock((url,init)=>init?.method==='DELETE'?json(200,{value:null}):json(200,{value:{sessionId:'appium-session-789',capabilities:{}}}));
const p=appiumProvider(env);

test('U1 native-app capability keys are refused naming the boundary, with no HTTP call',async()=>{
  for(const key of ['app','bundleId','appPackage','appium:app','appium:bundleId','appium:appPackage']){
    const calls=server();
    await assert.rejects(p.launch({browser:'chrome',credentialsRef:'env:APPIUM_SERVER_URL',capabilities:{os:'android',[key]:'com.example.app'}},signal()),
      e=>e instanceof SessionError&&e.code==='capability-unsupported'&&e.message==='Appium adapter supports mobile web and webview only, no native app device farm.');
    assert.equal(calls.length,0,key);
  }
});

test('U2 Android Chrome allocates a webdriver-only session',async()=>{
  const calls=server();
  const s=await p.launch({browser:'chrome',credentialsRef:'env:APPIUM_SERVER_URL',capabilities:{os:'android',device:'pixel-7'}},signal());
  assert.equal(s.id,'appium-session-789');
  assert.deepEqual(s.protocols,{playwright:false,cdp:false,webdriver:true});
  assert.equal(s.webdriver.endpoint,URL_VALUE);
  assert.equal(s.webdriver.capabilities.browserName,'Chrome');
  assert.equal(s.webdriver.capabilities.platformName,'Android');
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,URL_VALUE+'/session');
  assert.equal(calls[0].init.method,'POST');
  const sent=JSON.parse(calls[0].init.body).capabilities.alwaysMatch;
  assert.equal(sent.browserName,'Chrome');assert.equal(sent['appium:deviceName'],'pixel-7');
});

test('U3 iOS Safari allocates the same shape',async()=>{
  server();
  const s=await p.launch({browser:'safari',credentialsRef:'env:APPIUM_SERVER_URL',capabilities:{os:'ios'}},signal());
  assert.equal(s.webdriver.capabilities.browserName,'Safari');
  assert.equal(s.webdriver.capabilities.platformName,'iOS');
  assert.deepEqual(s.protocols,{playwright:false,cdp:false,webdriver:true});
  const c=p.capabilities();
  assert.deepEqual([...c.browsers].sort(),['chrome','safari']);
  assert.deepEqual(c.protocols,{playwright:false,cdp:false,webdriver:true});
  await assert.rejects(p.launch({browser:'safari',credentialsRef:'env:APPIUM_SERVER_URL',capabilities:{os:'android'}},signal()),e=>e.code==='capability-unsupported');
  await assert.rejects(p.launch({browser:'firefox',credentialsRef:'env:APPIUM_SERVER_URL'},signal()),e=>e.code==='capability-unsupported');
});

// feature: workloadKeys/credentialsRef
test('U4 missing server URL names the variable and never a value',async()=>{
  const calls=server();
  await assert.rejects(appiumProvider({}).launch({browser:'chrome',credentialsRef:'env:APPIUM_SERVER_URL'},signal()),
    e=>e.code==='auth-failed'&&e.message==='Missing APPIUM_SERVER_URL');
  await assert.rejects(p.launch({browser:'chrome'},signal()),e=>e.code==='auth-failed');
  await assert.rejects(appiumProvider({APPIUM_SERVER_URL:'ftp://secret-host'}).launch({browser:'chrome',credentialsRef:'env:APPIUM_SERVER_URL'},signal()),
    e=>e.code==='auth-failed'&&!e.message.includes('secret-host'));
  assert.equal(calls.length,0);
});

test('U5 close deletes the WebDriver session exactly once',async()=>{
  const calls=server();
  const s=await p.launch({browser:'chrome',credentialsRef:'env:APPIUM_SERVER_URL'},signal());
  await p.close(s.id);await p.close(s.id);
  const del=calls.filter(c=>c.init?.method==='DELETE');
  assert.equal(del.length,1);
  assert.equal(del[0].url,`${URL_VALUE}/session/appium-session-789`);
});

test('server failures map to the shared taxonomy',async()=>{
  mock(()=>json(500));
  await assert.rejects(p.launch({browser:'chrome',credentialsRef:'env:APPIUM_SERVER_URL'},signal()),e=>e.code==='provider-unavailable'&&!e.message.includes('appium-host'));
  mock(()=>json(200,{value:{}}));
  await assert.rejects(p.launch({browser:'chrome',credentialsRef:'env:APPIUM_SERVER_URL'},signal()),e=>e.code==='provider-unavailable');
});

// feature: workloadKeys/provider
test('deferSession makes no HTTP call and keeps the capability checks',async()=>{
  const calls=server();
  const s=await p.launch({browser:'chrome',deferSession:true,credentialsRef:'env:APPIUM_SERVER_URL',capabilities:{os:'android',device:'pixel-7'}},signal());
  assert.equal(calls.length,0);
  assert.equal(s.webdriver.endpoint,URL_VALUE);
  assert.equal(s.webdriver.capabilities.browserName,'Chrome');
  assert.equal(s.webdriver.capabilities['appium:automationName'],'UiAutomator2');
  assert.equal(s.webdriver.capabilities['appium:deviceName'],'pixel-7');
  await p.close(s.id);
  assert.equal(calls.length,0);
  for(const key of ['app','appium:bundleId'])
    await assert.rejects(p.launch({browser:'chrome',deferSession:true,credentialsRef:'env:APPIUM_SERVER_URL',capabilities:{[key]:'x'}},signal()),e=>e.code==='capability-unsupported');
  await assert.rejects(p.launch({browser:'chrome',deferSession:true},signal()),e=>e.code==='auth-failed');
  assert.equal(calls.length,0);
});
