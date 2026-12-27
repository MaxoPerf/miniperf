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
  const last=tape.length-1,kept=new Map<number,TapeEntry>(),stub=(entry:TapeEntry):TapeEntry=>({path:entry.path,protocol:entry.protocol,cut:true});
  // A tape of more than the limit loses its farthest entries altogether: what stays is a valid tape, nearest to the question first.
  const first=Math.max(0,last-(evidenceLimits.entries-1));
  let cut=first,room=evidenceLimits.total-bytes(question)-bytes(later);
  const marked={...capped(tape[last],evidenceLimits.marked),marked:true as const};
  room-=bytes(marked);
  // Every other entry costs at least its stub, so the stubs are paid for before any entry is kept whole.
  for(let at=first;at<last;at++)room-=bytes(stub(tape[at]));
  for(let at=last-1;at>=first;at--){
    const entry=capped(tape[at],evidenceLimits.body),extra=bytes(entry)-bytes(stub(tape[at]));
    if(extra>room)break;
    room-=extra;kept.set(at,entry);
  }
  const entries=tape.slice(first).map((entry,offset):TapeEntry=>{
    const at=first+offset;
    if(at===last)return marked;
    const have=kept.get(at);
    if(have)return have;
    cut++;
    return stub(entry);
  });
  // What ran after the question takes what is left, nearest first; a cut entry stays as a stub.
  const ran=after?.slice(0,evidenceLimits.later).map((entry):TapeEntry=>{
    const own=capped(entry,evidenceLimits.body),size=bytes(own);
    if(size>room){cut++;room-=bytes(stub(entry));return stub(entry);}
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
const hiddenKey=/pass|pwd|secret|token|key|auth|cookie|credential|card|cvv|ssn|session|otp|jwt|bearer|pin$|pw$|sig(?:nature)?$/i;
const typedKey=/^(?:text|value|fill|type|keys|input|password)$/i;
// The only literals of a step that is not yet run that may be shown: what kind of step it is and where it goes.
const outlineKey=/^(?:method|action|css|role|url|path)$/i;

// The same test as a secret-looking path segment of a shown address (see `secretSegment` of the page look, which this leaf module cannot import).
const secretLooking=(segment:string,clean:(text:string)=>string)=>{
  let text=segment;
  try{text=decodeURIComponent(segment);}catch{/* Keep the raw segment. */}
  return clean(text)!==text||/[^@]@[^@]+\.[^@]/.test(text)||/^eyJ[\w-]+\.[\w-]+\./.test(text)||text.length>=16&&/\d/.test(text);
};

/**
 * Text with the secrets of the project left out. `keys` hides everything below every key that names a credential, `typed` also what a person types,
 * `structure` every value (a request body shows its keys only, because a field value may be shorter than any secret that could be matched) and
 * `outline` every value except the kind of step and where it goes. The result is cleaned once more as a whole.
 */
export function maskText(text:string,clean:(text:string)=>string,hide:'keys'|'typed'|'structure'|'outline'='keys'):string {
  const hidden=(key:string)=>hiddenKey.test(key)||hide==='typed'&&typedKey.test(key);
  const walk=(value:unknown,key?:string):unknown=>{
    if(value===null)return value;
    // Everything below a key that names a credential is hidden, whether it is one value, an object or a list.
    if(key!==undefined&&hidden(key))return '[hidden]';
    if(typeof value==='string'&&hide==='outline'&&key!==undefined&&outlineKey.test(key)){
      const name=key.toLowerCase();
      // A written address shows no query or user name and no secret-looking path segment; a selector that holds a value is hidden.
      if(name==='css'&&/value\s*=/i.test(value))return '[hidden]';
      if(name==='url')return clean(value.replace(/[?#].*$/,'').replace(/\/\/[^@/]*@/,'//').split('/').map(part=>secretLooking(part,clean)?':redacted':part).join('/'));
      return clean(value);
    }
    if(typeof value!=='object'&&(hide==='structure'||hide==='outline'))return '[hidden]';
    if(typeof value==='string')return clean(value);
    if(Array.isArray(value))return value.map(item=>walk(item));
    return value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,walk(v,k)])):value;
  };
  try {return clean(JSON.stringify(walk(JSON.parse(text))));} catch {/* Not JSON: a form or plain text. */}
  return clean(text.replace(/([^&=\s]+)=([^&\s]*)/g,(all,key:string)=>hide==='structure'||hide==='outline'||hidden(key)?key+'=[hidden]':all));
}

/** The steps that follow the question, as the project writes them, with every value hidden except the kind of step and where it goes. */
export function writtenLater(steps:readonly unknown[],clean:(text:string)=>string):string[] {
  return steps.slice(0,evidenceLimits.later).map(step=>trim(maskText(JSON.stringify(step),clean,'outline'),evidenceLimits.laterText));
}

