import {controlMode} from './control.js';
import {parseTlsBinding,readTlsBinding} from './shared-tls.js';
import {validateShared,type SharedBinding} from './coordinator.js';
import {parseTunnelOrigins} from './tunnels.js';
import {parsePublicEnv} from './public-env.js';
import {parseTraceConfig,type TraceConfig} from './trace.js';
import {fstatSync,lstatSync,readFileSync,unlinkSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {Socket} from 'node:net';
import {parseScenarioManifest} from '../scenario-manifest.js';
import {isBrowserDriver,type NativeBrowserDriver,isNativeApiEngine,type NativeApiEngine,type Project} from './project.js';

// Supplied only by the trusted supervisor after project and destination review.
export interface ResourceGrant {
  version:1; runId:string; runnerId:string; revision:string; sha256:string;
  origins:Record<string,string>; expiresAtMs:number;
}

function parseResourceGrant(value:unknown):ResourceGrant{
  const invalid=()=>Error('Invalid managed MCP resource grant');
  if(!value||typeof value!=='object'||Array.isArray(value))throw invalid();
  const keys=['version','runId','runnerId','revision','sha256','origins','expiresAtMs'];
  if(Reflect.ownKeys(value).length!==keys.length||
      keys.some(key=>!Object.getOwnPropertyDescriptor(value,key)?.enumerable||
        !Object.hasOwn(Object.getOwnPropertyDescriptor(value,key)!,'value')))throw invalid();
  const {version,runId,runnerId,revision,sha256,origins,expiresAtMs}=value as ResourceGrant;
  const digest=(item:unknown)=>typeof item==='string'&&/^[a-f0-9]{64}$/.test(item);
  if(version!==1||typeof runId!=='string'||typeof runnerId!=='string'||!digest(revision)||!digest(sha256)||
    !Number.isSafeInteger(expiresAtMs)||expiresAtMs<=Date.now()||expiresAtMs-Date.now()>2147483647)throw invalid();
  try{return {version,runId,runnerId,revision,sha256,origins:parseTunnelOrigins(origins),expiresAtMs};}
  catch{throw invalid();}
}

export function takeResourceGrant(){
  const raw=process.env.MAXOPERF_MCP_RESOURCE_GRANT;
  delete process.env.MAXOPERF_MCP_RESOURCE_GRANT;
  if(raw===undefined)return;
  try{
    if(Buffer.byteLength(raw)>9216)throw Error();
    const grant=parseResourceGrant(JSON.parse(raw));
    if(JSON.stringify(grant)!==raw)throw Error();
    return grant;
  }catch{throw Error('Invalid managed MCP resource grant');}
}

/** A platform started this run and no review is bound to it. Set by `--platform-run`, never by a file. */
export interface Assignment {platformRun?:true;browserDriver?:NativeBrowserDriver;captureErrorBodies?:boolean;nativeApiEngine?:NativeApiEngine;resourceGrant?:ResourceGrant;shared?:SharedBinding;trace?:TraceConfig;broker?:import('./broker.js').Broker;runId:string;runnerId:string;manifestPath:string;releasedAtUnixMs?:number;partition?:{index:number;count:number}}

function validate(assignment:Assignment) {
  if(assignment.platformRun!==undefined&&(assignment.platformRun!==true||assignment.resourceGrant||assignment.browserDriver||assignment.nativeApiEngine))
    throw Error('Invalid platform run');
  if(assignment.captureErrorBodies!==undefined&&typeof assignment.captureErrorBodies!=='boolean')
    throw Error('Invalid managed capture option');
  if(assignment.browserDriver!==undefined&&(!isBrowserDriver(assignment.browserDriver)||assignment.nativeApiEngine||
     assignment.shared||assignment.resourceGrant||assignment.trace||assignment.captureErrorBodies))
    throw Error('Invalid managed native browser driver');
  if(assignment.nativeApiEngine!==undefined&&(!isNativeApiEngine(assignment.nativeApiEngine)||
     assignment.shared!==undefined||assignment.resourceGrant!==undefined||assignment.trace!==undefined))
    throw Error('Invalid or incompatible managed native API engine');
  if(assignment.shared!==undefined)validateShared(assignment.shared);
  const epoch=assignment.releasedAtUnixMs;
  if(epoch!==undefined&&(!Number.isSafeInteger(epoch)||epoch<=0||epoch>Date.now()+60000))
    throw Error('Invalid managed release time');
  const p=assignment.partition;
  if(p!==undefined&&(!p||!Number.isSafeInteger(p.index)||!Number.isSafeInteger(p.count)||
    p.index<0||p.index>=p.count||p.count<2||p.count>10000)) throw Error('Invalid worker partition');
  const validId=(id:string)=>typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id);
  if(!validId(assignment.runId)||!validId(assignment.runnerId)||
    typeof assignment.manifestPath!=='string'||!assignment.manifestPath.trim())
    throw Error('Incomplete or invalid managed journey assignment');
}

// Consume the supervisor envelope once. Only named journey bindings should
// receive its contents, never ambient lookups or child processes.
function takeBindings(name:string,limit:number,parse:(value:unknown)=>Record<string,string>,message:string,file?:string){
  const raw=file??process.env[name];
  delete process.env[name];
  if(raw===undefined)return;
  try {
    if(Buffer.byteLength(raw)>limit)throw Error();
    const bindings=parse(JSON.parse(raw));
    if(JSON.stringify(bindings)!==raw)throw Error();
    return bindings;
  } catch {throw Error(message);}
}

// A platform-started run carries more bindings than a reviewed one: names up to 128 characters, and any text
// without NUL, such as a certificate with line breaks.
const platformBindingBytes=16*1024*1024;
const platformBindingCount=4096;
const platformName=/^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function parsePlatformEnv(value:unknown):Record<string,string>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error();
  const keys=Object.keys(value).sort();
  if(!keys.length||keys.length>platformBindingCount||Reflect.ownKeys(value).length!==keys.length)throw Error();
  const result:Record<string,string>={};
  for(const key of keys){
    const item=(value as Record<string,unknown>)[key];
    if(!platformName.test(key)||['__proto__','prototype','constructor'].includes(key)||
        typeof item!=='string'||!item||item.includes('\0'))throw Error();
    result[key]=item;
  }
  return result;
}

function parsePlatformTunnels(value:unknown):Record<string,string>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error();
  const names=Object.keys(value).sort();
  if(!names.length||names.length>platformBindingCount||Reflect.ownKeys(value).length!==names.length)throw Error();
  const origins:Record<string,string>={};
  for(const name of names){
    const item=(value as Record<string,unknown>)[name];
    const url=typeof item==='string'?URL.parse(item):null;
    if(!/^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/.test(name)||['__proto__','prototype','constructor'].includes(name)||
        item!==undefined&&(typeof item!=='string'||item.length>2048||url?.protocol!=='https:'||url.origin!==item||url.hostname.includes('*')))throw Error();
    origins[name]=item as string;
  }
  return origins;
}

/** Config values over 4,096 bytes come from a private file, because an environment value has a size limit. The file is deleted once read. */
function takePublicEnvFile(){
  const file=process.env.MAXOPERF_PUBLIC_ENV_FILE;
  delete process.env.MAXOPERF_PUBLIC_ENV_FILE;
  if(file===undefined)return;
  try {
    const info=lstatSync(file);
    if(!info.isFile()||(info.mode&0o777)!==0o600||info.size>platformBindingBytes||(process.getuid&&info.uid!==process.getuid()))throw Error();
    const raw=readFileSync(file,'utf8');
    unlinkSync(file);
    return raw;
  } catch {throw Error('Invalid managed public environment file');}
}

export function takePublicEnv(platform=false){
  if(!platform){
    if(process.env.MAXOPERF_PUBLIC_ENV_FILE!==undefined)throw Error('MAXOPERF_PUBLIC_ENV_FILE needs --platform-run');
    return takeBindings('MAXOPERF_PUBLIC_ENV',4096,parsePublicEnv,'Invalid managed public environment');
  }
  const file=takePublicEnvFile();
  if(file!==undefined&&process.env.MAXOPERF_PUBLIC_ENV!==undefined)throw Error('Give the public environment once, in a variable or in a file');
  return takeBindings('MAXOPERF_PUBLIC_ENV',platformBindingBytes,parsePlatformEnv,'Invalid managed public environment',file);
}

export function takeTunnelOrigins(platform=false){
  return platform?takeBindings('MAXOPERF_TUNNEL_ORIGINS',platformBindingBytes,parsePlatformTunnels,'Invalid managed tunnel origins'):
    takeBindings('MAXOPERF_TUNNEL_ORIGINS',8192,parseTunnelOrigins,'Invalid managed tunnel origins');
}

const maxSecretBytes=65536;

export function parseSecretBindings(bytes:Buffer,platform=false):Record<string,string> {
  try {
    if(bytes.length>(platform?platformBindingBytes:maxSecretBytes))throw Error();
    const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    const values=JSON.parse(raw);
    if(!values||typeof values!=='object'||Array.isArray(values))throw Error();
    const keys=Object.keys(values).sort();
    if(!keys.length||keys.length>(platform?platformBindingCount:32))throw Error();
    for(const key of keys){
      const value=values[key];
      if(!(platform?platformName:/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/).test(key)||['__proto__','prototype','constructor'].includes(key)||
          typeof value!=='string'||!value||value.includes('\0'))throw Error();
    }
    // A round trip also rejects duplicate keys, alternate escapes and trailing data.
    if(JSON.stringify(values,keys)!==raw)throw Error();
    return values;
  } catch {throw Error('Invalid managed secret bindings');}
}

// A Node supervisor's extra stdio pipe is a socket pair on Unix. Never accept
// a file path or a caller-selected descriptor, even with a valid JSON payload.
export async function readManagedSecrets(signal:AbortSignal,platform=false):Promise<Record<string,string>> {
  const bytes=Buffer.alloc(platform?platformBindingBytes:maxSecretBytes);
  let pipe:Socket|undefined;
  try {
    const fd=fstatSync(3);
    if(!fd.isSocket()&&!fd.isFIFO())throw Error();
    pipe=new Socket({fd:3,readable:true,writable:false,signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
    let size=0;
    for await(const chunk of pipe){
      try {
        if(size+chunk.length>bytes.length)throw Error();
        size+=chunk.copy(bytes,size);
      } finally {chunk.fill(0);}
    }
    return parseSecretBindings(bytes.subarray(0,size),platform);
  } catch {throw Error('Invalid managed secret bindings');}
  finally {
    pipe?.destroy();
    bytes.fill(0);
  }
}

export function assignmentFromEnv():Assignment|undefined {
  const {MAXOPERF_RUN_ID:runId,MAXOPERF_RUNNER_ID:runnerId,MAXOPERF_SCENARIO_MANIFEST:manifestPath}=process.env;
  const browserDriver=process.env.MAXOPERF_NATIVE_BROWSER_DRIVER;
  delete process.env.MAXOPERF_NATIVE_BROWSER_DRIVER;
  const nativeApiEngine=process.env.MAXOPERF_NATIVE_API_ENGINE;
  delete process.env.MAXOPERF_NATIVE_API_ENGINE;
  const path=process.env.MAXOPERF_SHARED_SOCKET,token=process.env.MAXOPERF_SHARED_TOKEN;
  const tlsFile=process.env.MAXOPERF_SHARED_TLS_FILE;
  const fd=process.env.MAXOPERF_SHARED_FD;
  delete process.env.MAXOPERF_SHARED_FD;
  delete process.env.MAXOPERF_SHARED_TLS_FILE;
  delete process.env.MAXOPERF_SHARED_SOCKET;
  delete process.env.MAXOPERF_SHARED_TOKEN;
  if(browserDriver===undefined&&nativeApiEngine===undefined&&runId===undefined&&runnerId===undefined&&manifestPath===undefined&&path===undefined&&token===undefined&&tlsFile===undefined&&fd===undefined) return;
  const capture=process.env.MAXOPERF_RUNNER_ERROR_BODY_CAPTURE;
  delete process.env.MAXOPERF_RUNNER_ERROR_BODY_CAPTURE;
  if(capture!==undefined&&capture!=='0'&&capture!=='1')throw Error('Invalid managed capture option');
  const assignment={...(capture==='1'&&{captureErrorBodies:true}),runId:runId??'',runnerId:runnerId??'',manifestPath:manifestPath??''};
  if(browserDriver!==undefined)Object.assign(assignment,{browserDriver});
  if(nativeApiEngine!==undefined)Object.assign(assignment,{nativeApiEngine});
  if(fd!==undefined){
    if(fd!=='4'||path!==undefined||token!==undefined||tlsFile!==undefined)
      throw Error('Invalid shared coordinator descriptor or conflicting binding');
    Object.assign(assignment,{shared:{fd:4}});
  }else if(tlsFile!==undefined){
    if(path!==undefined||token!==undefined)throw Error('Conflicting shared coordinator bindings');
    Object.assign(assignment,{shared:readTlsBinding(tlsFile)});
  }else if(path!==undefined||token!==undefined)Object.assign(assignment,{shared:{path,token}});
  const raw=process.env.MAXOPERF_TRACE_HEADERS;
  if(raw!==undefined){
    delete process.env.MAXOPERF_TRACE_HEADERS;
    try {
      if(raw.length>1024)throw Error();
      Object.assign(assignment,{trace:parseTraceConfig(JSON.parse(raw))});
    } catch {throw Error('Invalid managed trace configuration');}
  }
  const release=process.env.MAXOPERF_RUN_START_RELEASED_AT;
  if(release!==undefined){
    if(!/^[1-9]\d*$/.test(release))throw Error('Invalid managed release time');
    Object.assign(assignment,{releasedAtUnixMs:Number(release)});
  }
  validate(assignment);
  return assignment;
}

// Bind to execution order, even when two executions reference the same scenario.
export async function bindAssignment({plans,project}:Project,input:Assignment) {
  const {runId,runnerId,manifestPath,releasedAtUnixMs,nativeApiEngine,captureErrorBodies}=input;
  validate(input);
  if(plans.some(plan=>plan.controls?.some(node=>controlMode(node.mode)==='runtime'))&&!input.broker)
    throw Error('Managed AI controls require a negotiated decision broker');
  if(plans.some(plan=>plan.browserDriver!==input.browserDriver))
    throw Error('Native browser execution requires a matching driver assignment');
  if(plans.some(plan=>plan.driver!==nativeApiEngine)||
     (nativeApiEngine&&((!input.broker&&plans[0]?.resolution.some(step=>step.mode==='runtime'))||plans.length!==1||plans[0].executor!=='http'||
       !(plans[0].controls?.length||plans[0].resolution.length))))
    throw Error('Native API execution requires a matching HTTP driver and runtime broker');
  const resourceGrant=input.resourceGrant===undefined?undefined:parseResourceGrant(input.resourceGrant);
  if(resourceGrant&&(resourceGrant.runId!==runId||resourceGrant.runnerId!==runnerId||
    input.partition||input.shared||input.broker))throw Error('Incompatible managed MCP resource grant');
  const trace=input.trace===undefined?undefined:parseTraceConfig(input.trace);
  if(trace&&trace.tracestate!=='maxoperf='+runId) throw Error('Managed trace identity mismatch');
  const partition=input.partition&&{...input.partition};
  if(plans.some(({pacing})=>pacing.rampWorkers!==undefined && pacing.rampWorkers!==(partition?.count??1)))
    throw Error('Managed worker count must match rampWorkers on every independently ramped execution');
  const shared=input.shared&&('tls' in input.shared?parseTlsBinding(input.shared):{...input.shared});
  if(shared&&!partition)throw Error('Shared coordinator requires a managed worker partition');
  if(partition){
    if(project.hooks||project.tools||project.mcp||(!shared&&Object.hasOwn(project.variables??{},'shared')))
      throw Error('Worker partitions cannot isolate shared state, project hooks or tools');
    for(const plan of plans){
      if(plan.concurrency*plan.browsers.length<partition.count)
        throw Error('Worker count exceeds users in '+plan.name);
      const {arrivalRate,rampMs,durationMs}=plan.pacing;
      if((plan.controls?.some(node=>controlMode(node.mode)==='runtime')||plan.resolution.some(step=>step.mode==='runtime'))&&(!input.broker||releasedAtUnixMs===undefined))
        throw Error('Partitioned runtime AI requires a managed broker and shared release time');
      if(arrivalRate!==null||rampMs||durationMs!==null){
        if(releasedAtUnixMs===undefined)throw Error('Timed partitions require a shared release time');
        if(durationMs!==null&&Date.now()-releasedAtUnixMs>=durationMs)
          throw Error('Managed release window already ended');
        if(arrivalRate!==null&&!Number.isFinite(1000/arrivalRate*partition.count))
          throw Error('Invalid partition arrivalRate');
      }
    }
  }
  await bindManifest(plans,manifestPath);
  return {...(input.platformRun&&{platformRun:true as const}),runId,runnerId,partition,shared,releasedAtUnixMs,captureErrorBodies,broker:input.broker,trace,...(input.browserDriver&&{browserDriver:input.browserDriver}),...(nativeApiEngine&&{nativeApiEngine}),...(resourceGrant&&{resourceGrant})};
}

export async function bindManifest(plans:Project['plans'],manifestPath:string){
  const entries=parseScenarioManifest(await readFile(manifestPath,'utf8'));
  if(entries.length!==plans.length||entries.length>100)
    throw Error('Managed manifest must cover every execution with a two-digit artifact index');
  for(const entry of entries){
    const {executionIndex,scenarioId,scenarioRef,executor,artifactStem}=entry;
    const plan=plans[executionIndex];
    if(!plan||plan.name!==scenarioRef||plan.executor!==executor||
      !/^scn-[a-f0-9]{10}$/.test(scenarioId)||artifactStem!==String(executionIndex).padStart(2,'0')+'-'+scenarioId)
      throw Error('Managed manifest does not match journey execution '+executionIndex);
    plan.scenarioId=scenarioId;
  }
}
