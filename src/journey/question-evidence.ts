import {createHash} from 'node:crypto';
import type {PredicateSample,ProtocolReply} from './predicate.js';

/** What the compiler sees of a visit (masking lives in `question-evidence-mask.ts`, so that the predicate code can read this file without a cycle): every step that ran, in order, masked and bounded. The limits live here and nowhere else. */
export const evidenceLimits={total:96*1024,marked:24*1024,body:4*1024,later:32,laterText:400,entries:256} as const;

export type PageSnapshot={url:string;title:string;text:string;elements:{role:string;name:string}[]};
export type TapeEntry={
  path:string;protocol:'browser'|'http'|'websocket'|'grpc'|'plugin';marked?:true;
  request?:{method?:string;url:string;headers?:Record<string,string>;body?:string};
  response?:{status?:number|string;headers?:Record<string,string>;body?:string;messages?:string[];trailers?:Record<string,string>};
  page?:{before?:PageSnapshot;after?:PageSnapshot;screenshot?:boolean;calls?:number[]};
  cut?:true;
};
/** `after` is set only for the final choice: the entries that ran after the question, with their results. */
export type QuestionEvidence={question:string;entries:TapeEntry[];later:string[];after?:TapeEntry[];limits:{bytes:number;cut:number}};
export type LookReply={look:'dom'|'image'|'call'|'probe';ref?:number;css?:string;part?:number;probe?:{kind:'scroll'|'hover'|'open'|'get';target?:string}};

const canonical=(value:unknown):string=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':
  value&&typeof value==='object'?'{'+Object.keys(value).sort().filter(key=>(value as Record<string,unknown>)[key]!==undefined)
    .map(key=>JSON.stringify(key)+':'+canonical((value as Record<string,unknown>)[key])).join(',')+'}':JSON.stringify(value);
/** The same visit of the same target gives the same digest: a tape holds no timings, dates or cookies. */
export const evidenceDigest=(evidence:QuestionEvidence)=>'sha256:'+createHash('sha256').update(canonical(evidence)).digest('hex');

const bytes=(value:unknown)=>Buffer.byteLength(canonical(value));
export const trim=(text:string,limit:number)=>Buffer.byteLength(text)<=limit?text:new TextDecoder().decode(Buffer.from(text).subarray(0,limit),{stream:true});
function capped(entry:TapeEntry,limit:number):TapeEntry {
  const copy=structuredClone(entry),pages=copy.page&&[copy.page.before,copy.page.after].filter((page):page is PageSnapshot=>!!page);
  if(copy.request?.body!==undefined)copy.request.body=trim(copy.request.body,limit);
  if(copy.response?.body!==undefined){const body=trim(copy.response.body,limit);if(body!==copy.response.body){copy.response.body=body;copy.cut=true;}}
  for(const page of pages??[]){const text=trim(page.text,limit);if(text!==page.text){page.text=text;copy.cut=true;}page.elements=page.elements.slice(0,150);}
  return copy;
}

/**
 * The tape for one question. The last entry is the one the question is about. It is kept whole up to its own limit and every
 * other entry is cut first, the farthest from the question before the nearest. A cut entry stays as a stub so the order shows.
 */
export function buildEvidence(question:string,tape:readonly TapeEntry[],later:readonly string[]=[],after?:readonly TapeEntry[]):QuestionEvidence {
  const last=tape.length-1,kept=new Map<number,TapeEntry>();
  let room=evidenceLimits.total-bytes(question)-bytes(later);
  const marked={...capped(tape[last],evidenceLimits.marked),marked:true as const};
  room-=bytes(marked);
  for(let at=last-1;at>=0&&last-at<=evidenceLimits.entries;at--){
    const entry=capped(tape[at],evidenceLimits.body),size=bytes(entry);
    if(size>room)break;
    room-=size;kept.set(at,entry);
  }
  let cut=0;
  const entries=tape.map((entry,at):TapeEntry=>{
    if(at===last)return marked;
    const have=kept.get(at);
    if(have)return have;
    cut++;
    return {path:entry.path,protocol:entry.protocol,cut:true};
  });
  // What ran after the question takes what is left, nearest first; a cut entry stays as a stub.
  const ran=after?.slice(0,evidenceLimits.later).map((entry):TapeEntry=>{
    const own=capped(entry,evidenceLimits.body),size=bytes(own);
    if(size>room){cut++;return {path:entry.path,protocol:entry.protocol,cut:true};}
    room-=size;return own;
  });
  return {question,entries,later:[...later],...ran&&{after:ran},limits:{bytes:evidenceLimits.total,cut}};
}

/** The entry that the question is about, as the sample that a rule is checked against. Masked: only for the provider. */
export function markedSample(evidence:QuestionEvidence):PredicateSample|undefined {
  const entry=evidence.entries.find(item=>item.marked);
  return entry&&entrySample(entry);
}
/** One entry of the tape as the sample that a rule reads. */
export function entrySample(entry:TapeEntry):PredicateSample|undefined {
  if(entry.page)return {body:entry.page.after?.text??'',elements:entry.page.after?.elements??[],
    ...entry.page.after&&{url:entry.page.after.url,title:entry.page.after.title}};
  if(entry.response?.body===undefined)return;
  const {status,body}=entry.response,sample:PredicateSample={...(typeof status==='number'&&{status}),body};
  return entry.protocol==='websocket'||entry.protocol==='grpc'?{...sample,reply:replyOf(entry.protocol,typeof status==='number'?status:undefined,body)}:sample;
}

/** The reply of a WebSocket or gRPC entry as a rule reads it. A streamed or received list is one message per item, a unary reply is one message. */
export function replyOf(kind:'websocket'|'grpc',status:number|undefined,body:string):ProtocolReply {
  let list:unknown[]|undefined;
  try{const parsed:unknown=JSON.parse(body);if(Array.isArray(parsed))list=parsed;}catch{/* One message that is not JSON. */}
  const messages=(list??[body]).map(item=>typeof item==='string'?item:JSON.stringify(item));
  return {kind,messages,...(status!==undefined&&(kind==='websocket'?{closeCode:status}:{status}))};
}

/** Is it a tape the compiler may be given? Checked again at every boundary that carries one. */
export function validEvidence(evidence:unknown):evidence is QuestionEvidence {
  const e=evidence as QuestionEvidence;
  return !!e&&typeof e==='object'&&typeof e.question==='string'&&Array.isArray(e.entries)&&e.entries.length>0&&e.entries.length<=evidenceLimits.entries&&
    e.entries.filter(item=>item?.marked).length===1&&Array.isArray(e.later)&&e.later.length<=evidenceLimits.later&&(e.after===undefined||Array.isArray(e.after)&&e.after.length<=evidenceLimits.later)&&bytes(e)<=evidenceLimits.total+4096;
}

// A field or a key that holds a credential, or a value that a person typed.
const hiddenKey=/pass|secret|token|key|auth|cookie|credential|card|cvv|ssn|session|otp|pin$|sig(?:nature)?$/i;
const typedKey=/^(?:text|value|fill|type|keys|input|password)$/i;

/**
 * Text with the secrets of the project left out. `keys` hides the value of every key that names a credential, `typed` also what a person types,
 * and `structure` every value: a request body shows its keys only, because a field value may be shorter than any secret that could be matched.
 */
export function maskText(text:string,clean:(text:string)=>string,hide:'keys'|'typed'|'structure'='keys'):string {
  const hidden=(key:string)=>hiddenKey.test(key)||hide!=='keys'&&typedKey.test(key);
  const walk=(value:unknown,key?:string):unknown=>
    typeof value!=='object'&&(hide==='structure'&&value!==null||key!==undefined&&hidden(key))?'[hidden]':
    typeof value==='string'?clean(value):
    Array.isArray(value)?value.map(item=>walk(item)):
    value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,walk(v,k)])):value;
  try {return JSON.stringify(walk(JSON.parse(text)));} catch {/* Not JSON: a form or plain text. */}
  return clean(text.replace(/([^&=\s]+)=([^&\s]*)/g,(all,key:string)=>hide==='structure'||hidden(key)?key+'=[hidden]':all));
}

/** The steps that follow the question, as the project writes them, with typed values and credentials hidden. */
export function writtenLater(steps:readonly unknown[],clean:(text:string)=>string):string[] {
  return steps.slice(0,evidenceLimits.later).map(step=>trim(maskText(JSON.stringify(step),clean,'typed'),evidenceLimits.laterText));
}

