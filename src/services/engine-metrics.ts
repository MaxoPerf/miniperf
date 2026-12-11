import type {Socket} from 'socket.io-client';
import {durationMs} from '../plan.js';
import type {MonitoringSample} from './monitoring.js';
import type {ResultAggregator} from '../results.js';
import type {Reporter} from '@maxoperf/miniperf-sdk';

type Settings=Record<string,unknown>;
type Id=string|number;
type Metadata={type:'engine-health';source:string;entityId:Id;masterId?:Id;calibrationId?:Id;calibrationStepId?:Id};
type Bag={timestamp:number;metadata:Metadata;values:Record<string,number>};
export type MonitoringReporter=Reporter & {recordMonitoring?(sample:MonitoringSample):void; checkMetrics?():Promise<boolean>};
const names:Record<string,string>={cpu:'cpu',mem:'mem','bytes-recv':'network_io','engine-loop':'busy_taurus','conn-all':'connections','disk-space':'disk_space'};

function optionalId(value:unknown,field:string):Id|undefined {
  if(value===undefined || value===null) return undefined;
  if((typeof value==='number' && Number.isSafeInteger(value) && value>0) ||
     (typeof value==='string' && /^[a-zA-Z0-9_-]{1,256}$/.test(value))) return value;
  throw Error(`Invalid engine metrics ${field}`);
}
function milliseconds(value:unknown,field:string):number {
  const ms=durationMs(value);
  if(!Number.isSafeInteger(ms) || ms<1 || ms>2147483647) throw Error(`Invalid engine metrics ${field}`);
  return ms;
}
function metricBags(raw:MonitoringSample[],scope:Omit<Metadata,'source'>) {
  const groups=new Map<string,Bag>();
  for (const {source,ts,metric,value} of raw) {
    const name=metric.toLowerCase().startsWith('net') ? 'network_io' : Object.hasOwn(names,metric) ? names[metric] : undefined;
    if(!name) continue;
    const timestamp=Math.floor(ts*1000),key=JSON.stringify([source,timestamp]);
    if(!Number.isSafeInteger(timestamp)||timestamp<0||!Number.isFinite(value)) throw Error('Invalid engine metric measurement');
    let bag=groups.get(key);
    if(!bag) {bag={timestamp,metadata:{...scope,source},values:{}};groups.set(key,bag);}
    bag.values[name]=value;
  }
  return [...groups.values()].sort((a,b)=>a.timestamp-b.timestamp);
}
export function createEngineMetricsReporter(spec:Settings,settings:Settings,results:ResultAggregator,address:string):MonitoringReporter {
  const sessionId=optionalId(spec['session-id'],'session-id'),signature=spec.signature;
  if(!sessionId || typeof signature!=='string' || !signature || /[^\x21-\x7e]/.test(signature)) throw Error('Engine metrics require a session-id and signature');
  if(spec['send-data']!==false || settings['send-monitoring'] || spec['upload-artifacts'] || spec['public-report']) throw Error('Existing-session metrics require send-data: false and support engine telemetry only');
  if(settings['happysocks-verify-ssl']===false) throw Error('Engine metrics require TLS verification');
  for(const field of ['send-concurrency-metric','happysocks-use-clickhouse']) if(settings[field]!==undefined && typeof settings[field]!=='boolean') throw Error(`Invalid engine metrics ${field}`);
  const headers={'x-auth-token':signature,'x-bzm-session':String(sessionId)};
  const masterId=optionalId(spec['master-id'],'master-id'),calibrationId=optionalId(spec['calibration-id'],'calibration-id'),calibrationStepId=optionalId(spec['calibration-step-id'],'calibration-step-id');
  const scope={type:'engine-health' as const,entityId:sessionId,...(masterId && {masterId}),...(calibrationId && {calibrationId}),...(calibrationStepId && {calibrationStepId})};
  const limit=settings['monitoring-buffer-limit'] ?? 500;
  if(typeof limit!=='number' || !Number.isSafeInteger(limit) || limit<=0 || limit>100000) throw Error('monitoring-buffer-limit must be between 1 and 100000');
  const interval=milliseconds(settings['engine-metrics-send-interval'] ?? 5,'send interval');
  const connectMs=milliseconds(settings['happysocks-connect-timeout'] ?? 7,'connect timeout');
  const ackMs=milliseconds(settings['happysocks-request-timeout'] ?? 10,'acknowledgement timeout');
  const target=new URL(address),namespace=settings['happysocks-use-clickhouse']?'/v1/engine-ch':'/v1/engine';
  let socket:Socket|undefined, final:Promise<void>|undefined;
  const raw:MonitoringSample[]=[];
  let next=0, lastDispatch=performance.now();
  function takeMetrics() {
    const items=next ? raw.slice(next).concat(raw.slice(0,next)) : raw.slice();
    raw.length=0;next=0;
    return metricBags(items,scope);
  }
  async function send(event:string,items:unknown[]) {
    if(!items.length) return;
    if(!socket) {
      const {io}=await import('socket.io-client');
      socket=io(target.origin+namespace,{path:target.pathname.replace(/\/$/,'')+'/api-ws',transports:['websocket'],extraHeaders:headers,
        autoConnect:false,forceNew:true,reconnection:false,timeout:connectMs});
      const client=socket;
      await new Promise<void>((resolve,reject)=>{
        const failure=()=>{clearTimeout(timer);client.close();reject(Error('Engine metrics connection failed'));};
        const timer=setTimeout(failure,connectMs);
        client.once('connect_error',failure);
        client.once('connect',()=>{clearTimeout(timer);client.off('connect_error',failure);resolve();});
        client.connect();
      });
    }
    if(!socket.connected) throw Error('Engine metrics peer disconnected');
    const ack=await socket.timeout(ackMs).emitWithAck(event,items).catch(()=>{throw Error('Engine metrics acknowledgement unavailable');});
    if(ack?.error) throw Error('Engine metrics peer rejected batch');
  }
  return {
    recordMonitoring(sample) {
      if(raw.length<limit) raw.push(sample);
      else {raw[next]=sample;next=(next+1)%limit;}
    },
    async checkMetrics() {
      if(raw.length && performance.now()-lastDispatch>=interval) {
        lastDispatch=performance.now();await send('metrics',takeMetrics());
      }
      return false;
    },
    flush(){return final ??= (async()=>{
      try {
        await send('metrics',takeMetrics());
        if(settings['send-concurrency-metric']) {
          const points=results.reportingIntervals(true).filter(point=>point.concurrency!==null)
            // The combined gauge becomes authoritative after replay and live rows converge.
            .sort((a,b)=>a.timestampMs-b.timestampMs)
            .map(point=>({timestamp:point.timestampMs,concurrency:point.concurrency,metadata:{sessionId,masterId:masterId ?? null}}));
          for(let offset=0;offset<points.length;offset+=limit) {
            await send('concurrency',points.slice(offset,offset+limit));
          }
        }
      } finally {socket?.close();}
    })();}
  };
}
