import { STATUS_CODES } from 'node:http';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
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
export type WireExchange={url:string;requestHeaders:Record<string,string>;requestBody?:Uint8Array;responseHeaders:Record<string,string>;responseBody?:Uint8Array};
type Shown={bytes:number;text?:string;cut?:boolean};
export type ShownExchange={url:string;requestHeaders:Record<string,string>;responseHeaders:Record<string,string>;request:Shown;response:Shown};
// The store shows 64 KiB of a body. Masking costs time per byte, so it reads twice that and no more.
const maskLimit=131072;

/** Every spelling of a secret that a request or an answer may hold. */
export function secretForms(secrets:readonly string[]){
  return secrets.filter(Boolean).flatMap(secret=>[secret,encodeURIComponent(secret),JSON.stringify(secret).slice(1,-1),Buffer.from(secret).toString('base64')]);
}

function shownBody(body:Uint8Array|undefined,mask:(text:string)=>string,longest:number):Shown{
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

export function safeJourneyLabel(value:unknown){
  return typeof value==='string' && value!=='' && value.trim()===value && !/[\p{Cc}]/u.test(value) && !value.includes('${') &&
    redactEvidenceText(value)===value && redactResultText(value)===value;
}

// A body with no text is binary: the store shows its size and no content.
function side(body:Shown,headers:Record<string,string>){
  const type=Object.entries(headers).find(([key])=>key.toLowerCase()==='content-type')?.[1];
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
