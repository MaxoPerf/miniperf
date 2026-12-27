import {randomUUID} from 'node:crypto';
import {isObject} from '../../plan.js';
import type {K6Metrics} from './k6-metrics.js';

export const portableK6Header = '// MiniPerf portable k6 v1';
export const perUserK6Header = '// MiniPerf portable k6 v2';

type Tags = Record<string,string>;
type Request = {timestampMs:number; tags:Tags; elapsedMs:number|null; extractionFailed?:boolean; waitingMs?:number; connectingMs?:number; tlsMs?:number};
type CsvGroup = {request:Request; count:number; durations:number[]; waiting:number[]; connecting:number[]; tls:number[]};
const timings={http_req_waiting:'waiting',http_req_connecting:'connecting',http_req_tls_handshaking:'tls'} as const;
const timingFields={waiting:'waitingMs',connecting:'connectingMs',tls:'tlsMs'} as const;
type Interval = {gauge?:number; received:number; waiting:number; requests:Request[]; csv:Map<string,CsvGroup>; size:number};
type Emit = (row:ReturnType<typeof observation>)=>Promise<void>;

// k6 normally copies the custom request name into the URL system tag.
// A distinct URL is only internal when it still identifies a loopback host.
function isRuntimeBridge(tags:Tags, csv=false):boolean {
  if (tags.name!=='__miniperf_runtime') return false;
  if (csv) {
    const markers=new URLSearchParams(tags.extra_tags).getAll('miniperf_internal');
    if (markers.length!==1 || markers[0]!=='runtime') return false;
  } else if (tags.miniperf_internal!=='runtime') return false;
  if (!tags.url || tags.url===tags.name) return true;
  const url=URL.parse(tags.url);
  return !!url && (url.protocol==='http:' || url.protocol==='https:') && !url.username && !url.password &&
    (url.hostname==='localhost' || url.hostname==='[::1]' || /^127(?:\.\d+){3}$/.test(url.hostname));
}

function observation({timestampMs,tags,elapsedMs,extractionFailed,waitingMs,connectingMs,tlsMs}:Request, gauge:number, partitionId:string, bytes?:number) {
  const code=tags.status || '', failed=!!tags.error || tags.expected_response==='false';
  const known=failed || tags.expected_response==='true';
  return {kind:known?'observation':'replay-unclassified', timestamp:timestampMs,timestampMs,
    label:tags.name || tags.url || '',sampleKind:'transaction',elapsedMs,
    ...(waitingMs!==undefined && {latencyMs:waitingMs}),
    ...(connectingMs!==undefined && {connectMs:connectingMs+(tlsMs ?? 0)}),
    ...(bytes!==undefined && {bytes}),
    ...(known ? {outcome:failed?'failed_error_code':extractionFailed?'failed_assertion':'passed'} : {outcomeAvailability:'unavailable'}),
    ...(extractionFailed && {error:{code,message:'MiniPerf response extraction failed'}}),
    ...(failed && {error:{code,message:tags.error || `Response code: ${code}`}}),
    ...(code && {responseCode:code}),partitionId,concurrency:Math.max(gauge,tags.scenario ? 1 : 0)};
}
function nonnegative(value:unknown, field:string):number {
  if ((typeof value!=='number' && typeof value!=='string') || value==='' || !Number.isFinite(Number(value)) || Number(value)<0) throw Error(`Invalid k6 ${field}`);
  return Number(value);
}

type K6Data = {time?:string; value?:number; tags?:Tags};
function isTags(value:unknown):value is Tags {
  return isObject(value) && Object.values(value).every(field=>typeof field==='string');
}
function readRequest(data:K6Data|undefined,timestampMs=Date.parse(data?.time ?? '')):Request {
  if (!Number.isFinite(timestampMs)) throw Error('Invalid k6 timestamp');
  return {timestampMs,tags:data?.tags ?? {},elapsedMs:nonnegative(data?.value,'duration')};
}
/** Extract a browser request point without exporting its URL or other page metadata. */
export function k6BrowserRequest(event:unknown):{timestampMs:number;elapsedMs:number;label:'browser';passed:boolean}|undefined {
  if(!isObject(event)||event.type!=='Point'||event.metric!=='browser_http_req_duration'||!isObject(event.data))return;
  const {time,value,tags}=event.data;
  if(typeof time!=='string'||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(time)||
    typeof value!=='number'||!Number.isFinite(value)||value<0||!isObject(tags)||typeof tags.status!=='string'||!/^[1-5]\d{2}$/.test(tags.status))return;
  const timestampMs=Date.parse(time),day=Number(time.slice(8,10));
  if(!Number.isFinite(timestampMs)||(day>28&&new Date(time.slice(0,10)).getUTCDate()!==day))return;
  const status=Number(tags.status);
  return {timestampMs,elapsedMs:value,label:'browser',passed:status>=200&&status<400};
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
  // Only portable requests that expect extraction need to wait for a second
  // point. k6 emits the HTTP sample first. The verdict may cross a UTC second.
  private pending = new Map<string,{request:Request; window:Interval; expires:number; failureChecked?:boolean}>();
  private failedPortable = false;
  private httpSeen = false;
  private received = 0;
  private sawReceived = false;
  private lastRequest?:{time:string; request:Request};
  /** Set when a scenario iteration finished without any HTTP request. */
  completedIteration = false;
  /** Result profile for the managed platform. */
  platform = false;
  /** A script without k6/http has no requests to report: its iterations are its transactions. */
  countIterations = false;
  /** Set by the live adapter to keep every non-HTTP metric. */
  metrics?: K6Metrics;
  get portableFailure() {return this.failedPortable;}
  private portable(marker:unknown, request:Request, window:Interval) {
    if (marker === undefined) return;
    if (typeof marker !== 'string' || (marker !== 'request' &&
        !/^extract:\d{1,16}:[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(marker)))
      throw Error('Invalid portable k6 request metadata');
    const {tags}=request;
    if (tags.error || tags.expected_response === 'false') {
      this.failedPortable = true;
      return;
    }
    if (tags.expected_response !== 'true') throw Error('Missing portable k6 HTTP status verdict');
    if (marker === 'request') return;
    if (marker.split(':')[2] !== tags.name || this.pending.has(marker))
      throw Error('Invalid k6 extraction request');
    this.pending.set(marker,{request,window,expires:performance.now()+5000});
    window.waiting++;
  }
  // A failed selector emits a check followed by a miniperf_extract point.
  // Keep the check tied to the same visit, even with interleaved VUs.
  expectExtractionFailure(marker:unknown) {
    const pending = typeof marker === 'string' && this.pending.get(marker);
    if (!pending || pending.failureChecked) throw Error('Invalid k6 correlation check');
    pending.failureChecked = true;
  }
  private extraction(marker:unknown, name:unknown, value:number) {
    if (marker === undefined) return;
    if (typeof marker !== 'string') throw Error('Invalid k6 extraction metadata');
    const pending = this.pending.get(marker);
    if (!pending || name !== pending.request.tags.name || (value !== 0 && value !== 1) ||
        (pending.failureChecked && value !== 0))
      throw Error('Invalid k6 extraction result');
    if (value === 0) {
      pending.request.extractionFailed = true;
      this.failedPortable = true;
    }
    pending.window.waiting--;
    this.pending.delete(marker);
  }
  get pendingRequests() {return this.entries>0;}
  /** An interrupted run: a request still waiting for its verdict was never judged. */
  dropPending() {
    for (const {request,window} of this.pending.values()) {
      window.waiting--;
      window.requests.splice(window.requests.indexOf(request),1);
    }
    this.pending.clear();
  }
  private window(timestampMs:number):Interval {
    const second=Math.floor(timestampMs/1000);
    let window=this.windows.get(second);
    if (!window) {window={requests:[],csv:new Map(),size:0,waiting:0,received:0};this.windows.set(second,window);}
    this.latest=Math.max(this.latest,second);
    return window;
  }
  private reserve(window:Interval, size:number) {
    if (++this.entries>200000 || (this.bytes+=size)>64*1024*1024) throw Error('k6 request correlation capacity exceeded');
    window.size+=size;
  }
  private receive(timestampMs:number, value:unknown) {
    this.window(timestampMs).received+=nonnegative(value,'data_received');
    this.sawReceived=true;
  }
  private gauge(window:Interval, value:unknown) {
    const vus=nonnegative(value,'vus');
    if (!Number.isSafeInteger(vus)) throw Error('Invalid k6 vus');
    window.gauge ??= vus;  // the native reader uses the first periodic measurement in its interval
  }
  json(event:unknown, size:number) {
    if (!isObject(event) || typeof event.metric!=='string' || !event.metric || !isObject(event.data) || 'source_kind' in event)
      throw Error('Invalid k6 JSON record');
    const {metric,data}=event;
    this.metrics?.add(event);
    if (event.type==='Metric') {
      if (data.name!==metric || typeof data.type!=='string' || !['counter','gauge','rate','trend'].includes(data.type))
        throw Error('Invalid k6 metric definition');
      return;
    }
    if (event.type!=='Point' || typeof data.value!=='number' || !Number.isFinite(data.value) ||
        (data.tags!==undefined && !isTags(data.tags)))
      throw Error('Invalid k6 JSON point');
    // Native timestamps include a zone and may have up to nine fractional digits.
    if (typeof data.time!=='string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(data.time))
      throw Error('Invalid k6 timestamp');
    const timestampMs=Date.parse(data.time);
    // Date.parse silently carries invalid days such as February 30 into March.
    const day=Number(data.time.slice(8,10));
    if (!Number.isFinite(timestampMs) || (day>28 && new Date(data.time.slice(0,10)).getUTCDate()!==day))
      throw Error('Invalid k6 timestamp');
    if (metric==='iteration_duration') {
      const tags=data.tags as Tags|undefined;
      // setup() and teardown() carry no scenario tag.
      if (this.httpSeen || !tags?.scenario) return;
      if (this.platform) {this.completedIteration=true;return;}
      if (!this.countIterations) return;
      const window=this.window(timestampMs);
      this.reserve(window,size);
      window.requests.push(readRequest({value:data.value,tags:{name:tags.scenario,scenario:tags.scenario,expected_response:'true'}},timestampMs));
      return;
    }
    if (metric==='data_received') return this.receive(timestampMs,data.value);
    if (Object.hasOwn(timings,metric)) {
      if (this.lastRequest?.time===data.time)
        this.lastRequest.request[timingFields[timings[metric as keyof typeof timings]]]=nonnegative(data.value,metric);
      return;
    }
    if (metric!=='vus' && metric!=='http_req_duration' && metric!=='miniperf_extract') return;
    const marker = isObject(data.metadata) ? data.metadata.miniperf_portable_v1 : undefined;
    if (metric==='miniperf_extract') return this.extraction(marker,data.tags?.name,data.value);
    if (metric==='vus') {this.gauge(this.window(timestampMs),data.value);return;}
    const request=readRequest({value:data.value,tags:data.tags},timestampMs);
    this.lastRequest=undefined;
    if (isRuntimeBridge(request.tags)) return;
    this.lastRequest={time:data.time,request};
    this.httpSeen=true;
    const window=this.window(timestampMs);
    this.reserve(window,size);
    this.portable(marker,request,window);
    window.requests.push(request);
  }
  csv(fields:string[],header:string[],size:number) {
    if (fields.length!==header.length) throw Error('Invalid k6 CSV column count');
    const {metric_name:metric,timestamp,metric_value:value,...tags}=Object.fromEntries(header.map((h,i)=>[h,fields[i]!]));
    if (!['http_reqs','http_req_duration','vus','miniperf_extract','data_received'].includes(metric!) && !Object.hasOwn(timings,metric!)) return;
    const marker = tags.metadata?.includes('miniperf_portable_v1=') ?
      new URLSearchParams(tags.metadata).get('miniperf_portable_v1') ?? undefined : undefined;
    if (metric==='miniperf_extract') return this.extraction(marker,tags.name,value ? Number(value) : NaN);
    const seconds=nonnegative(timestamp,'CSV epoch seconds');
    const timestampMs=seconds*1000;
    if (!Number.isSafeInteger(seconds) || seconds>253402300799) throw Error('Invalid k6 CSV epoch seconds');
    if (metric==='data_received') return this.receive(timestampMs,value);
    if (metric==='vus') {this.gauge(this.window(timestampMs),value);return;}
    if (isRuntimeBridge(tags,true)) return;
    const window=this.window(timestampMs);
    this.reserve(window,size);
    const key=JSON.stringify([timestamp,tags]);  // includes every system/custom tag and metadata column
    let group=window.csv.get(key);
    if (!group) {group={request:{timestampMs,tags,elapsedMs:null},count:0,durations:[],waiting:[],connecting:[],tls:[]};window.csv.set(key,group);}
    if (metric==='http_reqs') {
      if (Number(value)!==1) throw Error('Expected one request per native k6 http_reqs point');
      this.portable(marker,group.request,window);
      group.count++;
    } else if (Object.hasOwn(timings,metric!)) group[timings[metric as keyof typeof timings]].push(nonnegative(value,metric!));
    else group.durations.push(nonnegative(value,'duration'));
  }
  async flush(emit:Emit,final=false,live=false) {
    const oldest = this.pending.values().next().value;
    if (oldest && (final || performance.now() >= oldest.expires))
      throw Error('Missing k6 extraction result');
    const cutoff=final ? Infinity : Math.max(this.latest-1,live ? Math.floor((Date.now()-400)/1000) : -Infinity);
    const requestsIn=(window:Interval)=>window.requests.length+[...window.csv.values()].reduce((n,group)=>n+group.count,0);
    // Bytes can arrive after the last request, when k6 closes its connections.
    const last=final ? [...this.windows.values()].findLast(requestsIn) : undefined;
    if (last) for (const window of this.windows.values()) if (window!==last && !requestsIn(window)) {
      last.received+=window.received;
      window.received=0;
    }
    for (const [second,window] of this.windows) {
      if (second>=cutoff || window.waiting) continue;
      this.received+=window.received;
      let left=requestsIn(window);
      const send=(r:Request)=>{
        // data_received is per window: spread it evenly over the window's requests.
        const bytes=this.sawReceived ? Math.round(this.received/left--) : undefined;
        if (bytes!==undefined) this.received-=bytes;
        return emit(observation(r,window.gauge ?? 0,this.partitionId,bytes));
      };
      for (const r of window.requests) await send(r);
      this.entries-=window.requests.length;
      for (const {request,count,durations,waiting,connecting,tls} of window.csv.values()) {
        // Count is authoritative. When extra timings conflict, no subset is attributable.
        for (let i=0;i<count;i++) await send({...request,elapsedMs:durations.length<=count ? durations[i] ?? null : null,
          ...(waiting[i]!==undefined && {waitingMs:waiting[i]}),...(connecting[i]!==undefined && {connectingMs:connecting[i]}),...(tls[i]!==undefined && {tlsMs:tls[i]})});
        this.entries-=count+durations.length+waiting.length+connecting.length+tls.length;
      }
      this.bytes-=window.size;
      this.windows.delete(second);
    }
  }
}
