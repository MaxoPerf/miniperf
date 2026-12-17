import {redactResultText} from '../../ldjson.js';
import type { CapturedExchange } from './failed-exchange.js';
import { SaxesParser } from 'saxes';

type JtlMetricValues = { bytes?: string; Latency?: string; Connect?: string; allThreads?: string };

/** Saved JTL integers are optional. A recorded zero is distinct from an absent column. */
export function jmeterObservationMetrics(values: JtlMetricValues, code: string | undefined, partitionId: string) {
  const metrics: {bytes?: number; latencyMs?: number; connectMs?: number; concurrency?: number; partitionId?: string; responseCode?: string} = {};
  for (const [source, target] of [
    ['bytes', 'bytes'], ['Latency', 'latencyMs'], ['Connect', 'connectMs'], ['allThreads', 'concurrency'],
  ] as const) {
    const raw = values[source]?.trim();
    if (!raw) continue;
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new Error('Invalid JMeter ' + source);
    metrics[target] = Number(raw);
  }
  // The all-thread gauge is shared by every label and thread group in this JVM.
  if (metrics.concurrency !== undefined) metrics.partitionId = partitionId;
  if (code?.trim()) metrics.responseCode = code;
  return metrics;
}

type EmbeddedResource={url:string;statusCode:string|null};
export interface JmeterSample {
  failedEmbeddedResources?:EmbeddedResource[];
  failedTransactionUrls?:string[];
  metrics: JtlMetricValues;
  timestampMs:number; elapsedMs:number; label:string; success:boolean; code:string; message?:string; dataType?:string;
  httpSample:boolean; hostname?:string; groupThreads?:string; threadName?:string; assertion?:string; replayFailure?:string; method?:string; url?:string; requestHeaders?:string; responseHeaders?:string;
  requestBody?:string; responseBody?:string;
}
type Entry = { transactionUrls?:Set<string>; resources?:EmbeddedResource[]; attrs:Record<string,string>; fields:Record<string,string>; depth:number; assertion?:string; replayFailure?:string };
const httpFields=new Set(['method','java.net.URL','requestHeader','responseHeader','queryString','responseData']);
const limit=8*1024*1024;

/** Read top-level sampler fields. Nested samplers keep their own HTTP payloads. */
export class JmeterXmlReader {
  private parser = new SaxesParser();
  private sample?:Entry;
  private resource?:{depth:number;url:string;label:string;statusCode:string|null};
  private assertion?:{depth:number; fields:Record<string,string>};
  private path:string[] = [];
  private output:JmeterSample[] = [];
  private entityTail = '';
  private progress = 0;
  private finished = false;
  /** Set when the file ended without </testResults>, so later samples may be missing. */
  incomplete = false;
  constructor(capture=true, private readonly allowOpenResultsRoot=false) {
    this.parser.on('doctype',()=>{throw new Error('DTD is not supported in JMeter XML');});
    this.parser.on('error',()=>{throw new Error('Invalid JMeter XML');});
    this.parser.on('opentag',tag=>{
      this.progress=this.parser.position;
      this.path.push(tag.name);
      if (this.path.length>128) throw new Error('JMeter XML nesting limit exceeded');
      if (!this.sample && (tag.name==='httpSample' || tag.name==='sample')) {
        this.sample={attrs:tag.attributes as Record<string,string>,fields:{},depth:this.path.length};
      } else if (this.sample && this.sample.attrs.s==='false' && this.path.length===this.sample.depth+1 &&
          tag.name==='httpSample' && tag.attributes.s==='false' &&
          (this.path.at(-2)==='httpSample' || (this.sample.attrs.rc?.trim() && this.sample.attrs.rc===tag.attributes.rc))) {
        // A nested HTTP failure is evidence for its parent, never a new transaction.
        this.resource={depth:this.path.length,url:'',label:String(tag.attributes.lb??''),
          statusCode:tag.attributes.rc?redactResultText(String(tag.attributes.rc)):null};
      } else if (this.sample && tag.name==='assertionResult') {
        this.assertion={depth:this.path.length,fields:{}};
      } else if (this.sample && capture && this.sample.attrs.s==='false' && this.path.length===this.sample.depth+1 && httpFields.has(tag.name)) {
        this.sample.fields[tag.name]='';
      } else if (this.assertion && this.path.length===this.assertion.depth+1 && ['failure','error','failureMessage'].includes(tag.name)) {
        this.assertion.fields[tag.name]='';
      }
    });
    const text=(value:string)=>{
      const key=this.path.at(-1), sample=this.sample;
      if (!sample || !key) return;
      if(this.resource && key==='java.net.URL' && this.path.length===this.resource.depth+1){
        this.resource.url+=value.slice(0,8192-this.resource.url.length);
        return;
      }
      const fields=this.assertion && this.path.length===this.assertion.depth+1 ? this.assertion.fields :
        this.path.length===sample.depth+1 ? sample.fields : undefined;
      if (!fields || !Object.hasOwn(fields,key)) return;
      if (fields[key].length+value.length>limit) throw new Error('JMeter XML field exceeds 8 MiB');
      fields[key]+=value;
    };
    this.parser.on('text',text); this.parser.on('cdata',text);
    this.parser.on('closetag',()=>{
      this.progress=this.parser.position;
      const sample=this.sample;
      if(sample && this.resource && this.path.length===this.resource.depth){
        if (this.path.at(-2)==='sample') {
          // A TransactionController can issue the same request several times.
          // Count an observed URL once per failed parent, never a sampler label.
          const url=this.resource.url.trim();
          if ((sample.transactionUrls?.size??0)<1024 && /^https?:\/\/[^\s"'<>]+$/i.test(url) && URL.canParse(url))
            (sample.transactionUrls??=new Set()).add(redactResultText(url));
        } else {
          const url=this.resource.url.trim()||this.resource.label;
          if(/^https?:\/\//i.test(url) && (sample.resources?.length??0)<1024)
            (sample.resources??=[]).push({url:redactResultText(url),statusCode:this.resource.statusCode});
        }
        this.resource=undefined;
      }
      if (sample && this.assertion && this.path.length===this.assertion.depth) {
        const f=this.assertion.fields;
        if (f.failure?.trim().toLowerCase()==='true' || f.error?.trim().toLowerCase()==='true') {
          sample.replayFailure=f.failureMessage ?? 'Assertion failed';
          if (this.assertion.depth===sample.depth+1) sample.assertion=sample.replayFailure;
        }
        this.assertion=undefined;
      }
      if (sample && this.path.length===sample.depth) {
        const a=sample.attrs, f=sample.fields, timestampMs=Number(a.ts), elapsedMs=Number(a.t);
        if (!a.ts?.trim() || !a.t?.trim() || !Number.isFinite(timestampMs) || timestampMs<0 ||
            !Number.isFinite(elapsedMs) || elapsedMs<0 || !['true','false'].includes(a.s)) throw new Error('Invalid JMeter XML timing or outcome');
        this.output.push({timestampMs,elapsedMs,metrics:{bytes:a.by,Latency:a.lt,Connect:a.ct,allThreads:a.na},httpSample:this.path.at(-1)==='httpSample',hostname:a.hn,groupThreads:a.ng ?? a.gt,threadName:a.tn,label:a.lb ?? '',success:a.s==='true',code:a.rc ?? '',message:a.rm,dataType:a.dt,
          ...(sample.transactionUrls && {failedTransactionUrls:[...sample.transactionUrls]}),
          ...(sample.resources&&{failedEmbeddedResources:sample.resources}),assertion:sample.assertion,replayFailure:sample.replayFailure,method:f.method,url:f['java.net.URL'],requestHeaders:f.requestHeader,responseHeaders:f.responseHeader,
          requestBody:f.queryString,responseBody:f.responseData});
        this.sample=undefined;
      }
      this.path.pop();
    });
  }
  write(text:string, final=false):JmeterSample[] {
    if (this.finished) {if (text.trim()) throw new Error('Unexpected data after JMeter XML');return [];}
    let chunk=this.entityTail + text; this.entityTail='';
    const last=chunk.lastIndexOf('&');
    if (!final && last >= 0 && chunk.indexOf(';',last) < 0 && chunk.length-last < 20) {
      this.entityTail=chunk.slice(last); chunk=chunk.slice(0,last);
    }
    // JMeter can emit XML 1.0-invalid numeric entities for binary response data.
    // Replace only illegal code points so that the sample count survives; callers
    // must mark a response containing the replacement as unavailable.
    chunk=chunk.replace(/&#(?:x([0-9a-f]+)|(\d+));/gi,(entity,hex,dec) => {
      const point=parseInt(hex ?? dec, hex ? 16 : 10);
      return point === 9 || point === 10 || point === 13 || (point >= 0x20 && point <= 0xd7ff) || (point >= 0xe000 && point <= 0xfffd) || (point >= 0x10000 && point <= 0x10ffff) ? entity : '\uFFFD';
    }).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'\uFFFD');
    this.parser.write(chunk);
    if (this.parser.position-this.progress>limit) throw new Error('JMeter XML element exceeds 8 MiB');
    if (final) {
      // An interrupted listener may finish its last complete sampler without closing the outer results container.
      if (this.allowOpenResultsRoot && this.path.length===1 && this.path[0]==='testResults') {this.incomplete=true;this.parser.write('</testResults>');}
      this.parser.close();this.finished=true;
    }
    return this.output.splice(0);
  }
}

export function jmeterFailedExchange(sample:JmeterSample):CapturedExchange | undefined {
  const url=sample.url || null, method=sample.method?.trim() ?? '';
  const httpUrl=url!==null && /^https?:\/\//i.test(url) && URL.canParse(url);
  const retained=[sample.requestHeaders,sample.responseHeaders,sample.responseBody,sample.requestBody].some(value=>value!==undefined);
  const observedHttp=(method && httpUrl) || (sample.httpSample && retained);
  if (sample.success || (url && !httpUrl) || !observedHttp) return;
  const status=Number(sample.code);
  function headers(raw:string|undefined):Record<string,string> {
    const result:Record<string,string>=Object.create(null);
    for (const line of (raw ?? '').split(/\r?\n/)) {
      const separator=line.indexOf(':');
      if (separator>0) result[line.slice(0,separator).trim()]=line.slice(separator+1).trim();
    }
    return result;
  }
  function opaque(fields:Record<string,string>, body:string|undefined) {
    const type=Object.entries(fields).find(([key])=>key.toLowerCase()==='content-type')?.[1] ?? '';
    return /^(?:application\/octet-stream|image\/|audio\/|video\/)/i.test(type) || body?.includes('\uFFFD');
  }
  const requestHeaders=headers(sample.requestHeaders), responseHeaders=headers(sample.responseHeaders);
  const hasRequestBody=method && !['GET','HEAD'].includes(method.toUpperCase()) && !opaque(requestHeaders,sample.requestBody);
  const responseUnavailable=sample.dataType==='bin' || opaque(responseHeaders,sample.responseBody) ||
    sample.responseBody?.startsWith('Non-TEXT response data, cannot record:');
  return {timestamp:sample.timestampMs,duration:sample.elapsedMs,label:sample.label,code:sample.code,
    message:sample.assertion || sample.message || '',method,url,
    requestHeaders,responseHeaders,requestBody:hasRequestBody ? sample.requestBody ?? null : null,
    responseBody:responseUnavailable ? null : sample.responseBody ?? null,source:'jmeter-xml-jtl',
    status:Number.isInteger(status) && status>=100 && status<=599 ? status : null};
}
