import { appendFile, open } from 'node:fs/promises';
import {fetch} from '../fetch.js';
import { join } from 'node:path';
import type { LifecycleInstance } from '@maxoperf/miniperf-sdk';
import { durationMs, isObject } from '../plan.js';
import type { MonitoringOptions, MonitoringSample } from './monitoring.js';

const seconds = (value:unknown) => Math.floor(durationMs(value)/1000);
const responseLimit = 8 * 1024 * 1024;

function csvRow(cells:(string|number|undefined)[]):string {
  return cells.map(cell=>{
    const value=String(cell ?? '');
    return /[",\r\n]/.test(value) ? '"' + value.replaceAll('"','""') + '"' : value;
  }).join(',')+'\r\n';
}

async function createCsv(dir:string, name:string, columns:string[]):Promise<string> {
  for (let n=0;;n++) {
    const path=join(dir,`${name}${n ? `-${n}` : ''}.csv`);
    let file;
    try { file=await open(path,'wx',0o600); }
    catch (error) { if ((error as NodeJS.ErrnoException).code==='EEXIST') continue; throw error; }
    try { await file.writeFile(csvRow(columns)); } finally { await file.close(); }
    return path;
  }
}

async function readMeasurements(url:URL, signal:AbortSignal, source:string, ts:number):Promise<MonitoringSample[]> {
  const response=await fetch(url,{signal});
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('Graphite render failed');
  }
  const reader=response.body.getReader(), chunks:Uint8Array[]=[];
  let bytes=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      bytes+=value.length;
      if (bytes>responseLimit) throw new Error('Graphite render exceeds size limit');
      chunks.push(value);
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  const series:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!Array.isArray(series)) throw new Error('Invalid Graphite render');
  const samples:MonitoringSample[]=[];
  for (const item of series) {
    if (!isObject(item) || typeof item.target!=='string' || !Array.isArray(item.datapoints)) throw new Error('Invalid Graphite series');
    for (let i=item.datapoints.length-1;i>=0;i--) {
      const point:unknown=item.datapoints[i];
      if (!Array.isArray(point) || point.length<2) throw new Error('Invalid Graphite datapoint');
      const value:unknown=point[0];
      if (value===null) continue;
      if (typeof value!=='number' || !Number.isFinite(value)) throw new Error('Invalid Graphite value');
      samples.push({source,ts,metric:item.target,value,unit:'unspecified'});
      break;
    }
  }
  return samples;
}

export function createGraphiteClient(config:Record<string,unknown>, options:MonitoringOptions):LifecycleInstance&{flush(signal:AbortSignal):Promise<void>} {
  const {address,metrics,logging,label}=config;
  if (typeof address!=='string' || !address.trim()) throw new TypeError('Graphite requires an address');
  if (!Array.isArray(metrics) || !metrics.length || !metrics.every((v):v is string=>typeof v==='string' && v.length>0)) throw new TypeError('Graphite requires a nonempty metrics list');
  if (label!==undefined && typeof label!=='string') throw new TypeError('Graphite label must be a string');
  if (logging!==undefined && typeof logging!=='boolean') throw new TypeError('Graphite logging must be boolean');
  const source=label || address.replace('http://','').replaceAll('/','').replaceAll(':','_');
  const fileLabel=source.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_');
  const interval=seconds(config.interval ?? '5s'), timeout=seconds(config.timeout ?? '5s');
  if (timeout<1 || timeout*1000>2_147_483_647) throw new RangeError('Graphite timeout must be at least one second and within the timer range');
  const url=new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(address) ? address : 'http://'+address);
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Graphite address must be an HTTP(S) base URL without credentials, query or fragment');
  url.pathname=url.pathname.replace(/\/$/,'')+'/render';
  for (const metric of metrics) url.searchParams.append('target',metric);
  url.searchParams.set('from',`-${seconds(config.from ?? interval*1000)}s`);
  url.searchParams.set('until',`-${seconds(config.until ?? 0)}s`);
  url.searchParams.set('format','json');
  const targets=metrics.slice();
  const configured=new Set(targets), stop=new AbortController(), seen=new Set<string>();
  let csv:string|undefined, extraCsv:string|undefined;
  let previous=-Infinity, cached:MonitoringSample[]=[], inFlight:Promise<boolean>|undefined;

  async function poll(signal:AbortSignal) {
    if (signal.aborted) return false;
    const now=performance.now();
    if (now-previous>=interval*1000) {
      previous=now;
      const ts=Date.now()/1000;
      try { cached=await readMeasurements(url,AbortSignal.any([signal,AbortSignal.timeout(timeout*1000)]),source,ts); }
      catch {
        cached=[];
        if (signal.aborted) return false;
        options.warning?.(`Failed to receive Graphite metrics from ${source}`);
      }
      if (signal.aborted) return false;
      if (csv) {
        const values=new Map(cached.map(s=>[s.metric,s.value]));
        await appendFile(csv,csvRow([ts,...targets.map(metric=>values.get(metric))]));
        const extra=cached.filter(s=>!configured.has(s.metric));
        if (extra.length) {
          extraCsv ??= await createCsv(options.artifactsDir,`Graphite_series_${fileLabel}`,['ts','target','value']);
          await appendFile(extraCsv,extra.map(s=>csvRow([ts,s.metric,s.value])).join(''));
        }
      }
    }
    for (const sample of cached) {
      if (signal.aborted) break;
      seen.add(sample.metric);
      await options.onMonitoring?.(sample);
    }
    return false;
  }
  return {
    async prepare() {
      if (logging) csv=await createCsv(options.artifactsDir,`Graphite_logs_${fileLabel}`,['ts',...targets]);
    },
    check(context) {
      return inFlight ??= poll(AbortSignal.any([context.signal,stop.signal])).finally(()=>{inFlight=undefined;});
    },
    // One query after the work, whatever the interval.
    async flush(signal) {
      await inFlight; previous=-Infinity;
      await (inFlight=poll(AbortSignal.any([signal,stop.signal])).finally(()=>{inFlight=undefined;}));
      // A series without a final reading must not pass on one taken before the work ended.
      const present=new Set(cached.map(sample=>sample.metric));
      for (const metric of seen) if (!signal.aborted && !present.has(metric)) options.onMonitoringGap?.(source,metric,'missing');
    },
    async shutdown() { stop.abort(); await inFlight; },
  };
}
