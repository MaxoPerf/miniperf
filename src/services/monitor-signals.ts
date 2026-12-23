import {addAbortListener} from 'node:events';
import {appendFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {LifecycleInstance,MonitorObservation,MonitorPoll} from '@maxoperf/miniperf-sdk';
import {durationMs} from '../plan.js';
import {builtinRegistry} from '../plugin-register.js';
import type {GapReason,MonitoringOptions,MonitoringSample,MonitorHealth} from './monitoring.js';
import {prometheusSource} from './prometheus-source.js';
import {storageSource} from './storage-source.js';
import {commandSource} from './command-source.js';
import {apmSource} from './apm-source.js';
import {apmPreset} from './apm-presets.js';
import {isolated} from './monitor-isolation.js';
import type {MonitorSeries,RetryLater} from './monitor-response.js';

type Config=Record<string,unknown>;
type Row=MonitorSeries&{ts?:number;unit?:string};
type Poll=((signal:AbortSignal)=>Promise<number|Row[]>)&{close?:MonitorPoll['close']};
type Factory=(kind:string,config:Config,timeoutMs:number)=>Poll;
const sources:Record<string,Factory>={
  prometheus:prometheusSource,mimir:prometheusSource,loki:prometheusSource,
  elasticsearch:storageSource,influxdb:storageSource,
  datadog:apmSource,dynatrace:apmSource,'new-relic':apmSource,
  command:commandSource,ssh:commandSource,
};
export const signalKinds=new Set(Object.keys(sources));
/** The built-in monitor sources, as entries of the built-in plugin. */
export const monitorContributions=Object.fromEntries(Object.entries(sources).map(([kind,source])=>[kind,
  {create:(config:Config,{timeoutMs}:{timeoutMs:number})=>source(kind,config,timeoutMs)}]));
const {monitorSources}=builtinRegistry({monitorSources:monitorContributions});
const units=new Set(['count','seconds','milliseconds','percent','ratio','bytes/s','unspecified']);

function identifier(value:unknown,field:string){
  if(typeof value!=='string'||!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/.test(value))
    throw Error('Invalid monitor '+field);
  return value;
}
function period(input:unknown,max:number){
  const n=durationMs(input);
  if(!Number.isSafeInteger(n)||n<1||n>max)throw Error('Invalid monitor interval or timeout');
  return n;
}

// Keep the deadline referenced while the host is awaiting an SDK promise.
// A plugin can ignore its AbortSignal, so cancellation must also wake the host.
async function bounded<T>(work:Promise<T>,limit:AbortController,ms:number,scope=limit.signal):Promise<T>{
  let listener:ReturnType<typeof addAbortListener>|undefined;
  const deadline=performance.now()+ms;
  const expire=()=>limit.abort(new DOMException('Monitor deadline exceeded','TimeoutError'));
  const timer=setTimeout(expire,ms);
  try{
    const result=await Promise.race([work,new Promise<never>((_,reject)=>{
      listener=addAbortListener(scope,()=>reject(scope.reason));
    })]);
    // A long synchronous section can delay the timer until after resolution.
    if(performance.now()>=deadline)expire();
    scope.throwIfAborted();
    return result;
  }finally{
    clearTimeout(timer);
    listener?.[Symbol.dispose]();
  }
}

const qualities=new Set(['ok','stale','partial']);
/** Validate what a plugin returned. Anything unusable throws a diagnostic that maps to a gap reason. */
function observations(raw:unknown,intervalMs:number,timeoutMs:number):number|Row[]{
  if(typeof raw==='number'){if(!Number.isFinite(raw))throw Error('Invalid measurement');return raw;}
  const list=Array.isArray(raw)?raw:[raw];
  if(!list.length||list.length>100)throw Error('Invalid measurement');
  const now=Date.now()/1000,rows:Row[]=[];
  for(const item of list){
    if(!item||typeof item!=='object'||Array.isArray(item))throw Error('Invalid measurement');
    const o=item as Partial<MonitorObservation>&Record<string,unknown>;
    if(typeof o.value!=='number'||!Number.isFinite(o.value))throw Error('Invalid measurement');
    if(o.quality!==undefined&&!qualities.has(o.quality))throw Error('Invalid measurement');
    if(o.quality==='partial')throw Error('Partial measurement');
    if(o.quality==='stale')throw Error('Stale measurement');
    if(o.unit!==undefined&&(typeof o.unit!=='string'||!units.has(o.unit)))throw Error('Invalid measurement');
    if(o.ts!==undefined){
      if(typeof o.ts!=='number'||!Number.isFinite(o.ts)||o.ts<=0)throw Error('Invalid measurement');
      // 5 s of clock skew is tolerated. An older sample than two intervals plus the timeout is stale.
      if(o.ts>now+5)throw Error('Measurement is in the future');
      if(o.ts<now-(2*intervalMs+timeoutMs)/1000)throw Error('Stale measurement');
    }
    let series='';
    if(o.labels!==undefined){
      const l=o.labels;
      if(!l||typeof l!=='object'||Array.isArray(l))throw Error('Invalid measurement');
      const pairs=Object.entries(l);
      if(pairs.length>8||pairs.some(([k,v])=>!/^[A-Za-z0-9_.-]{1,32}$/.test(k)||typeof v!=='string'||!/^[A-Za-z0-9_.:/@-]{1,64}$/.test(v)))throw Error('Invalid measurement');
      series=pairs.sort(([a],[b])=>a<b?-1:1).map(([k,v])=>k+'='+v).join(';');
    }
    rows.push({series,value:o.value,ts:o.ts,unit:o.unit});
  }
  if(new Set(rows.map(r=>r.series)).size!==rows.length)throw Error('Invalid measurement');
  return rows;
}

// Sources raise their own diagnostics. Only this category of them is kept or shown.
function gapReason(error:unknown,timedOut:boolean):GapReason|undefined {
  const message=error instanceof Error ? error.message : '';
  if(timedOut||/timed out/i.test(message))return 'timeout';
  if(/in the future/i.test(message))return 'clock-skew';
  if(/stale/i.test(message))return 'stale';
  if(/partial/i.test(message))return 'partial';
  if(/empty result|Expected 1 to/i.test(message))return 'missing';
  if(/invalid (monitoring (response|sample|series)|measurement)|malformed|numeric/i.test(message))return 'malformed';
}

/** One independently paced, non-overlapping poll loop per unique signal. */
export function createSignalClient(kind:string,input:Config,options:MonitoringOptions):LifecycleInstance&{flush(signal:AbortSignal):Promise<void>} {
  const {label,metric,unit=apmPreset(kind,input)?.unit??'unspecified',logging=false,interval='5s',timeout='5s',...settings}=input;
  const source=identifier(label,'label'),name=identifier(metric,'metric');
  if(typeof unit!=='string'||!units.has(unit)||typeof logging!=='boolean')throw Error('Invalid monitor unit or logging setting');
  const intervalMs=period(interval,86400000),timeoutMs=period(timeout,120000);
  const builtin=signalKinds.has(kind);
  if((!builtin||kind==='command'||kind==='ssh'||Object.keys(settings).some(k=>k.endsWith('-env'))) &&
      (!Array.isArray(options.monitorPermissions)||!options.monitorPermissions.includes(kind)))throw Error('Authorize this monitor explicitly with --allow-monitor '+kind);
  if(!options.onMonitoring&&!logging)throw Error('Monitoring requires a consumer or CSV logging');
  let poll:Poll|undefined=builtin?(monitorSources.get('miniperf:'+kind) as typeof monitorContributions[string])
    .create(settings.preset===undefined&&settings.service===undefined?settings:{...settings,unit},{timeoutMs}):undefined;
  const factory=options.monitorSources;
  if(!builtin && (!factory||!Object.hasOwn(factory,kind)||typeof factory[kind]?.create!=='function'))
    throw Error('Invalid monitor source factory');
  const stop=new AbortController();
  let active:Promise<void>|undefined,closing:Promise<void>|undefined,file:string|undefined;
  let pending=false,current:Promise<void>|undefined,failing=0;
  const health:MonitorHealth={source,metric:name,polls:0,failed:0,dropped:0};
  let resumeAt=0;
  const seen=new Set<string>();
  function crashed(){
    health.failed++;
    options.onMonitoringGap?.(source,name);
    options.warning?.('Collector alert: monitor '+source+'.'+name+' threw outside a poll');
  }
  const once=(signal:AbortSignal)=>current??=sample(signal).finally(()=>{current=undefined;});
  async function sample(signal:AbortSignal){
    if(signal.aborted)return;
    if(pending){health.dropped++;return;}
    // The provider's Retry-After also covers the final poll after the work.
    if(Date.now()<resumeAt)return;
    health.polls++;
    const deadline=new AbortController();
    const limit=builtin?AbortSignal.timeout(timeoutMs):deadline.signal;
    const scoped=AbortSignal.any([signal,limit]);
    let value:number|Row[];
    try{
      if(builtin)value=await poll!(scoped);
      else {
        // Only a settled invocation frees this slot. A late value cannot enter
        // a subsequent interval, nor can a stuck source accumulate more calls.
        pending=true;
        const work=Promise.resolve().then(()=>{
          scoped.throwIfAborted();
          return isolated(crashed,()=>poll!(scoped));
        }).finally(()=>{pending=false;});
        value=await bounded(work,deadline,timeoutMs,scoped);
      }
      scoped.throwIfAborted();
      if(!builtin)value=observations(value,intervalMs,timeoutMs);
      else if(!Array.isArray(value)&&!Number.isFinite(value))throw Error('Invalid measurement');
      if(Array.isArray(value)){
        for(const row of value)seen.add(row.series);
        if(seen.size>1000)throw Error('Monitoring series churn limit exceeded');
      }
    }catch(error){
      if(signal.aborted)return;
      const retryAfterMs=(error as RetryLater).retryAfterMs;
      if(retryAfterMs!==undefined){
        health.rateLimited=(health.rateLimited??0)+1;
        resumeAt=Date.now()+retryAfterMs;
      }
      const reason=gapReason(error,limit.aborted);
      if(reason==='clock-skew')health.clockSkew=(health.clockSkew??0)+1;
      options.onMonitoringGap?.(source,name,reason);
      options.warning?.('Monitor '+source+'.'+name+(limit.aborted?' timed out':' returned no valid measurement'+(reason?' ('+reason+')':'')));
      health.failed++;
      if(++failing===3)options.warning?.('Collector alert: monitor '+source+'.'+name+' failed 3 polls in a row');
      return;
    }
    if(failing>=3)options.warning?.('Collector alert cleared: monitor '+source+'.'+name+' recovered');
    failing=0;
    const now=Date.now()/1000;
    const rows:Row[]=Array.isArray(value)?value:[{series:'',value}];
    // A series that stops reporting must not keep passing on its last value.
    const present=new Set(rows.map(row=>row.series));
    for(const series of seen)if(!present.has(series))options.onMonitoringGap?.(source,name+'{'+series+'}','missing');
    for(const {series,value,ts:at,unit:own} of rows){
      const ts=at??now,u=own??unit;
      const row:MonitoringSample={source,metric:series?name+'{'+series+'}':name,ts,value,unit:u as MonitoringSample['unit']};
      if(file)await appendFile(file,[ts,value,u,...(series?[series]:[])].join(',')+'\n');
      await options.onMonitoring?.(row);
    }
  }
  async function shutdown(){
    stop.abort();
    try {await active;await current;}
    finally {
      options.onMonitorHealth?.({...health});
      if(builtin)await poll?.close?.();
      else if(poll?.close){
        const limit=new AbortController();
        try {await bounded(Promise.resolve().then(()=>poll!.close!()),limit,timeoutMs);}
        catch {throw Error('Monitor '+source+'.'+name+' close '+(limit.signal.aborted?'timed out':'failed'));}
      }
    }
  }
  return {
    async prepare(){
      // Open plugin resources only once the lifecycle owns cleanup, including
      // rollback when a later source fails preparation.
      if(!builtin){
        if(poll||closing)throw Error('Monitor already prepared or closed');
        try {
          const created:unknown=isolated(crashed,()=>factory![kind].create(settings,{timeoutMs}));
          if(typeof created!=='function'){
            if(created instanceof Promise)created.catch(()=>{});
            throw Error();
          }
          const candidate=created as MonitorPoll;
          if(candidate.close!==undefined&&typeof candidate.close!=='function')throw Error();
          poll=candidate as Poll;
        }catch {throw Error('Invalid monitor source factory or configuration for '+kind);}
      }
      if(logging){
        file=join(options.artifactsDir,'monitor-'+source+'-'+name+'.csv');
        await writeFile(file,builtin&&settings.reducer==='each'?'ts,value,unit,series\n':'ts,value,unit\n',{flag:'wx',mode:0o600});
      }
    },
    async startup(context){
      if(!poll||active||closing)throw Error('Monitor must be prepared and started once');
      const signal=AbortSignal.any([context.signal,stop.signal]);
      // Take the initial observation before a short workload can finish.
      active=once(signal);
      await active;
      active=(async()=>{
        while(!signal.aborted){
          try{await delay(Math.max(intervalMs,resumeAt-Date.now()),undefined,{signal});}catch(error){if(signal.aborted)return;throw error;}
          if(!signal.aborted)await once(signal);
        }
      })().catch(error=>context.reportFailure(error));
    },
    async check(){return false;},
    // One observation after the work, so a short run cannot miss what it caused.
    async flush(signal){
      if(!poll||closing)return;
      await current;
      await once(AbortSignal.any([signal,stop.signal]));
    },
    shutdown(){return closing??=shutdown();}
  };
}
