import {randomUUID} from 'node:crypto';

type Tags = Record<string,string>;
type Request = {timestampMs:number; tags:Tags; elapsedMs:number|null};
type CsvGroup = {request:Request; count:number; durations:number[]};
type Interval = {gauge?:number; requests:Request[]; csv:Map<string,CsvGroup>; size:number};
type Emit = (row:ReturnType<typeof observation>)=>Promise<void>;

function observation({timestampMs,tags,elapsedMs}:Request, gauge:number, partitionId:string) {
  const code=tags.status || '', failed=!!tags.error || tags.expected_response==='false';
  const known=failed || tags.expected_response==='true';
  return {kind:known?'observation':'replay-unclassified', timestamp:timestampMs,timestampMs,
    label:tags.name || tags.url || '',sampleKind:'transaction',elapsedMs,
    ...(known ? {outcome:failed?'failed_error_code':'passed'} : {outcomeAvailability:'unavailable'}),
    ...(failed && {error:{code,message:tags.error || `Response code: ${code}`}}),
    ...(code && {responseCode:code}),partitionId,concurrency:Math.max(gauge,tags.scenario ? 1 : 0)};
}
function nonnegative(value:unknown, field:string):number {
  if ((typeof value!=='number' && typeof value!=='string') || value==='' || !Number.isFinite(Number(value)) || Number(value)<0) throw Error(`Invalid k6 ${field}`);
  return Number(value);
}

type K6Data = {time?:string; value?:number; tags?:Tags};
function readRequest(data:K6Data|undefined):Request {
  const timestampMs=Date.parse(data?.time ?? '');
  if (!Number.isFinite(timestampMs)) throw Error('Invalid k6 timestamp');
  return {timestampMs,tags:data?.tags ?? {},elapsedMs:nonnegative(data?.value,'duration')};
}
// The controlled runner gives each process exactly one VU; its workload request proves it active.
export function k6SingleWorkerRequest(data:K6Data, partitionId:string) {
  return observation(readRequest(data),0,partitionId);
}

// One instance per producer. Native gauge and request points can arrive in either order.
// Hold a small event-time window and never carry a gauge into another UTC second.
export class K6Results {
  private partitionId=randomUUID();
  private windows=new Map<number,Interval>();
  private entries=0;
  private bytes=0;
  private latest=-1;
  get pendingRequests() {return this.entries>0;}
  private window(timestampMs:number):Interval {
    const second=Math.floor(timestampMs/1000);
    let window=this.windows.get(second);
    if (!window) {window={requests:[],csv:new Map(),size:0};this.windows.set(second,window);}
    this.latest=Math.max(this.latest,second);
    return window;
  }
  private reserve(window:Interval, size:number) {
    if (++this.entries>200000 || (this.bytes+=size)>64*1024*1024) throw Error('k6 request correlation capacity exceeded');
    window.size+=size;
  }
  private gauge(window:Interval, value:unknown) {
    const vus=nonnegative(value,'vus');
    if (!Number.isSafeInteger(vus)) throw Error('Invalid k6 vus');
    window.gauge ??= vus;  // the native reader uses the first periodic measurement in its interval
  }
  json(event:{type:string; metric:string; data?:K6Data}, size:number) {
    if (event.type!=='Point' || !['vus','http_req_duration'].includes(event.metric)) return;
    const timestampMs=Date.parse(event.data?.time ?? '');
    if (!Number.isFinite(timestampMs)) throw Error('Invalid k6 timestamp');
    const window=this.window(timestampMs);
    if (event.metric==='vus') {this.gauge(window,event.data?.value);return;}
    this.reserve(window,size);
    window.requests.push(readRequest(event.data));
  }
  csv(fields:string[],header:string[],size:number) {
    if (fields.length!==header.length) throw Error('Invalid k6 CSV column count');
    const {metric_name:metric,timestamp,metric_value:value,...tags}=Object.fromEntries(header.map((h,i)=>[h,fields[i]!]));
    if (!['http_reqs','http_req_duration','vus'].includes(metric!)) return;
    const seconds=nonnegative(timestamp,'CSV epoch seconds');
    const timestampMs=seconds*1000;
    if (!Number.isSafeInteger(seconds) || seconds>253402300799) throw Error('Invalid k6 CSV epoch seconds');
    const window=this.window(timestampMs);
    if (metric==='vus') {this.gauge(window,value);return;}
    this.reserve(window,size);
    const key=JSON.stringify([timestamp,tags]);  // includes every system/custom tag and metadata column
    let group=window.csv.get(key);
    if (!group) {group={request:{timestampMs,tags,elapsedMs:null},count:0,durations:[]};window.csv.set(key,group);}
    if (metric==='http_reqs') {
      if (Number(value)!==1) throw Error('Expected one request per native k6 http_reqs point');
      group.count++;
    } else group.durations.push(nonnegative(value,'duration'));
  }
  async flush(emit:Emit,final=false,live=false) {
    const cutoff=final ? Infinity : Math.max(this.latest-1,live ? Math.floor((Date.now()-400)/1000) : -Infinity);
    for (const [second,window] of this.windows) {
      if (second>=cutoff) continue;
      const send=(r:Request)=>emit(observation(r,window.gauge ?? 0,this.partitionId));
      for (const r of window.requests) await send(r);
      this.entries-=window.requests.length;
      for (const {request,count,durations} of window.csv.values()) {
        // Count is authoritative. When extra timings conflict, no subset is attributable.
        for (let i=0;i<count;i++) await send({...request,elapsedMs:durations.length<=count ? durations[i] ?? null : null});
        this.entries-=count+durations.length;
      }
      this.bytes-=window.size;
      this.windows.delete(second);
    }
  }
}
