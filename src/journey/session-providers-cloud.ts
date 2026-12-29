/** Cloud browser grids (BrowserStack, LambdaTest, Browserbase, Sauce Labs) as BrowserSessionProviders. */
import {fetch} from '../fetch.js';
import {randomUUID} from 'node:crypto';
import {SessionError,type BrowserSessionProvider,type LaunchRequest,type ProviderSession,type SessionProtocols} from './session-provider.js';

const TIMEOUT_MS=20000;

/** Maps a vendor HTTP status (0 = network error or timeout) to the shared taxonomy. Vendor bodies are never surfaced. */
export function mapVendorFailure(status:number,_cause?:unknown):SessionError {
  if(status===401||status===403) return new SessionError('auth-failed','Cloud provider rejected the credentials');
  if(status===402||status===429) return new SessionError('quota-exceeded','Cloud provider has no session capacity or quota left');
  if(status===0||status>=500) return new SessionError('provider-unavailable',status===0?'Cloud provider is unreachable':`Cloud provider failed with HTTP ${status}`);
  return new SessionError('capability-unsupported',`Cloud provider refused the request with HTTP ${status}`);
}

/** Every vendor call has an explicit timeout; a non-2xx or transport failure becomes a taxonomy error. */
async function vendorFetch(url:string,init:RequestInit,signal:AbortSignal):Promise<Response> {
  let response:Response;
  try {response=await fetch(url,{...init,redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS),signal])});}
  catch(error) {signal.throwIfAborted();throw mapVendorFailure(0,error);}
  if(!response.ok) {await response.body?.cancel();throw mapVendorFailure(response.status);}
  return response;
}
const basic=(user:string,key:string)=>({Authorization:'Basic '+Buffer.from(`${user}:${key}`).toString('base64')});
const unsupported=(what:string,label:string,supported:readonly string[])=>new SessionError('capability-unsupported',`${what}. Supported ${label}: ${supported.join(', ')}`);

interface Vendor {
  id:string;browsers:readonly string[];os:Readonly<Record<string,string>>;regions?:readonly string[];protocols:SessionProtocols;
  /** Vendor-side session (or none) plus the endpoints the session speaks. */
  open(c:{user:string;key:string;os:string;region?:string;request:LaunchRequest},signal:AbortSignal):Promise<Partial<Omit<ProviderSession,'browser'|'protocols'>>&{release?:()=>Promise<void>}>;
}
const chromiumBrowsers=['chromium','chrome','edge','msedge','firefox','webkit'] as const;

const vendors:Vendor[]=[
  {id:'browserstack',browsers:chromiumBrowsers,os:{windows:'Windows',macos:'OS X'},protocols:{playwright:true,cdp:true,webdriver:true},
    async open({user,key,os,request},signal) {
      // The Playwright endpoint creates the session on connect; the plan call proves the credentials and the free parallel slot.
      const plan=await (await vendorFetch('https://api.browserstack.com/automate/plan.json',{headers:basic(user,key)},signal)).json() as {parallel_sessions_running?:number;parallel_sessions_max_allowed?:number};
      if((plan.parallel_sessions_running??0)>=(plan.parallel_sessions_max_allowed??Infinity)) throw mapVendorFailure(429);
      const name=({chromium:'playwright-chromium',firefox:'playwright-firefox',webkit:'playwright-webkit',edge:'edge',msedge:'edge'} as Record<string,string>)[request.browser]??request.browser;
      const caps={browser:name,os,...(request.version?{browser_version:request.version}:{}),'browserstack.username':user,'browserstack.accessKey':key,...request.capabilities?.osVersion?{os_version:request.capabilities.osVersion}:{}};
      const endpoint='wss://cdp.browserstack.com/playwright?caps='+encodeURIComponent(JSON.stringify(caps));
      return {endpoint,cdpEndpoint:endpoint,webdriver:{endpoint:'https://hub-cloud.browserstack.com/wd/hub',capabilities:{browserName:request.browser,'bstack:options':{os,userName:user,accessKey:key}}}};
    }},
  {id:'lambdatest',browsers:chromiumBrowsers,os:{windows:'Windows 11',macos:'macOS Sonoma'},protocols:{playwright:true,cdp:true,webdriver:true},
    async open({user,key,os,request},signal) {
      await vendorFetch('https://api.lambdatest.com/automation/api/v1/builds?limit=1',{headers:basic(user,key)},signal);
      const browserName=({chromium:'pw-chromium',firefox:'pw-firefox',webkit:'pw-webkit',chrome:'Chrome',edge:'MicrosoftEdge',msedge:'MicrosoftEdge'} as Record<string,string>)[request.browser]??request.browser;
      const caps={browserName,browserVersion:request.version??'latest','LT:Options':{platform:os,user,accessKey:key}};
      const endpoint='wss://cdp.lambdatest.com/playwright?capabilities='+encodeURIComponent(JSON.stringify(caps));
      return {endpoint,cdpEndpoint:endpoint,webdriver:{endpoint:'https://hub.lambdatest.com/wd/hub',capabilities:{browserName:request.browser,'LT:Options':{platform:os,user,accessKey:key}}}};
    }},
  {id:'browserbase',browsers:['chromium','chrome'],os:{linux:'linux'},regions:['us-west-2','us-east-1','eu-central-1','ap-southeast-1'],protocols:{playwright:true,cdp:true,webdriver:false},
    // credentials are "<apiKey>:<projectId>"; `user` carries the API key and `key` the project id.
    async open({user:apiKey,key:projectId,region},signal) {
      const headers={'X-BB-API-Key':apiKey,'Content-Type':'application/json'};
      const body=await (await vendorFetch('https://api.browserbase.com/v1/sessions',{method:'POST',headers,body:JSON.stringify({projectId,...region?{region}:{}})},signal)).json() as {id?:string;connectUrl?:string};
      if(typeof body.id!=='string'||typeof body.connectUrl!=='string') throw mapVendorFailure(502);
      const id=body.id;
      // connectUrl is a CDP websocket, not a Playwright server: expose it as cdpEndpoint only so launchBrowser uses connectOverCDP.
      return {id,cdpEndpoint:body.connectUrl,
        release:async()=>{await vendorFetch(`https://api.browserbase.com/v1/sessions/${encodeURIComponent(id)}`,{method:'POST',headers,body:JSON.stringify({projectId,status:'REQUEST_RELEASE'})},new AbortController().signal);}};
    }},
  {id:'saucelabs',browsers:['chrome','edge','msedge','firefox','safari'],os:{windows:'Windows 11',macos:'macOS 13'},regions:['us-west-1','us-east-4','eu-central-1'],protocols:{playwright:false,cdp:false,webdriver:true},
    async open({user,key,os,region='us-west-1',request},signal) {
      // The WebDriver client creates the Sauce session itself; the concurrency call proves credentials and capacity.
      const c=await (await vendorFetch(`https://api.${region}.saucelabs.com/rest/v1/users/${encodeURIComponent(user)}/concurrency`,{headers:basic(user,key)},signal)).json() as {concurrency?:{organization?:{allowed?:{vms?:number};current?:{vms?:number}}}};
      const org=c.concurrency?.organization;
      if((org?.allowed?.vms??0)>0&&(org?.current?.vms??0)>=org!.allowed!.vms!) throw mapVendorFailure(429);
      return {webdriver:{endpoint:`https://ondemand.${region}.saucelabs.com/wd/hub`,
        capabilities:{browserName:request.browser,platformName:os,browserVersion:request.version??'latest','sauce:options':{username:user,accessKey:key}}}};
    }},
];

function resolveCredentials(ref:string|undefined,env:NodeJS.ProcessEnv):{user:string;key:string} {
  const name=ref?.startsWith('env:')?ref.slice(4):undefined;
  if(!name) throw new SessionError('auth-failed','Cloud providers need browser.credentialsRef as env:NAME');
  const value=env[name];
  if(!value) throw new SessionError('auth-failed','Missing '+name);
  const i=value.indexOf(':');
  if(i<1||i===value.length-1) throw new SessionError('auth-failed',`${name} must hold "<user>:<key>"`);
  return {user:value.slice(0,i),key:value.slice(i+1)};
}

function adapter(v:Vendor,env:NodeJS.ProcessEnv):BrowserSessionProvider {
  const releases=new Map<string,()=>Promise<void>>();
  return {kind:'third-party',id:v.id,
    capabilities:()=>({browsers:v.browsers,install:false,pause:false,takeover:false,video:false,trace:false,har:false,protocols:v.protocols}),
    discover:async()=>[],
    async launch(request,signal) {
      const caps=request.capabilities??{};
      const osKey=(caps.os??Object.keys(v.os)[0]).toLowerCase();
      // Validate the whole request before any credential read or network call.
      if(!v.browsers.includes(request.browser)) throw unsupported(`${v.id} does not offer ${request.browser}`,'browsers',v.browsers);
      if(!(osKey in v.os)) throw unsupported(`${v.id} does not offer os ${caps.os}`,'os',Object.keys(v.os));
      if(caps.device!==undefined&&caps.device!=='desktop') throw unsupported(`${v.id} adapters have no device farm (desktop only)`,'device',['desktop']);
      if(caps.region!==undefined&&!v.regions?.includes(caps.region)) throw unsupported(`${v.id} does not offer region ${caps.region}`,'regions',v.regions??[]);
      const {user,key}=resolveCredentials(request.credentialsRef,env);
      const opened=await v.open({user,key,os:v.os[osKey],region:caps.region,request},signal);
      const {release,...rest}=opened;
      const id=rest.id??randomUUID();
      releases.set(id,release??(async()=>undefined));
      return {...rest,id,browser:request.browser,protocols:v.protocols};
    },
    async close(session) {
      const release=releases.get(session);
      if(!release) return;
      releases.delete(session);
      await release();
    }};
}

/** One adapter per supported vendor. `env` resolves each request's `credentialsRef`. */
export function cloudSessionProviders(env:NodeJS.ProcessEnv=process.env):BrowserSessionProvider[] {
  return vendors.map(v=>adapter(v,env));
}
