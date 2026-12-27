import {createHash} from 'node:crypto';
import type {PredicateSample,ProtocolReply} from './predicate.js';
import type {LookResult} from './question-look.js';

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

/**
 * What the MaxoPerf broker takes of each field of a tape and of the looks (a mirror of its `miniperf-question-evidence.ts`; a field over its cap
 * refuses the whole request). Counted in characters, as the broker counts them. Where the engine's own limit is smaller it stays in force.
 */
export const brokerLimits={path:2048,method:16,requestUrl:4096,headerName:256,headerValue:4096,status:64,messages:256,url:2048,title:1024,role:64,name:512,
  elements:512,calls:512,callIndex:100000,later:1024,question:2000,text:96*1024+4096,total:96*1024+4096,cut:100000,refused:512,look:16*1024,looks:6,looksBytes:48*1024,css:512,target:2048,part:255} as const;
/** The text cut to `limit` characters, the last of them the mark `…` (never half of a surrogate pair), as the page look cuts. */
export const clip=(text:string,limit:number)=>text.length<=limit?text:text.slice(0,limit-1).replace(/[\uD800-\uDBFF]$/,'')+'…';
const headerList=(headers:Record<string,string>|undefined)=>headers&&Object.fromEntries(Object.entries(headers)
  .filter(([name,value])=>name.length<=brokerLimits.headerName&&typeof value==='string').map(([name,value])=>[name,clip(value,brokerLimits.headerValue)]));
const snapshotOf=(page:PageSnapshot|undefined,mark:{cut:boolean}):PageSnapshot|undefined=>{
  if(!page)return page;
  const text=clip(page.text,brokerLimits.text);
  if(text!==page.text)mark.cut=true;
  return {url:clip(page.url,brokerLimits.url),title:clip(page.title,brokerLimits.title),text,
    elements:page.elements.slice(0,brokerLimits.elements).map(item=>({role:clip(item.role,brokerLimits.role),name:clip(item.name,brokerLimits.name)}))};
};
/** One entry as the broker takes it: only the fields it knows, each within its cap. A body or text that is cut marks the entry `cut`. */
export function fitEntry(entry:TapeEntry):TapeEntry {
  const mark={cut:!!entry.cut},text=(value:string|undefined)=>{if(value===undefined)return value;const out=clip(value,brokerLimits.text);if(out!==value)mark.cut=true;return out;};
  const fit:TapeEntry={path:clip(entry.path,brokerLimits.path),protocol:entry.protocol,...entry.marked&&{marked:true}};
  if(entry.request)fit.request={...entry.request.method!==undefined&&{method:clip(entry.request.method,brokerLimits.method)},url:clip(entry.request.url,brokerLimits.requestUrl),
    ...entry.request.headers&&{headers:headerList(entry.request.headers)},...entry.request.body!==undefined&&{body:clip(entry.request.body,brokerLimits.text)}};
  if(entry.response){
    const {status}=entry.response;
    fit.response={...(typeof status==='string'?{status:clip(status,brokerLimits.status)}:Number.isFinite(status)?{status:Math.trunc(status as number)}:{}),
      ...entry.response.headers&&{headers:headerList(entry.response.headers)},...entry.response.body!==undefined&&{body:text(entry.response.body)},
      ...entry.response.messages&&{messages:entry.response.messages.slice(0,brokerLimits.messages).map(item=>text(item)!)},
      ...entry.response.trailers&&{trailers:headerList(entry.response.trailers)}};
  }
  if(entry.page)fit.page={...entry.page.before&&{before:snapshotOf(entry.page.before,mark)},...entry.page.after&&{after:snapshotOf(entry.page.after,mark)},
    ...entry.page.screenshot!==undefined&&{screenshot:entry.page.screenshot},
    ...entry.page.calls&&{calls:entry.page.calls.filter(at=>Number.isInteger(at)&&at>=0&&at<=brokerLimits.callIndex).slice(0,brokerLimits.calls)}};
  if(mark.cut)fit.cut=true;
  return fit;
}
/**
 * The tape as the broker takes it, whatever built it. Every field is clipped to its cap, only the nearest entries stay when there are too many and
 * the whole is kept under the broker's size by turning the farthest entries into stubs. `buildEvidence` returns it and a provider applies it again.
 */
export function fitEvidence(evidence:QuestionEvidence):QuestionEvidence {
  const stub=(entry:TapeEntry):TapeEntry=>({path:entry.path,protocol:entry.protocol,cut:true,...entry.marked&&{marked:true as const}});
  const entries=evidence.entries.slice(-evidenceLimits.entries).map(fitEntry);
  const fit:QuestionEvidence={question:clip(evidence.question,brokerLimits.question),entries,later:evidence.later.slice(0,evidenceLimits.later).map(item=>clip(item,brokerLimits.later)),
    ...evidence.after&&{after:evidence.after.slice(0,evidenceLimits.later).map(fitEntry)},
    limits:{bytes:Math.min(evidence.limits.bytes,brokerLimits.total),cut:Math.min(evidence.limits.cut,brokerLimits.cut)}};
  const marked=entries.findIndex(item=>item.marked);
  for(let at=0;bytes(fit)>brokerLimits.total&&at<entries.length;at++)if(at!==marked&&!entries[at].cut)entries[at]=stub(entries[at]);
  for(let at=0;bytes(fit)>brokerLimits.total&&fit.after&&at<fit.after.length;at++)fit.after[at]=stub(fit.after[at]);
  // The entry that the question is about may still be over: its elements are halved (page before the question first) until the whole fits.
  for(const side of ['before','after'] as const)for(let more=true;more&&bytes(fit)>brokerLimits.total;){
    const shownPage=marked<0?undefined:entries[marked].page?.[side];
    more=!!shownPage&&shownPage.elements.length>0;
    if(more)shownPage!.elements=shownPage!.elements.slice(0,Math.floor(shownPage!.elements.length/2));
  }
  return fit;
}
/** What the looks brought as the broker takes it: the newest six, each field within its cap, no screenshot (`image` stays only with `image:true`, for a provider that attaches it itself), and all of them under 48 KiB. */
export function fitLooks<T extends LookResult&{image?:string}>(looked:readonly T[],keep?:{image:boolean}):T[] {
  const whole=(value:number|undefined,top:number)=>value===undefined||!Number.isFinite(value)?undefined:Math.min(top,Math.max(0,Math.trunc(value)));
  const out=looked.slice(-brokerLimits.looks).map(item=>{
    const ref=whole(item.ref,255),part=whole(item.part,brokerLimits.part),parts=whole(item.parts,brokerLimits.part);
    const target=item.probe?.target?clip(item.probe.target,brokerLimits.target):undefined;
    return {look:item.look,...ref!==undefined&&{ref},...item.css&&{css:clip(item.css,brokerLimits.css)},...part!==undefined&&{part},
      ...item.probe&&{probe:{kind:item.probe.kind,...target&&{target}}},...item.refused!==undefined&&{refused:clip(item.refused,brokerLimits.refused)},
      ...item.text!==undefined&&{text:clip(item.text,brokerLimits.look)},...item.dom!==undefined&&{dom:clip(item.dom,brokerLimits.look)},
      ...parts!==undefined&&{parts},...item.call&&{call:fitEntry(item.call)},...keep?.image&&item.image!==undefined&&{image:item.image}} as T;
  });
  // Over the size: the longest text of the oldest look is halved first, until the looks fit. The image is not counted, it travels as an attachment.
  const size=()=>Buffer.byteLength(JSON.stringify(out.map(({image,...item}:T)=>item)));
  while(size()>brokerLimits.looksBytes){
    const longest=out.flatMap((item,at)=>(['text','dom'] as const).map(key=>({at,key,length:item[key]?.length??0}))).sort((a,b)=>b.length-a.length)[0];
    if(longest.length>1){const item=out[longest.at];item[longest.key]=clip(item[longest.key]!,Math.floor(longest.length/2));continue;}
    const call=out.findIndex(item=>item.call);
    if(call<0)break;
    delete out[call].call;
  }
  return out;
}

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
  return fitEvidence({question,entries,later:[...later],...ran&&{after:ran},limits:{bytes:evidenceLimits.total,cut}});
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

/** Does the broker take the tape as it is? A tape that clipping would change is refused here, before the platform refuses the whole visit. */
const withinBroker=(evidence:QuestionEvidence)=>{try{return canonical(fitEvidence(evidence))===canonical(evidence);}catch{return false;}};

/** Is it a tape the compiler may be given? Checked again at every boundary that carries one. */
export function validEvidence(evidence:unknown):evidence is QuestionEvidence {
  const e=evidence as QuestionEvidence;
  return !!e&&typeof e==='object'&&typeof e.question==='string'&&Array.isArray(e.entries)&&e.entries.length>0&&e.entries.length<=evidenceLimits.entries&&
    e.entries.filter(item=>item?.marked).length===1&&Array.isArray(e.later)&&e.later.length<=evidenceLimits.later&&(e.after===undefined||Array.isArray(e.after)&&e.after.length<=evidenceLimits.later)&&bytes(e)<=evidenceLimits.total+4096&&withinBroker(e);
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

