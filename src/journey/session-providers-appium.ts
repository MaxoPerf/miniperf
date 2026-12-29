/** Appium server as a WebDriver-only BrowserSessionProvider, scoped to mobile web and webview. */
import {fetch} from '../fetch.js';
import {SessionError,type BrowserSessionProvider} from './session-provider.js';
import {mapVendorFailure} from './session-providers-cloud.js';

const TIMEOUT_MS=20000;
const nativeKeys=new Set(['app','bundleId','appPackage','appActivity']);
const targets:Record<string,{os:string;browserName:string;platformName:string}>={
  chrome:{os:'android',browserName:'Chrome',platformName:'Android'},
  safari:{os:'ios',browserName:'Safari',platformName:'iOS'},
};

async function call(url:string,init:RequestInit,signal:AbortSignal):Promise<Response> {
  let response:Response;
  try {response=await fetch(url,{...init,redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS),signal])});}
  catch(error) {signal.throwIfAborted();throw mapVendorFailure(0,error);}
  if(!response.ok) {await response.body?.cancel();throw mapVendorFailure(response.status);}
  return response;
}

/** `credentialsRef: env:NAME` holds the Appium server URL. Errors name only NAME. */
export function appiumProvider(env:NodeJS.ProcessEnv=process.env):BrowserSessionProvider {
  const open=new Map<string,string>();
  return {kind:'third-party',id:'appium',
    capabilities:()=>({browsers:Object.keys(targets),install:false,pause:false,takeover:false,video:false,trace:false,har:false,protocols:{playwright:false,cdp:false,webdriver:true}}),
    discover:async()=>[],
    async launch(request,signal) {
      const caps=request.capabilities??{};
      if(Object.keys(caps).some(k=>nativeKeys.has(k.replace(/^appium:/,''))))
        throw new SessionError('capability-unsupported','Appium adapter supports mobile web and webview only, no native app device farm.');
      const target=targets[request.browser];
      if(!target) throw new SessionError('capability-unsupported',`appium does not offer ${request.browser}. Supported browsers: ${Object.keys(targets).join(', ')}`);
      if(caps.os!==undefined&&caps.os.toLowerCase()!==target.os) throw new SessionError('capability-unsupported',`appium ${request.browser} runs on os ${target.os}, not ${caps.os}`);
      const name=request.credentialsRef?.startsWith('env:')?request.credentialsRef.slice(4):undefined;
      if(!name) throw new SessionError('auth-failed','Appium needs browser.credentialsRef as env:NAME holding the server URL');
      const raw=env[name];
      if(!raw) throw new SessionError('auth-failed','Missing '+name);
      let endpoint:string;
      try {
        const u=new URL(raw);
        if(u.protocol!=='http:'&&u.protocol!=='https:') throw new Error();
        endpoint=raw.replace(/\/+$/,'');
      } catch {throw new SessionError('auth-failed',`${name} must be an http(s) URL`);}
      const webdriver={browserName:target.browserName,platformName:target.platformName};
      const options={'appium:automationName':target.os==='android'?'UiAutomator2':'XCUITest',...caps.device?{'appium:deviceName':caps.device}:{}};
      const alwaysMatch={...webdriver,...options};
      if(request.deferSession) return {id:'deferred-'+crypto.randomUUID(),browser:request.browser,webdriver:{endpoint,capabilities:alwaysMatch},protocols:{playwright:false,cdp:false,webdriver:true}};
      const body=await (await call(endpoint+'/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({capabilities:{alwaysMatch}})},signal)).json() as {value?:{sessionId?:string}};
      const id=body.value?.sessionId;
      if(typeof id!=='string') throw mapVendorFailure(502);
      open.set(id,endpoint);
      return {id,browser:request.browser,webdriver:{endpoint,capabilities:webdriver},protocols:{playwright:false,cdp:false,webdriver:true}};
    },
    async close(session) {
      const endpoint=open.get(session);
      if(!endpoint) return;
      open.delete(session);
      await call(`${endpoint}/session/${encodeURIComponent(session)}`,{method:'DELETE'},new AbortController().signal);
    }};
}
