import { STATUS_CODES } from 'node:http';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserContext, Request } from 'playwright-core';
import { createEvidenceStore,redactEvidenceText } from '../evidence.js';
import { stableLabelCatalogId,errorSignature,reasonPhrase } from '../error-identity.js';
import { redactResultText } from '../ldjson.js';
import type { SampleObservation } from '../results.js';
import { parseStrictJson } from './strict-json.js';

const omitted='[REDACTED: journey response body]';

// Never copy arbitrary wire strings, field names, URLs or header values to the
// publication queue. Even a public-looking value can echo an earlier request.
function responsePreview(status:number,type:string|null,text:string):string {
  if(!text)return '';
  if(text.length>32768||Buffer.byteLength(text)>32768)return omitted;
  const mime=type?.split(';',1)[0].trim().toLowerCase();
  const phrase=status>=400 ? STATUS_CODES[status] : undefined;
  if(mime==='text/plain'&&phrase&&text===phrase)return phrase;
  if(!mime||!/^application\/(?:[\w.-]+\+)?json$/.test(mime))return omitted;
  try {
    const data=parseStrictJson(text);
    if(!data||typeof data!=='object'||Array.isArray(data))return omitted;
    const values=data as Record<string,unknown>;
    const safe:Record<string,string|number|boolean>={};
    if(values.status===status)safe.status=status;
    if(typeof values.retryable==='boolean')safe.retryable=values.retryable;
    if(phrase&&values.error===phrase)safe.error=phrase;
    const kept=Object.keys(safe).length;
    if(!kept)return omitted;
    if(kept<Object.keys(values).length)safe.redacted=omitted;
    return JSON.stringify(safe);
  } catch {return omitted;}
}

export function failurePreview(method:string,hasRequestBody:boolean,status:number|null,type:string|null,text:string){
  return {
    method:/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method)?method:'OTHER',
    request:hasRequestBody?'[REDACTED: journey request body]':'',
    status,response:status===null?'':responsePreview(status,type,text),
  };
}
export type FailurePreview=ReturnType<typeof failurePreview>&{full?:ShownExchange};

/** What a platform run keeps of a failed request: everything that crossed the wire. */
export type WireExchange={url:string;requestHeaders:Record<string,string>;requestBody?:Uint8Array;responseHeaders:Record<string,string>;
  /** `null` when the page was gone before its body could be read. */
  responseBody?:Uint8Array|null};
type Shown={bytes:number;text?:string;cut?:boolean;lost?:boolean};
export type ShownExchange={url:string;requestHeaders:Record<string,string>;responseHeaders:Record<string,string>;request:Shown;response:Shown};
// The store shows 64 KiB of a body. Masking costs time per byte, so it reads twice that and no more.
const maskLimit=131072;

/** A secret as an address spells it: encoded by a form, or by the browser, which leaves signs such as "/" and "&" as they are. */
function addressForms(secret:string){
  const url=new URL('http://a/'),forms=[encodeURIComponent(secret),String(new URLSearchParams([['',secret]])).slice(1)];
  // The "x" on both sides keeps the parser from trimming a part of the secret. A path with ".." loses it, and has no spelling.
  url.search=url.pathname='x'+secret+'x';
  for(const part of [url.search.slice(1),url.pathname.slice(1)])if(/^x[^]+x$/.test(part))forms.push(part.slice(1,-1));
  // The end of an address is trimmed.
  const end=secret.trim();
  if(end!==secret&&end.length>=4)forms.push(end,...addressForms(end));
  // A host name is written in small letters. A short one is an ordinary word.
  if(/^[^\s/?#@:\\]{8,}$/.test(secret))forms.push(URL.parse('http://'+secret)?.hostname??'');
  return forms;
}

/** Every spelling of a secret that a request or an answer may hold. */
export function secretForms(secrets:readonly string[]){
  // `Buffer` replaces half a character, which `encodeURIComponent` refuses.
  return [...new Set(secrets.filter(Boolean).flatMap(secret=>[secret,...addressForms(Buffer.from(secret).toString()),JSON.stringify(secret).slice(1,-1),Buffer.from(secret).toString('base64')]))].filter(Boolean);
}

function shownBody(body:Uint8Array|null|undefined,mask:(text:string)=>string,longest:number):Shown{
  if(body===null)return {bytes:0,lost:true};
  if(!body?.length)return {bytes:0};
  try {
    // A binary body shows its size only: a secret in it cannot be found.
    if(body.subarray(0,8192).some(byte=>byte<9))return {bytes:body.length};
    const cut=body.length>maskLimit,text=mask(new TextDecoder('utf-8',{fatal:true}).decode(body.subarray(0,maskLimit),{stream:cut}));
    // The mask does not know a secret that the cut split, so the end where one can be is dropped.
    return cut?{bytes:body.length,text:text.slice(0,Math.max(0,text.length-longest)),cut}:{bytes:body.length,text};
  } catch {return {bytes:body.length};}
}

/** Masking takes milliseconds, and a target that always fails must not slow the load: the first ten of each kind of failure, then one a second. */
export function captureGate(now=()=>performance.now()){
  const kinds=new Map<string,{count:number;next:number}>();
  return (key:string)=>{
    // The store keeps 500 kinds. Those after that share one place here.
    if(!kinds.has(key)&&kinds.size>=500)key='';
    const kind=kinds.get(key)??{count:0,next:0},time=now();
    if(kind.count>=10&&time<kind.next)return false;
    kinds.set(key,{count:kind.count+1,next:time+1000});
    return true;
  };
}
/** `longest` is the length of the longest secret that `mask` hides. */
export function maskExchange(wire:WireExchange,mask:(text:string)=>string,longest:number):ShownExchange{
  const headers=(input:Record<string,string>)=>Object.fromEntries(Object.entries(input).map(([key,value])=>[key,mask(value)]));
  return {url:mask(wire.url),requestHeaders:headers(wire.requestHeaders),responseHeaders:headers(wire.responseHeaders),
    request:shownBody(wire.requestBody,mask,longest),response:shownBody(wire.responseBody,mask,longest)};
}

/**
 * Reports the requests of a page that fail: a status of 400 or more, or no answer. A request that the page itself gave up is no failure.
 * `due` decides before a body is read. The returned function waits for the bodies that are still being read.
 */
export function watchFailedPages(context:BrowserContext,due:(failure:string)=>boolean,
  report:(failure:{method:string;status:number|null;message:string;wire:WireExchange})=>void){
  const reading=new Set<Promise<void>>();
  const read=(work:()=>Promise<void>)=>{
    const done=work().catch(()=>{}).finally(()=>reading.delete(done));
    reading.add(done);
  };
  const sent=async(request:Request)=>({url:request.url(),requestHeaders:await request.allHeaders().catch(()=>request.headers()),requestBody:request.postDataBuffer()??undefined});
  context.on('response',response=>{
    const status=response.status(),message=STATUS_CODES[status]??'HTTP '+status;
    if(status<400||!due(String(status)))return;
    read(async()=>{
      const [request,responseHeaders,responseBody]=await Promise.all([sent(response.request()),response.allHeaders().catch(()=>response.headers()),response.body().catch(()=>null)]);
      report({method:response.request().method(),status,message,wire:{...request,responseHeaders,responseBody}});
    });
  });
  context.on('requestfailed',request=>{
    const message=request.failure()?.errorText??'The request failed';
    if(/ERR_ABORTED|NS_BINDING_ABORTED|cancelled/i.test(message)||!due(message))return;
    read(async()=>report({method:request.method(),status:null,message,wire:{...await sent(request),responseHeaders:{}}}));
  });
  return async()=>{if(reading.size)await Promise.race([Promise.all(reading),delay(2000,undefined,{ref:false})]);};
}

export function safeJourneyLabel(value:unknown){
  return typeof value==='string' && value!=='' && value.trim()===value && !/[\p{Cc}]/u.test(value) && !value.includes('${') &&
    redactEvidenceText(value)===value && redactResultText(value)===value;
}

// A body with no text is binary: the store shows its size and no content.
function side(body:Shown,headers:Record<string,string>){
  const type=Object.entries(headers).find(([key])=>key.toLowerCase()==='content-type')?.[1];
  if(body.lost)return {headers,body_content_type:type,body:null,body_availability:'unavailable' as const};
  return {headers,body_content_type:type,
    ...(body.text!==undefined?{body:body.text,...(body.cut&&{original_bytes:Math.max(body.bytes,Buffer.byteLength(body.text))})}:{body:new Uint8Array(),original_bytes:body.bytes,...(body.bytes&&{body_availability:'unavailable' as const})})};
}

export function journeyEvidence(directory:string,runnerId:string) {
  const store=createEvidenceStore({path:join(directory,'maxoperf-error-bodies.'+randomUUID()+'.json'),
    runnerId,enabled:true,publishIntervalMs:10000});
  return {
    record(sample:SampleObservation,preview:FailurePreview){
      const noResponse=preview.status===null;
      if(sample.sampleKind!=='request'||!sample.error||(noResponse?sample.responseCode!==undefined:sample.responseCode!==String(preview.status)))return;
      const label=sample.label==='ALL'?'COMBINED':sample.label;
      const {code}=sample.error, message=reasonPhrase(code,sample.error.message);
      const full=preview.full;
      const request=full?{...side(full.request,full.requestHeaders),method:preview.method,url:full.url as string|null}:{method:preview.method,url:null,body:preview.request};
      const response=noResponse?{status:null,body:null,body_availability:'unavailable' as const}:
        {status:preview.status,...(full?side(full.response,full.responseHeaders):{body:preview.response})};
      // Byte counts describe the retained redacted representation only.
      store.record({
        scenario_id:sample.scenarioId,scenario_ref:sample.scenarioRef!,executor:sample.executor,
        sample_kind:'request',step_label:sample.stepLabel,label_id:stableLabelCatalogId(label),sample_label:label,
        timestamp:sample.timestampMs,duration_ms:sample.elapsedMs,response_code:code,response_message:message,
        error_key:errorSignature(code,message),capture_source:'journey-http',
        request,response,
      });
    },
    finish:()=>store.finish(),
  };
}
