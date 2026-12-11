import { cpus, freemem, totalmem } from 'node:os';
import { appendFile, open, readFile, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { LifecycleInstance } from '@maxoperf/miniperf-sdk';
import { durationMs } from '../plan.js';
export interface MonitoringSample {source:string; ts:number; metric:string; value:number; unit:'percent'}
export interface MonitoringOptions {artifactsDir:string; onMonitoring?:(sample:MonitoringSample)=>void|Promise<void>}
const object=(value:unknown):value is Record<string,unknown> => !!value && typeof value==='object' && !Array.isArray(value);
const supported=new Set(['cpu','mem','disk-space']);
function cpuTicks() {let idle=0,total=0; for (const core of cpus()) {idle+=core.times.idle; total+=Object.values(core.times).reduce((a,b)=>a+b,0);} return {idle,total};}
async function memoryPercent():Promise<number> {
  const [max,current] = await Promise.all([readFile('/sys/fs/cgroup/memory.max','utf8').catch(()=>''), readFile('/sys/fs/cgroup/memory.current','utf8').catch(()=>'')]);
  const limit=Number(max.trim()), used=Number(current.trim());
  if (max.trim() && current.trim() && Number.isFinite(limit) && limit>0 && Number.isFinite(used) && limit<totalmem()) return used/limit*100;
  return (totalmem()-freemem())/totalmem()*100;
}
export function createMonitoringService(spec:Record<string,unknown>, options:MonitoringOptions):LifecycleInstance {
  for(const name of Object.keys(spec)) if (!['module','run-at','local'].includes(name)) throw new Error(`Unsupported monitoring source: ${name}`);
  if (!Array.isArray(spec.local) || !spec.local.length || spec.local.some(x=>!object(x))) throw new Error('Monitoring requires local source settings');
  const merged=Object.assign({},...spec.local) as Record<string,unknown>;
  if (!Array.isArray(merged.metrics) || !merged.metrics.length || merged.metrics.some(m=>typeof m!=='string')) throw new Error('Monitoring metrics must be a nonempty list');
  const metrics=[...new Set(merged.metrics as string[])].sort();
  const unsupported=metrics.filter(metric=>!supported.has(metric));
  if (unsupported.length) throw new Error(`Unsupported local monitoring metrics: ${unsupported.join(', ')}`);
  if (merged.label!==undefined && typeof merged.label!=='string') throw new TypeError('Monitoring label must be a string');
  if (merged.logging!==undefined && typeof merged.logging!=='boolean') throw new TypeError('Monitoring logging must be boolean');
  const interval=durationMs(merged.interval ?? '1s');
  if (interval<=0) throw new RangeError('Monitoring interval must be positive');
  if (!options.onMonitoring && !merged.logging) throw new Error('Monitoring requires a consumer or CSV logging');
  const label=typeof merged.label==='string' && merged.label ? merged.label : 'local';
  let last=0, previous=cpuTicks(), path:string|undefined;
  return {async prepare() {
    if (merged.logging) for(let n=0;;n++) {
      const candidate=join(options.artifactsDir,`local_monitoring_logs${n ? `-${n}` : ''}.csv`);
      try {const f=await open(candidate,'wx',0o600); try {await f.writeFile(`ts,${metrics.join(',')}\n`);} finally {await f.close();} path=candidate; break;}
      catch(e) {if ((e as NodeJS.ErrnoException).code!=='EEXIST') throw e;}
    }
  }, async check() {
    const now=Date.now(); if (now-last<interval) return false; last=now;
    const data:Record<string,number>={};
    if (metrics.includes('cpu')) {const next=cpuTicks(), delta=next.total-previous.total; if (delta<=0) throw new Error('CPU monitoring has no elapsed sample interval'); data.cpu=(1-(next.idle-previous.idle)/delta)*100; previous=next;}
    if (metrics.includes('mem')) data.mem=await memoryPercent();
    if (metrics.includes('disk-space')) {const fs=await statfs(options.artifactsDir); if (!fs.blocks) throw new Error('Artifact disk capacity unavailable'); data['disk-space']=(1-fs.bavail/fs.blocks)*100;}
    if(path) await appendFile(path,`${Math.round(now/1000)},${metrics.map(m=>data[m]).join(',')}\n`);
    for (const metric of metrics) await options.onMonitoring?.({source:label,ts:now/1000,metric,value:data[metric]!,unit:'percent'});
    return false;
  }};
}
