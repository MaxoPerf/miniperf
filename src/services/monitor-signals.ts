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

/** One independently paced, non-overlapping poll loop per unique signal. */
export function createSignalClient(kind:string,input:Config,options:MonitoringOptions):LifecycleInstance {
  const {label,metric,unit='unspecified',logging=false,interval='5s',timeout='5s',...settings}=input;
  const source=identifier(label,'label'),name=identifier(metric,'metric');
  if(typeof unit!=='string'||!units.has(unit)||typeof logging!=='boolean')throw Error('Invalid monitor unit or logging setting');
  const intervalMs=period(interval,86400000),timeoutMs=period(timeout,120000);
  const builtin=signalKinds.has(kind);
  if((!builtin||kind==='command'||kind==='ssh'||Object.keys(settings).some(k=>k.endsWith('-env'))) &&
      !options.monitorPermissions?.includes(kind))throw Error('Authorize this monitor explicitly with --allow-monitor '+kind);
  if(!options.onMonitoring&&!logging)throw Error('Monitoring requires a consumer or CSV logging');
  const poll=builtin?sources[kind](kind,settings,timeoutMs):options.monitorSources![kind].create(settings,{timeoutMs});
  if(typeof poll!=='function')throw Error('Invalid monitor source factory');
  const stop=new AbortController();
  let active:Promise<void>|undefined,closed=false,file:string|undefined;
  async function sample(signal:AbortSignal){
    const limit=AbortSignal.timeout(timeoutMs);
    const scoped=AbortSignal.any([signal,limit]);
    let value:number;
    try{
      value=await poll(scoped);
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
  return {
    async prepare(){
      if(logging){
        file=join(options.artifactsDir,'monitor-'+source+'-'+name+'.csv');
        await writeFile(file,'ts,value,unit\n',{flag:'wx',mode:0o600});
      }
    },
    async startup(context){
      const signal=AbortSignal.any([context.signal,stop.signal]);
      // Take the initial observation before a short workload can finish.
      await sample(signal);
      active=(async()=>{
        while(!signal.aborted){
          try{await delay(intervalMs,undefined,{signal});}catch(error){if(signal.aborted)return;throw error;}
          if(!signal.aborted)await sample(signal);
        }
      })().catch(error=>context.reportFailure(error));
    },
    async check(){return false;},
    async shutdown(){
      if(closed)return;
      closed=true;
      stop.abort();
      try{await active;}finally{await poll.close?.();}
    }
  };
}
