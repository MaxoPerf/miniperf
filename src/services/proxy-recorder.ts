import { open, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { SaxesParser } from 'saxes';
import type { LifecycleContext, LifecycleInstance } from '@maxoperf/miniperf-sdk';
import { providerEndpoint, providerAuth } from './hosted.js';
import type { ShellOptions } from './shell.js';

export const recordingProxy = Symbol('run recording proxy');
export interface RecorderScope { address?: string; label?: string; unsupported?: string[] }

/** Applied only at the workload spawn, after prerequisite and control traffic. */
export function recordingEnvironment(context: LifecycleContext, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const address = (context as LifecycleContext & {[recordingProxy]?: string})[recordingProxy];
  if (!address) return base;
  const env = {...base, http_proxy:address, https_proxy:address, HTTP_PROXY:address, HTTPS_PROXY:address,
    CHROMIUM_USER_FLAGS:`--proxy-server=${address}`};
  for (const key of ['XDG_CURRENT_DESKTOP','DESKTOP_SESSION','GNOME_DESKTOP_SESSION_ID','KDE_FULL_SESSION']) delete (env as NodeJS.ProcessEnv)[key];
  return env;
}

/** Keep Python-to-driver commands and Selenium Manager off the recording relay. */
export function seleniumEnvironment(context: LifecycleContext, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const address = (context as LifecycleContext & {[recordingProxy]?: string})[recordingProxy];
  const env = {...base};
  for (const key of Object.keys(env)) {
    if (key.toUpperCase()==='MINIPERF_SELENIUM_RECORDER') delete env[key];
  }
  if (address) {
    env.MINIPERF_SELENIUM_RECORDER=address;
    const exclusions = new Set(['localhost','127.0.0.1','::1']);
    for (const key of Object.keys(env)) {
      if (key.toUpperCase()!=='NO_PROXY') continue;
      for (const host of env[key]?.split(',') ?? []) if (host.trim()) exclusions.add(host.trim());
      delete env[key];
    }
    env.no_proxy=env.NO_PROXY=[...exclusions].join(',');
  }
  return env;
}

type Dict = Record<string, unknown>;
const isObject = (value:unknown):value is Dict => !!value && typeof value === 'object' && !Array.isArray(value);
const leases = new Set<string>();

function proxyAddress(info:unknown):string {
  if (!isObject(info) || 'username' in info || 'password' in info) throw new Error('Recorder requires an unauthenticated recording proxy');
  const {host, port} = info;
  if (typeof host !== 'string' || !/^(?:[a-z0-9.-]+|\[[0-9a-f:]+\])$/i.test(host) ||
      !/^\d+$/.test(String(port)) || Number(port)<1 || Number(port)>65535) throw new Error('Recorder returned an invalid proxy address');
  return new URL(`http://${host}:${port}`).origin;
}

async function request(url:string, headers:Record<string,string>, method:string, body:unknown, signal:AbortSignal, raw=false) {
  const budget = raw ? 32 * 1024 * 1024 : 256 * 1024;
  for (let attempt=0;;attempt++) {
    signal.throwIfAborted();
    let response:Response | undefined;
    try {
      response = await fetch(url,{headers,method,body:body===undefined ? undefined : JSON.stringify(body),redirect:'manual',signal});
    } catch {signal.throwIfAborted();}
    if (response?.ok && response.body) {
      const reader=response.body.getReader(), chunks:Uint8Array[]=[];
      let size=0;
      try {
        for (;;) {
          const {done,value}=await reader.read();
          if (done) return Buffer.concat(chunks).toString('utf8');
          size+=value.length;
          if (size>budget) throw new Error('Recorder response exceeds size limit');
          chunks.push(value);
        }
      } finally {await reader.cancel(); reader.releaseLock();}
    }
    await response?.body?.cancel();
    if (response?.ok) return '';
    if (attempt>=9 || (response && response.status!==429 && response.status<500)) {
      throw new Error(response ? `Recorder request failed (HTTP ${response.status})` : 'Recorder connection failed');
    }
    await sleep(Math.min(1000 * 1.5 ** attempt,5000),undefined,{signal});
  }
}

function inspectJmx(text:string) {
  const parser=new SaxesParser();
  let root:string|undefined, sampler=false;
  parser.on('doctype',()=>{throw new Error('Recorder returned an unsupported XML document type');});
  parser.on('opentag',tag=>{root ??= tag.name; if (tag.name.startsWith('HTTPSampler')) sampler=true;});
  try {parser.write(text).close();} catch {throw new Error('Recorder returned invalid JMX XML');}
  if (root!=='jmeterTestPlan') throw new Error('Recorder returned a non-JMX document');
  return sampler;
}

// Explicit outputs are published by rename. Compare parent directories,
// including aliases, without following a link in the final filename.
async function sameOutput(a:string, b:string) {
  const key=(value:string)=>process.platform==='win32' ? value.toLowerCase() : value;
  if (key(basename(a))!==key(basename(b))) return false;
  const [left,right]=await Promise.all([realpath(dirname(a)),realpath(dirname(b))]);
  return key(left)===key(right);
}

async function saveJmx(path:string|undefined, directory:string, label:string, suffix:string, text:string, reserved?:string) {
  if (path) {
    const temporary=join(dirname(path),`.${basename(path)}.${randomUUID()}.tmp`);
    const file=await open(temporary,'wx',0o600);
    try {try {await file.writeFile(text);} finally {await file.close();} await rename(temporary,path);}
    finally {await rm(temporary,{force:true});}
    return path;
  }
  for (let index=0;;index++) {
    const name=join(directory,`${label}${index ? '-'+index : ''}.${suffix}.jmx`);
    if (reserved && await sameOutput(name,reserved)) continue;
    let file;
    try {file=await open(name,'wx',0o600);}
    catch (error) {if ((error as NodeJS.ErrnoException).code==='EEXIST') continue; throw error;}
    try {await file.writeFile(text);} catch (error) {await rm(name,{force:true});throw error;} finally {await file.close();}
    return name;
  }
}

export function createProxyRecorder(spec:Dict, options:ShellOptions & {toolSettings?:Dict; provisioning?:string; recorder?:RecorderScope; keyboardInterrupt?:()=>boolean}):LifecycleInstance {
  const idle={check:()=>false};
  if (spec['run-at']!==undefined && spec['run-at']!==(options.provisioning??'local')) return idle;
  const settings=options.moduleSettings ?? {}, global=options.toolSettings?.blazemeter;
  const provider=isObject(global) ? global : {};
  const token=settings.token ?? provider.token;
  if (typeof token!=='string' || !token.trim()) throw new Error('Configure an API token in the proxy2jmx or blazemeter module');
  if (options.provisioning && options.provisioning!=='local') throw new Error('Recorder requires local provisioning');
  if (!['linux','win32'].includes(process.platform)) throw new Error('Recorder workload proxy integration requires Linux or Windows');
  const scope=options.recorder;
  if (!scope) throw new Error('Recorder requires a run-owned workload scope');
  if (scope.unsupported?.length) throw new Error(`Recorder workload environment unavailable for ${scope.unsupported.join(', ')}`);
  if ((settings.address ?? provider.address) !== undefined && typeof (settings.address ?? provider.address)!=='string') throw new Error('Invalid recorder API address');
  const api=providerEndpoint(settings.address ?? provider.address,'https://a.blazemeter.com')+'/api/latest/proxy';
  const origin=new URL(api).origin;
  const headers={...providerAuth(token),'X-Client-Id':'miniperf'};
  const outputPath=(key:string) => {
    const value=spec[key] ?? settings[key];
    if (value==null || value==='') return undefined;
    if (typeof value!=='string') throw new Error(`Recorder ${key} must be a path`);
    return resolve(options.projectDir,value);
  };
  const simple=outputPath('simple-output'), smart=outputPath('smart-output');
  if (simple && simple===smart) throw new Error('Recorder simple and smart output paths must differ');
  const label=scope.label ? 'generated_'+scope.label.replace(/[^\w.-]/g,'_').slice(0,128) : 'generated';
  let lease:string|undefined;
  let state:'idle'|'starting'|'active'|'recorded'='idle';
  async function call(path:string,signal:AbortSignal,method='GET',body?:unknown) {
    const text=await request(api+path,{...headers,...(body===undefined ? {} : {'Content-Type':'application/json'})},method,body,signal);
    let value:unknown;
    try {value=text ? JSON.parse(text) : {};} catch {throw new Error('Recorder returned invalid JSON');}
    if (!isObject(value) || value.error) throw new Error('Recorder API rejected request');
    return value.result;
  }
  async function download(smartMode:boolean) {
    const signal=AbortSignal.timeout(60000);
    const ref=await call('/download?format=jmx&smart='+smartMode,signal);
    if (typeof ref!=='string') throw new Error('Recorder returned an invalid download reference');
    let url:URL;
    try {url=new URL(ref);} catch {throw new Error('Recorder returned an invalid download reference');}
    if (url.origin!==origin || url.username || url.password) throw new Error('Recorder download must use the configured API origin');
    const text=await request(url.href,{'X-Api-Key':token as string,'X-Client-Id':'miniperf'},'GET',undefined,signal,true);
    const hasSampler=inspectJmx(text);
    const path=await saveJmx(smartMode ? smart : simple, options.artifactsDir,label,smartMode ? 'smart' : 'simple',text,smartMode ? undefined : smart);
    options.output(`Saved recorder ${smartMode ? 'smart' : 'simple'} JMX to ${path}`);
    if (smartMode && !hasSampler) options.output('WARNING: Recorder smart JMX contains no HTTP samplers');
  }
  return {
    ...idle,
    async prepare(context) {
      if (simple && smart && await sameOutput(simple,smart)) throw new Error('Recorder simple and smart output paths must differ');
      const signal=AbortSignal.any([context.signal,AbortSignal.timeout(60000)]);
      let info=await call('',signal);
      if (info===null) info=await call('',signal,'POST',{auth:false,shipId:null});
      const address=proxyAddress(info);
      if (leases.has(address)) throw new Error('Recording proxy already in use by another local run');
      leases.add(address); lease=address;
      if (isObject(info) && info.status==='active') await call('/recording/stop',signal,'POST');
      await call('/recording/clear',signal,'POST');
    },
    async startup(context) {
      state='starting';
      await call('/recording/start',AbortSignal.any([context.signal,AbortSignal.timeout(60000)]),'POST');
      state='active';
      scope.address=lease;
    },
    async shutdown() {
      if (state!=='starting' && state!=='active') return;
      const confirmed=state==='active';
      state='idle';
      delete scope.address;
      // Even an interrupted start may have reached the account recorder.
      await call('/recording/stop',AbortSignal.timeout(60000),'POST');
      if (confirmed) state='recorded';
    },
    async postProcess() {
      if (!lease) return;
      const owned=lease;
      lease=undefined;
      try {
        if (state!=='recorded') return;
        const reason=options.stopReason();
        if ((reason.exitCode===0 && reason.message===undefined) || options.keyboardInterrupt?.()) {
          await download(false); await download(true);
        }
      } finally {leases.delete(owned);}
    },
  };
}
