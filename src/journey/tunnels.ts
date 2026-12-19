import {serverSchema} from './declarations.js';
import {referencedToolNamespaces} from './tool-pins.js';
import {profileValues} from './variables.js';
import {createRequire} from 'node:module';
import type {Project,Journey} from './project.js';

/** Compatible with the handle returned by @maxoperf/tunnel. */
export interface JourneyTunnel {
  url:Promise<string>;
  done:Promise<number>;
  close():Promise<void>;
}
/** A ready origin with the session credential that `miniperf connect` issued for it. */
export interface CredentialedOrigin {origin:string;token:string}
export type TunnelBindings=Record<string,string|CredentialedOrigin|(()=>JourneyTunnel)>;

// Keyed by the frozen origins object so credentials never enter variables, locks or results.
const credentials=new WeakMap<object,Map<string,string>>();
export function tunnelToken(origins:object,name:string){return credentials.get(origins)?.get(name);}
// The AI filter and HTTP Authorization header must use exactly the same bytes.
// Reject whitespace before HTTP header normalization can trim it.
function validToken(value:unknown):value is string {
  return typeof value==='string'&&/^[\w.~+\/=-]{1,4096}$/.test(value);
}
export function bindCredentials(origins:object,bindings:TunnelBindings){
  const tokens=new Map<string,string>();
  for(const [name,value] of Object.entries(bindings)){
    if(typeof value!=='object'||!Object.hasOwn(origins,name))continue;
    const token=value?.token;
    if(!validToken(token))throw Error('Invalid tunnel credential for '+name);
    tokens.set(name,token);
  }
  credentials.set(origins,tokens);
}

/** Reconnects keep the same URL and never replay an in-flight request. */
export const maxReconnects=5;
export type TunnelLoader=()=>{runTunnelClient?:(options:Record<string,unknown>)=>JourneyTunnel};
const installed:TunnelLoader=()=>createRequire(import.meta.url)('@maxoperf/tunnel');
function tunnelClient(loader:TunnelLoader=installed){
  let client;
  try{client=loader();}catch{
    throw Error('Install @maxoperf/tunnel alongside MiniPerf to publish a port, or bind an existing origin with --tunnel');
  }
  if(typeof client.runTunnelClient!=='function') throw Error('Installed tunnel client lacks runTunnelClient');
  return client;
}
export function publicTunnel(port:number,{token,onEvent,loader}:
  {token?:string;loader?:TunnelLoader;onEvent?:(event:{type:string;reconnected?:boolean})=>void}={}):JourneyTunnel{
  // Same override as the @maxoperf/tunnel CLI, for preview and self-hosted gateways.
  const server=process.env.MAXOPERF_TUNNEL_SERVER||'app.maxoperf.com:443';
  return tunnelClient(loader).runTunnelClient!({port,host:'127.0.0.1',server,maxReconnects,token,onEvent});
}

const valid=/^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/;
function check(name:string){
  if(!valid.test(name)||['__proto__','prototype','constructor'].includes(name)) throw Error('Invalid tunnel name');
}

/** Managed assignments bind a fixed origin for each reviewed tunnel alias. */
export function parseTunnelOrigins(value:unknown):Record<string,string>{
  const invalid=()=>Error('Invalid managed tunnel origins');
  if(!value||typeof value!=='object'||Array.isArray(value))throw invalid();
  const prototype=Object.getPrototypeOf(value);
  if(prototype!==Object.prototype&&prototype!==null)throw invalid();
  const names=Object.keys(value);
  if(!names.length||names.length>32||Reflect.ownKeys(value).length!==names.length)throw invalid();
  const origins:Record<string,string>={};
  for(const name of names.sort()){
    check(name);
    const item=Object.getOwnPropertyDescriptor(value,name)?.value;
    if(typeof item!=='string'||item.length>2048)throw invalid();
    const url=URL.parse(item);
    if(url?.protocol!=='https:'||url.origin!==item||url.hostname.includes('*'))throw invalid();
    origins[name]=item;
  }
  if(Buffer.byteLength(JSON.stringify(origins))>8192)throw invalid();
  return origins;
}

function field(value:unknown,key:string):unknown{
  return value&&typeof value==='object'&&Object.hasOwn(value,key)?(value as Record<string,unknown>)[key]:undefined;
}

export function toolTunnelNames(project:Project['project'],plan:Journey){
  const names=new Set<string>();
  const servers=field(project.mcp,'servers');
  if(!servers)return names;
  for(const name of referencedToolNamespaces(project,plan.scenario,plan.steps)){
    const alias=field(field(project.tools,name),'mcp');
    if(typeof alias!=='string') continue;
    const server=field(servers,alias);
    if(field(server,'tunnel')===undefined)continue;
    const parsed=serverSchema.safeParse(server);
    if(!parsed.success||!('tunnel' in parsed.data))throw Error('Invalid MCP tunnel declaration for '+alias);
    names.add(parsed.data.tunnel);
  }
  return names;
}

export function tunnelNames({project}:Project,plan:Journey,profile?:string){
  const names=toolTunnelNames(project,plan),seen=new WeakSet<object>();
  function visit(value:unknown){
    if(typeof value==='string'){
      for(const match of value.matchAll(/\$\$\{|\$\{tunnel\.([^{}]*)\}/g)){
        if(match[1]===undefined) continue;
        check(match[1]);
        names.add(match[1]);
      }
    }else if(value&&typeof value==='object'&&!seen.has(value)){
      seen.add(value);
      for(const part of Object.values(value)) visit(part);
    }
  }
  visit([profileValues(project,profile).raw,project.variables,project.headers,project.hooks,plan.scenario.variables,
    plan.scenario.headers,plan.scenario.hooks,plan.steps]);
  return [...names].sort();
}

export function origin(value:string,name:string){
  const url=URL.parse(value);
  if(!url||url.username||url.password||url.href!==url.origin+'/'||
      !(url.protocol==='https:'||url.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(url.hostname)))
    throw Error('Tunnel '+name+' requires an HTTPS origin or loopback HTTP');
  return url.origin;
}

export function cliTunnels(bindings:string[]=[],ports:string[]=[],tokens:string[]=[],loader?:TunnelLoader){
  const result:TunnelBindings=Object.create(null);
  for(const [entries,expose] of [[bindings,false],[ports,true]] as const) for(const entry of entries){
    const [name,value,...extra]=entry.split('=');
    check(name);
    if(!value||extra.length||Object.hasOwn(result,name))throw Error('Missing or duplicate tunnel binding for '+name);
    if(!expose){
      if(!/^[a-zA-Z_]\w*$/.test(value)||!process.env[value]) throw Error('Missing tunnel environment binding for '+name);
      result[name]=origin(process.env[value]!,name);
      continue;
    }
    if(!/^[1-9]\d{0,4}$/.test(value)||Number(value)>65535) throw Error('Invalid local port for '+name);
    tunnelClient(loader);
    result[name]=()=>publicTunnel(Number(value),{loader});
  }
  for(const entry of tokens){
    const [name,variable,...extra]=entry.split('=');
    const bound=Object.hasOwn(result,name)?result[name]:undefined;
    if(!variable||extra.length||typeof bound!=='string')throw Error('--tunnel-token requires a matching --tunnel '+name+'=ENV_NAME');
    const token=process.env[variable];
    if(!validToken(token))throw Error('Missing tunnel credential environment binding for '+name);
    result[name]={origin:bound,token};
  }
  return result;
}

export function validateTunnels(bundle:Project,bindings:TunnelBindings={},profile?:string,managed=false){
  const required=new Set(bundle.plans.flatMap(plan=>tunnelNames(bundle,plan,profile)));
  for(const name of required) if(!Object.hasOwn(bindings,name)) throw Error('Missing tunnel '+name+(managed?' in reviewed assignment':'. Supply --tunnel '+name+'=ENV_NAME'));
  for(const [name,value] of Object.entries(bindings)){
    check(name);
    if(!required.has(name)) throw Error('Unused tunnel binding '+name);
    if(typeof value!=='function')origin(typeof value==='string'?value:value.origin,name);
  }
}

async function bounded<T>(pending:Promise<T>,signal:AbortSignal){
  signal.throwIfAborted();
  let stop:()=>void;
  const cancelled=new Promise<never>((_,reject)=>{
    stop=()=>reject(signal.reason);
    signal.addEventListener('abort',stop,{once:true});
  });
  try{return await Promise.race([pending,cancelled]);}
  finally{signal.removeEventListener('abort',stop!);}
}

export async function withTunnels<T>(bundle:Project,bindings:TunnelBindings={},parent:AbortSignal,profile:string|undefined,
  work:(tunnel:Record<string,string>,signal:AbortSignal)=>Promise<T>){
  validateTunnels(bundle,bindings,profile);
  const lost=new AbortController();
  const signal=AbortSignal.any([parent,lost.signal]);
  const handles:JourneyTunnel[]=[];
  const urls:Record<string,string>=Object.create(null);
  let closing=false;
  try{
    for(const [name,source] of Object.entries(bindings)){
      signal.throwIfAborted();
      if(typeof source!=='function'){urls[name]=origin(typeof source==='string'?source:source.origin,name);continue;}
      let handle:JourneyTunnel;
      try{handle=source();}catch{throw Error('Cannot start tunnel '+name);}
      handles.push(handle);
      const disconnect=()=>{if(!closing)lost.abort(Error('Tunnel disconnected: '+name));};
      handle.done.then(disconnect,disconnect);
      try{
        const ready=AbortSignal.any([signal,AbortSignal.timeout(20000)]);
        urls[name]=origin(await bounded(handle.url,ready),name);
      }catch{throw Error('Tunnel did not become ready: '+name);}
    }
    signal.throwIfAborted();
    bindCredentials(urls,bindings);
    const result=await work(Object.freeze(urls),signal);
    signal.throwIfAborted();
    return result;
  }catch(error){
    signal.throwIfAborted();
    throw error;
  }finally{
    closing=true;
    const closed=await Promise.allSettled(handles.map(async handle=>bounded(handle.close(),AbortSignal.timeout(5000))));
    if(closed.some(r=>r.status==='rejected')) throw Error('Tunnel shutdown could not be confirmed');
  }
}
