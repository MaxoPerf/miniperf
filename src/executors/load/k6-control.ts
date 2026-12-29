import {fetch} from '../../fetch.js';
import type { NativeControlRegistration } from '@maxoperf/miniperf-sdk';

/**
 * Attach only to the caller's isolated native process and only when every scenario
 * supports external control. The local API itself has no authentication. waitForIdle
 * must independently prove that every admitted iteration finished; a status response
 * alone cannot prove a safe drain. Timeouts may leave the process paused.
 */
export async function createK6Control(options: {origin:string; maxVUs:number; externallyControlled?:boolean; waitForIdle?: (signal:AbortSignal) => Promise<void>; signal?:AbortSignal}): Promise<NativeControlRegistration> {
  const origin=new URL(options.origin);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !origin.port || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('k6 control requires a dedicated IPv4 loopback origin');
  if (!Number.isSafeInteger(options.maxVUs) || options.maxVUs < 1) throw new Error('Invalid k6 VU limit');
  if (!options.externallyControlled) throw new Error('Live control requires an externally-controlled k6 scenario');
  const endpoint=new URL('/v1/status',origin);
  async function request(init:RequestInit,signal:AbortSignal):Promise<Record<string,unknown>> {
    const response=await fetch(endpoint,{...init,signal,redirect:'error'});
    if (!response.ok) throw new Error(`k6 control HTTP ${response.status}`);
    const body:unknown=await response.json();
    if (!body || typeof body !== 'object' || !('data' in body)) throw new Error('Invalid k6 status response');
    const data=(body as {data?:{attributes?:unknown}}).data;
    if (!data?.attributes || typeof data.attributes !== 'object') throw new Error('Invalid k6 status attributes');
    return data.attributes as Record<string,unknown>;
  }
  const startupSignal=options.signal ? AbortSignal.any([options.signal,AbortSignal.timeout(2000)]) : AbortSignal.timeout(2000);
  const startup=await request({method:'GET'},startupSignal);
  if (startup.running !== true || typeof startup.vus !== 'number' || typeof startup['vus-max'] !== 'number' || !Number.isSafeInteger(startup['vus-max']) || startup['vus-max'] < 1) throw new Error('Native k6 current and maximum VUs are unavailable');
  return {
    async snapshot(signal) {
      const status=await request({method:'GET'},signal);
      if(status.running!==true)throw new Error('Native k6 process is no longer running');
      if(!Number.isSafeInteger(status.vus) || Number(status.vus)<0 || !Number.isSafeInteger(status['vus-max']) || Number(status['vus-max'])<1 || typeof status.paused!=='boolean')throw new Error('Invalid k6 live status');
      return status;
    },
    capabilities:options.waitForIdle ? [{kind:'concurrency'},{kind:'pause'},{kind:'resume'}] : [{kind:'concurrency',direction:'increase-only'}],
    async apply(command,signal) {
      const current=await request({method:'GET'},signal);
      if (current.running === false) return {status:'partial',observed:current,reason:'Native process is no longer running'};
      if (typeof current.vus !== 'number' || typeof current['vus-max'] !== 'number' || typeof current.paused !== 'boolean') throw new Error('Invalid k6 live status');
      let attributes:Record<string,unknown>;
      const shrinking=command.kind==='concurrency' && typeof command.target==='number' && command.target < current.vus;
      if (command.kind==='concurrency') {
        if (!Number.isSafeInteger(command.target) || command.target! < 1 || command.target! > Math.min(options.maxVUs,current['vus-max'] as number)) return {status:'rejected',observed:current,reason:'Requested VUs exceed the configured native range'};
        attributes={vus:command.target};
      } else if (command.kind==='pause' || command.kind==='resume') attributes={paused:command.kind==='pause'};
      else return {status:'rejected',observed:current,reason:'Unsupported native control'};
      if ((shrinking || command.kind==='pause') && !options.waitForIdle) return {status:'rejected',observed:current,reason:'Safe drain requires an in-flight observer'};
      const patch=async (value:Record<string,unknown>) => request({method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({data:{id:'default',type:'status',attributes:value}})},signal);
      if (shrinking) {
        if (!current.paused) await patch({paused:true});
        await options.waitForIdle!(signal);
        await patch(attributes);
        if (!current.paused) await patch({paused:false});
      } else {
        await patch(attributes);
        if (command.kind==='pause') await options.waitForIdle!(signal);
      }
      for (;;) {
        const status=await request({method:'GET'},signal);
        if (status.running === false) return {status:'partial',observed:status,reason:'Native process is no longer running'};
        if ('vus' in attributes ? status.vus === attributes.vus : status.paused === attributes.paused) return {status:'applied',observed:status};
        await new Promise<void>((resolve,reject)=>{
          if (signal.aborted) {reject(signal.reason);return;}
          const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},25);
          const abort=()=>{clearTimeout(timer);reject(signal.reason);};
          signal.addEventListener('abort',abort,{once:true});
        });
      }
    },
  };
}
