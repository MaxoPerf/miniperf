import { cpus, freemem, totalmem } from 'node:os';
import { appendFile, open, readFile, readdir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import {createSignalClient,signalKinds} from './monitor-signals.js';
import type { MonitorSourceFactory, LifecycleContext, LifecycleInstance } from '@maxoperf/miniperf-sdk';
import { durationMs } from '../plan.js';
import { createServerAgentClient } from './server-agent.js';
import { createGraphiteClient } from './graphite.js';
import { derivedRules, withDerived } from '../monitor-derived.js';
export interface MonitoringSample {source:string; ts:number; metric:string; value:number; unit:'percent'|'bytes/s'|'count'|'ratio'|'seconds'|'milliseconds'|'unspecified'}
/** Why an observation is absent. A failed request with no finer cause has none. */
export const gapReasons=['timeout','stale','clock-skew','partial','missing','malformed'] as const;
export type GapReason=typeof gapReasons[number];
export interface MonitorHealth {source:string;metric:string;polls:number;failed:number;dropped:number;rateLimited?:number;clockSkew?:number}
export interface MonitoringOptions {
  monitorSources?:Readonly<Record<string,MonitorSourceFactory>>;
  monitorPermissions?:readonly string[];
  onMonitoringGap?:(source:string,metric:string,reason?:GapReason)=>void;
  onMonitorHealth?:(health:MonitorHealth)=>void;
  artifactsDir:string; onMonitoring?:(sample:MonitoringSample)=>void|Promise<void>; engineLoop?:()=>number; warning?:(message:string)=>void}
const object=(value:unknown):value is Record<string,unknown> => !!value && typeof value==='object' && !Array.isArray(value);
const supported=new Set(['cpu','mem','disk-space','bytes-recv','bytes-sent','disk-read','disk-write','conn-all','engine-loop']);
function cpuTicks() {let idle=0,total=0; for (const core of cpus()) {idle+=core.times.idle; total+=Object.values(core.times).reduce((a,b)=>a+b,0);} return {idle,total};}
async function memoryPercent():Promise<number> {
  const [max,current] = await Promise.all([readFile('/sys/fs/cgroup/memory.max','utf8').catch(()=>''), readFile('/sys/fs/cgroup/memory.current','utf8').catch(()=>'')]);
  const limit=Number(max.trim()), used=Number(current.trim());
  if (max.trim() && current.trim() && Number.isFinite(limit) && limit>0 && Number.isFinite(used) && limit<totalmem()) return used/limit*100;
  return (totalmem()-freemem())/totalmem()*100;
}
/** Byte counters are kept per device: interfaces and disks come and go during a run. */
interface Counters {bytes:Record<string,Map<string,number>>; connections?:number}
async function counters(metrics:string[]):Promise<Counters> {
  const data:Counters={bytes:{}};
  if (metrics.some(x=>['bytes-recv','bytes-sent','disk-read','disk-write','conn-all'].includes(x)) && process.platform!=='linux') throw new Error('Requested system counters require Linux');
  if(metrics.includes('bytes-recv') || metrics.includes('bytes-sent')) {
    const lines=(await readFile('/proc/net/dev','utf8')).split('\n').slice(2),rx=new Map<string,number>(),tx=new Map<string,number>();
    for(const line of lines) {const idx=line.indexOf(':');if(idx<0)continue;const name=line.slice(0,idx).trim(),values=line.slice(idx+1).trim().split(/\s+/).map(Number);if(values.length<16 || values.some(v=>!Number.isFinite(v))) throw new Error('Invalid network counters');rx.set(name,values[0]!);tx.set(name,values[8]!);}
    data.bytes['bytes-recv']=rx; data.bytes['bytes-sent']=tx;
  }
  if(metrics.includes('disk-read') || metrics.includes('disk-write')) {
    const devices=new Set(await readdir('/sys/block')),read=new Map<string,number>(),write=new Map<string,number>();
    for(const line of (await readFile('/proc/diskstats','utf8')).trim().split('\n')) {const fields=line.trim().split(/\s+/);if(!devices.has(fields[2]!))continue;const a=Number(fields[5]),b=Number(fields[9]);if(!Number.isFinite(a)||!Number.isFinite(b)) throw new Error('Invalid disk counters');read.set(fields[2]!,a*512);write.set(fields[2]!,b*512);}
    data.bytes['disk-read']=read;data.bytes['disk-write']=write;
  }
  if(metrics.includes('conn-all')) {
    let count=0;
    for(const name of ['tcp','tcp6','udp','udp6','unix']) {const content=await readFile(`/proc/net/${name}`,'utf8');count+=Math.max(0,content.trim().split('\n').length-1);}
    data.connections=count;
  }
  return data;
}
const factories: Record<string, (config:Record<string,unknown>, options:MonitoringOptions)=>LifecycleInstance> = {
  graphite: createGraphiteClient,
  'server-agent': createServerAgentClient,
};

export function createMonitoringService(spec:Record<string,unknown>, input:MonitoringOptions):LifecycleInstance&{flush(signal:AbortSignal):Promise<void>} {
  const rules=derivedRules(spec.derived),options=withDerived(rules,input);
  const sources:(LifecycleInstance&{flush?(signal:AbortSignal):Promise<void>})[]=[];
  const series=new Set<string>();
  for (const [name, configs] of Object.entries(spec)) {
    if (name==='workspace') throw Error('Workspace APM references run only with provisioning: maxoperf');
    if (name==='replay') {
      if(typeof configs!=='boolean') throw Error('Monitoring replay must be boolean');
      continue;
    }
    if (name==='module' || name==='run-at' || name==='criteria' || name==='derived') continue;
    if (signalKinds.has(name) || Object.hasOwn(options.monitorSources??{},name)) {
      if(!Array.isArray(configs)||!configs.length)throw Error('Monitoring '+name+' requires a list of source settings');
      for(const config of configs){
        if(!object(config))throw Error('Invalid monitor definition');
        const id=JSON.stringify([config.label,config.metric]);
        if(series.has(id))throw Error('Duplicate monitor label and metric');
        // Each signal is its own query loop, so their number bounds concurrency and memory.
        if(series.size>=256)throw Error('Monitoring accepts up to 256 signals');
        series.add(id);
        sources.push(createSignalClient(name,config,options));
      }
      continue;
    }
    if (name!=='local' && !Object.hasOwn(factories,name)) throw new Error(`Unsupported monitoring source: ${name}`);
    if (!Array.isArray(configs) || configs.some(config=>!object(config))) throw new Error(`Monitoring ${name} requires a list of source settings`);
    if (!configs.length) continue;
    if (name==='local') sources.push(createLocalClient(Object.assign({},...configs),options));
    else for (const config of configs) sources.push(factories[name]!(config,options));
  }
  if (!sources.length) throw new Error('Monitoring requires source settings');
  const prepared:LifecycleInstance[]=[];
  let stopped=false;
  async function shutdown(context:LifecycleContext) {
    stopped=true;
    const results=await Promise.allSettled(prepared.splice(0).reverse().map(async client=>client.shutdown?.(context)));
    for (const result of results) if (result.status==='rejected') throw result.reason;
  }
  return {
    async prepare(context) {
      try {
        for (const client of sources) { prepared.push(client); await client.prepare?.(context); }
      } catch (error) {
        try { await shutdown(context); } catch (cleanup) { throw new AggregateError([error,cleanup],'Monitoring preparation and cleanup failed'); }
        throw error;
      }
    },
    async startup(context) { for (const client of sources) await client.startup?.(context); },
    async check(context) {
      for (const client of sources) {
        if (stopped || context.signal.aborted) break;
        await client.check(context);
      }
      return false;
    },
    async flush(signal) { if(!stopped) await Promise.all(sources.map(client=>client.flush?.(signal))); },
    shutdown,
  };
}

function createLocalClient(merged:Record<string,unknown>, options:MonitoringOptions):LifecycleInstance&{flush(signal:AbortSignal):Promise<void>} {
  if (!Array.isArray(merged.metrics) || !merged.metrics.length || merged.metrics.some(m=>typeof m!=='string')) throw new Error('Monitoring metrics must be a nonempty list');
  const metrics=[...new Set(merged.metrics as string[])].sort();
  const unsupported=metrics.filter(metric=>!supported.has(metric));
  if (unsupported.length) throw new Error(`Unsupported local monitoring metrics: ${unsupported.join(', ')}`);
  if (merged.label!==undefined && typeof merged.label!=='string') throw new TypeError('Monitoring label must be a string');
  if (merged.logging!==undefined && typeof merged.logging!=='boolean') throw new TypeError('Monitoring logging must be boolean');
  const interval=durationMs(merged.interval ?? '1s');
  if (interval<=0) throw new RangeError('Monitoring interval must be positive');
  if (metrics.includes('engine-loop') && !options.engineLoop) throw new Error('Engine loop monitoring requires a measured loop consumer');
  if (!options.onMonitoring && !merged.logging) throw new Error('Monitoring requires a consumer or CSV logging');
  const label=typeof merged.label==='string' && merged.label ? merged.label : 'local';
  let last=0, previous=cpuTicks(), previousCounters:Counters={bytes:{}}, previousTime=0, path:string|undefined, running:Promise<boolean>|undefined;
  return {async prepare() {
    previousCounters=await counters(metrics); previousTime=Date.now();
    if (merged.logging) for(let n=0;;n++) {
      const candidate=join(options.artifactsDir,`local_monitoring_logs${n ? `-${n}` : ''}.csv`);
      try {const f=await open(candidate,'wx',0o600); try {await f.writeFile(`ts,${metrics.join(',')}\n`);} finally {await f.close();} path=candidate; break;}
      catch(e) {if ((e as NodeJS.ErrnoException).code!=='EEXIST') throw e;}
    }
  }, check() { return running ??= measure(interval).finally(()=>{running=undefined;}); },
  // A reading this recent is current. Rates and CPU need elapsed time between two readings.
  async flush() { await running; await (running=measure(Math.min(interval,100)).finally(()=>{running=undefined;})); }};
  async function measure(minimum:number) {
    const now=Date.now(); if (now-last<minimum || (metrics.some(key=>['bytes-recv','bytes-sent','disk-read','disk-write'].includes(key)) && now<=previousTime)) return false; last=now;
    const data:Record<string,number>={};
    const current=await counters(metrics), seconds=(now-previousTime)/1000;
    for(const key of ['bytes-recv','bytes-sent','disk-read','disk-write']) if(metrics.includes(key)) {
      const after=current.bytes[key], before=previousCounters.bytes[key];
      if(seconds<=0 || !after || !before) throw new Error(`Counter unavailable: ${key}`);
      // Only devices in both readings count. One that left, joined or restarted its counter adds nothing.
      let total=0; for(const [device,value] of after) total+=Math.max(0,value-(before.get(device) ?? value));
      data[key]=total/seconds;
    }
    if(metrics.includes('conn-all')) data['conn-all']=current.connections!;
    if(metrics.includes('engine-loop')) {const value=options.engineLoop!();if(!Number.isFinite(value)||value<0) throw new Error('Engine loop measurement unavailable');data['engine-loop']=value;}
    previousCounters=current;previousTime=now;
    if (metrics.includes('cpu')) {const next=cpuTicks(), delta=next.total-previous.total; if (delta<=0) throw new Error('CPU monitoring has no elapsed sample interval'); data.cpu=(1-(next.idle-previous.idle)/delta)*100; previous=next;}
    if (metrics.includes('mem')) data.mem=await memoryPercent();
    if (metrics.includes('disk-space')) {const fs=await statfs(options.artifactsDir); if (!fs.blocks) throw new Error('Artifact disk capacity unavailable'); data['disk-space']=(1-fs.bavail/fs.blocks)*100;}
    if(path) await appendFile(path,`${Math.round(now/1000)},${metrics.map(m=>data[m]).join(',')}\n`);
    for (const metric of metrics) await options.onMonitoring?.({source:label,ts:now/1000,metric,value:data[metric]!,unit:metric==='conn-all'?'count':metric==='engine-loop'?'ratio':['bytes-recv','bytes-sent','disk-read','disk-write'].includes(metric)?'bytes/s':'percent'});
    return false;
  }
}
