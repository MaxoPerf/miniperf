import {addAbortListener} from 'node:events';
import {appendFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {LifecycleInstance,MonitorPoll} from '@maxoperf/miniperf-sdk';
import {durationMs} from '../plan.js';
import type {MonitoringOptions,MonitoringSample} from './monitoring.js';
import {prometheusSource} from './prometheus-source.js';
import {storageSource} from './storage-source.js';
import {commandSource} from './command-source.js';
import {apmSource} from './apm-source.js';

type Config=Record<string,unknown>;
type Factory=(kind:string,config:Config,timeoutMs:number)=>MonitorPoll;
const sources:Record<string,Factory>={
  prometheus:prometheusSource,mimir:prometheusSource,loki:prometheusSource,
  elasticsearch:storageSource,influxdb:storageSource,
  datadog:apmSource,dynatrace:apmSource,'new-relic':apmSource,
  command:commandSource,ssh:commandSource,
};
export const signalKinds=new Set(Object.keys(sources));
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

/** One independently paced, non-overlapping poll loop per unique signal. */
export function createSignalClient(kind:string,input:Config,options:MonitoringOptions):LifecycleInstance {
  const {label,metric,unit='unspecified',logging=false,interval='5s',timeout='5s',...settings}=input;
  const source=identifier(label,'label'),name=identifier(metric,'metric');
  if(typeof unit!=='string'||!units.has(unit)||typeof logging!=='boolean')throw Error('Invalid monitor unit or logging setting');
  const intervalMs=period(interval,86400000),timeoutMs=period(timeout,120000);
  const builtin=signalKinds.has(kind);
  if((!builtin||kind==='command'||kind==='ssh'||Object.keys(settings).some(k=>k.endsWith('-env'))) &&
      (!Array.isArray(options.monitorPermissions)||!options.monitorPermissions.includes(kind)))throw Error('Authorize this monitor explicitly with --allow-monitor '+kind);
  if(!options.onMonitoring&&!logging)throw Error('Monitoring requires a consumer or CSV logging');
  let poll=builtin?sources[kind](kind,settings,timeoutMs):undefined;
  const factory=options.monitorSources;
  if(!builtin && (!factory||!Object.hasOwn(factory,kind)||typeof factory[kind]?.create!=='function'))
    throw Error('Invalid monitor source factory');
  const stop=new AbortController();
  let active:Promise<void>|undefined,closing:Promise<void>|undefined,file:string|undefined;
  let pending=false;
  async function sample(signal:AbortSignal){
    if(signal.aborted||pending)return;
    const deadline=new AbortController();
    const limit=builtin?AbortSignal.timeout(timeoutMs):deadline.signal;
    const scoped=AbortSignal.any([signal,limit]);
    let value:number;
    try{
      if(builtin)value=await poll!(scoped);
      else {
        // Only a settled invocation frees this slot. A late value cannot enter
        // a subsequent interval, nor can a stuck source accumulate more calls.
        pending=true;
        const work=Promise.resolve().then(()=>{
          scoped.throwIfAborted();
          return poll!(scoped);
        }).finally(()=>{pending=false;});
        value=await bounded(work,deadline,timeoutMs,scoped);
      }
      scoped.throwIfAborted();
      if(!Number.isFinite(value))throw Error('Invalid measurement');
    }catch{
      if(signal.aborted)return;
      options.onMonitoringGap?.(source,name);
      options.warning?.('Monitor '+source+'.'+name+(limit.aborted?' timed out':' returned no valid measurement'));
      return;
    }
    const row:MonitoringSample={source,metric:name,ts:Date.now()/1000,value,unit:unit as MonitoringSample['unit']};
    if(file)await appendFile(file,[row.ts,value,unit].join(',')+'\n');
    await options.onMonitoring?.(row);
  }
  async function shutdown(){
    stop.abort();
    try {await active;}
    finally {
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
          const created:unknown=factory![kind].create(settings,{timeoutMs});
          if(typeof created!=='function'){
            if(created instanceof Promise)created.catch(()=>{});
            throw Error();
          }
          const candidate=created as MonitorPoll;
          if(candidate.close!==undefined&&typeof candidate.close!=='function')throw Error();
          poll=candidate;
        }catch {throw Error('Invalid monitor source factory or configuration for '+kind);}
      }
      if(logging){
        file=join(options.artifactsDir,'monitor-'+source+'-'+name+'.csv');
        await writeFile(file,'ts,value,unit\n',{flag:'wx',mode:0o600});
      }
    },
    async startup(context){
      if(!poll||active||closing)throw Error('Monitor must be prepared and started once');
      const signal=AbortSignal.any([context.signal,stop.signal]);
      // Take the initial observation before a short workload can finish.
      active=sample(signal);
      await active;
      active=(async()=>{
        while(!signal.aborted){
          try{await delay(intervalMs,undefined,{signal});}catch(error){if(signal.aborted)return;throw error;}
          if(!signal.aborted)await sample(signal);
        }
      })().catch(error=>context.reportFailure(error));
    },
    async check(){return false;},
    shutdown(){return closing??=shutdown();}
  };
}
