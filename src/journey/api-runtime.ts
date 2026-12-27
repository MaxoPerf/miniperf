import {validControlLabels} from './control.js';
import {parseStrictJson} from './strict-json.js';
import {evaluatePredicate,type Predicate,type ProtocolReply} from './predicate.js';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {extracts,inspect} from './http.js';
import {privateField} from './api-native-payload.js';
import {Headers} from 'undici';
import {redactProviderText} from '../assistant/provider.js';
import {redactEvidenceText} from '../evidence.js';
import {aiJson,collectCredentialValue} from './ai-json.js';
import {decision,controlDecision,decisionFailure} from './runtime.js';
import {decisionClock,type DecisionClock} from './decision-budget.js';
import {apiAllow,apiDestinations,apiMethods} from './api-destinations.js';

export interface ApiRuntimeResponse {
  /** Effective request method, when supplied by the transport. */
  method?:string;
  /** The transport already masked part of this body. Host masking still runs. */
  redacted?:boolean;
  status:number;
  body:string;
  headers?:Record<string,string>;
  /** The reply of a WebSocket or gRPC step for a compiled rule. Never sent to a model. */
  reply?:ProtocolReply;
  /** The step has no HTTP status: `status` only fills the wire shape and a rule never reads it. */
  statusless?:true;
}

export type ApiRuntimeMode='assert'|'act'|'type'|'read'|'decide';
export {apiAllow,apiDestinations,apiMethods};
const envelope={schemaVersion:z.literal(2),observationId:z.string().min(1).max(64)};
export const apiRequestReply=z.strictObject({...envelope,kind:z.literal('request'),method:z.string().max(16),url:z.string().max(2048)});
export const apiValueReply=z.strictObject({...envelope,kind:z.literal('value'),path:z.string().max(128)});
export const apiUncertainReply=decision.options[2];

export interface ApiRuntimeEvidence {
  schemaVersion:2;
  observationId:string;
  mode:ApiRuntimeMode;
  response:{status:number;body:string;headers?:Record<string,string>};
  redacted:boolean;
  labels?:string[];
  allow?:{origins:string[];methods:string[]};
  lookups?:{name:string;result:unknown}[];
}

export interface ApiRuntimeProvider {
  /** Confirm one exact, authored request before sending. No prior response or tool access. */
  decideRequest?(instruction:string,evidence:import('./api-request-intent.js').RequestEvidence,signal:AbortSignal):Promise<unknown>;
  decideControl?(instruction:string,evidence:unknown,signal:AbortSignal):Promise<unknown>;
  decideApi(instruction:string,evidence:ApiRuntimeEvidence,signal:AbortSignal,
    access?:import('./provider.js').JourneyToolAccess):Promise<unknown>;
}

export interface ApiRuntimeOptions {
  /** Runs caller hooks off the decision clock. */
  predicate?:Predicate;
  clock?:DecisionClock;
  provider:ApiRuntimeProvider;
  signal:AbortSignal;
  /** The executor must verify the reviewed operation, destination and cost approval. */
  allowRuntime:boolean;
  budget:{remaining:number};
  userBudget?:{remaining:number};
  timeoutMs?:number;
  secrets?:readonly string[];
  /** Defaults to assert. Other modes return a choice for the host to apply. */
  mode?:ApiRuntimeMode;
  labels?:string[];
  /** Required for act and type. */
  allow?:{origins:string[];methods?:string[]};
}

export interface ApiRuntimeReceipt {
  observationId:string;
  value?:boolean|string;
  outcome:'passed'|'assertion_failed'|'operational_failure';
  reasonCode:string;
  decisions:0|1;
  aiMs:number;
  /** Time spent waiting for a provider slot, apart from model latency. */
  queueMs?:number;
  /** A checked request for act and type, or the value read from the response. */
  choice?:{method:string;url:string}|{value:string|number|boolean};
}

const credential=/\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_\w{30,}|sk-[\w-]{25,})/i;
const unsafe=()=>Error('Unsafe API evidence');
function safeText(value:string){
  if(credential.test(value)||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))throw unsafe();
  return redactProviderText(redactEvidenceText(value));
}

// Header names with values that identify nobody. Any other one is sent only when the line names it.
const publicHeader=/^(?:content-(?:type|length|encoding|language|disposition)|cache-control|expires|last-modified|etag|age|vary|allow|location|retry-after|accept-ranges|date|server|access-control-[\w-]+|strict-transport-security|x-content-type-options|x-frame-options|referrer-policy|(?:x-)?ratelimit-[\w-]+|deprecation|sunset)$/i;
const privateHeader=/cookie|auth|session|csrf|xsrf|signature|nonce|(?:^|-)(?:sid|pin|otp|code|token|key|secret|pass\w*|pwd)(?:-|$)/i;
/** Hides the columns of a CSV whose names stand for a credential. */
function maskedCsv(body:string){
  const secret=new Set<number>();
  let row=0,column=0;
  return body.replace(/("(?:[^"]|"")*"|[^",;\t\r\n]*)([,;\t]|\r?\n|$)/g,(all,cell:string,end:string)=>{
    const name=cell.replace(/^"|"$/g,'').trim(),at=column;
    if(!row&&(privateField.test(name)||privateHeader.test(name.replace(/[\s_]+/g,'-'))))secret.add(at);
    const hide=row>0&&secret.has(at)&&name!=='';
    if(/[\r\n]/.test(end)){row++;column=0;}else column++;
    return hide?'[REDACTED]'+end:all;
  });
}
function observation(observationId:string,instruction:string,response:ApiRuntimeResponse,secrets:readonly string[],
  mode:ApiRuntimeMode,allow?:ApiRuntimeEvidence['allow'],labels?:string[]) {
  const {status,body,headers}=response;
  if(!Number.isInteger(status)||status<100||status>599||typeof body!=='string'||
     body.length>32768||Buffer.byteLength(body)>32768||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body)) throw unsafe();
  if(!Array.isArray(secrets)||secrets.length>128||secrets.some(s=>typeof s!=='string'||s.length>32768)) throw unsafe();
  const sensitive=new Set(secrets.filter(Boolean));
  const statusOnly=response.method==='HEAD'&&body==='';
  if(response.method==='HEAD'&&!statusOnly)throw unsafe();
  let contentType:string|undefined;
  if(headers!==undefined){
    if(!headers||typeof headers!=='object'||Array.isArray(headers)||Object.keys(headers).length>128) throw unsafe();
    let remaining=32768;
    for(const [name,value] of Object.entries(headers)){
      if(typeof value!=='string'||(remaining-=name.length+value.length)<0) throw unsafe();
      if(privateField.test(name))collectCredentialValue(sensitive,value);
      if(name.toLowerCase()==='content-type'){
        if(contentType!==undefined)throw unsafe();
        contentType=value.split(';',1)[0].trim().toLowerCase();
        if(!statusOnly&&!/^text\/(?:plain|csv)$/.test(contentType)&&!/^application\/(?:[\w.-]+\+)?json$/.test(contentType))throw unsafe();
      }
    }
  }
  // Inspect decoded JSON keys and strings, including escaped credentials.
  // Never send a truncated document or fall back to raw text on parse failure.
  const json=!statusOnly&&(contentType?.endsWith('json')||contentType!=='text/csv'&&/^\s*[\[{"]/.test(body));
  if(!json&&/^\s*</.test(body))throw unsafe();
  const csv=contentType==='text/csv'?maskedCsv(body):body;
  const data:unknown=json?JSON.parse(body):csv;
  let redacted=response.redacted===true||csv!==body,nodes=4096;
  // Collect sensitive values before visiting public fields: the same token
  // may appear earlier under an unrelated key.
  function scan(value:unknown,depth:number,masked=false){
    if(depth>16||--nodes<0||sensitive.size>512)throw unsafe();
    if(value&&typeof value==='object'){
      for(const [key,child] of Object.entries(value))scan(child,depth+1,masked||privateField.test(key));
    }else if(masked&&(typeof value==='string'||typeof value==='number'))collectCredentialValue(sensitive,String(value));
  }
  scan(data,0);
  function clean(value:unknown):unknown {
    if(Array.isArray(value))return value.map(clean);
    if(value&&typeof value==='object'){
      const entries=[];
      for(const [key,item] of Object.entries(value)){
        if(privateField.test(key)){redacted=true;continue;}
        if(safeText(key)!==key)throw unsafe();
        entries.push([key,clean(item)]);
      }
      return Object.fromEntries(entries);
    }
    if(typeof value==='string'){
      for(const secret of sensitive)if(secret&&value.includes(secret)){redacted=true;return '[REDACTED]';}
      // Absolute links are masked. Keep those on a reviewed origin usable,
      // only after the secret check above saw the original spelling.
      const linked=(allow?.origins??[]).reduce(
        (text,item)=>text.split(item+'/').join(item.slice(item.indexOf(':')+1)+'/'),value);
      const text=safeText(linked);
      if(text!==linked)redacted=true;
      return text;
    }
    if(typeof value==='number'&&Number.isInteger(value)&&!Number.isSafeInteger(value))throw unsafe();
    return value;
  }
  // A value is readable only when the model could see it unmasked.
  function read(path:string) {
    let value:unknown=body;
    try {
      if(json){
        const selector=extracts.parse({value:path}).value;
        if(!('jsonpath' in selector)||selector.jsonpath.keys.some(key=>typeof key==='string'&&privateField.test(key)))return;
        value=inspect({extract:{value:selector}},status,new Headers(),body,'',false).value;
      }else if(path!=='$')return;
      if(!['string','number','boolean'].includes(typeof value)||clean(value)!==value)return;
    } catch {return;}
    return value as string|number|boolean;
  }
  const text=json?aiJson(clean(data),sensitive,32768):clean(csv) as string;
  // Only a line that speaks of headers sees them, and never one that may hold a credential.
  const shown=/\bheaders?\b|(?<!\p{L})(?:kopfzeile|en-t[êe]te|cabecera|encabezado|cabeçalho|intestazione)/iu.test(instruction)?Object.entries(headers??{}).filter(([name,value])=>
    /^[\w-]{1,64}$/.test(name)&&(publicHeader.test(name)||name.toLowerCase().split('-').every(word=>word==='x'||new RegExp('(?<![a-z\\d])'+word+'(?![a-z\\d])','i').test(instruction)))&&!privateField.test(name)&&!privateHeader.test(name)&&value.length<=256&&!credential.test(value)&&clean(value)===value).slice(0,40):[];
  const evidence:ApiRuntimeEvidence={schemaVersion:2,observationId,mode,response:{status,body:text,...(shown.length&&{headers:Object.fromEntries(shown)})},redacted,
    ...(allow&&{allow}),...(labels!==undefined&&{labels})};
  if(safeText(instruction)!==instruction)throw unsafe();
  const snapshot=JSON.parse(aiJson({instruction,evidence},sensitive,65536)).evidence as ApiRuntimeEvidence;
  if(snapshot.labels!==undefined&&!validControlLabels(snapshot.labels))throw unsafe();
  // The reviewed origin and method lists bound every model choice.
  function request(method:string,target:string) {
    const url=URL.parse(target);
    if(!allow||!url||!allow.origins.includes(url.origin)||url.username||url.password||target.includes('#')||
        !allow.methods.includes(method)||mode==='type'&&(method==='GET'||method==='HEAD'))return;
    // The origin is reviewed. Look for secrets in what the model could add to it.
    const tail=url.pathname+url.search;
    let decoded:string;
    try {decoded=decodeURIComponent(tail);} catch {return;}
    if(credential.test(decoded)||decoded.includes('[REDACTED]'))return;
    for(const secret of sensitive)
      if(secret.length>=4&&(decoded.includes(secret)||tail.includes(secret)))return;
    return {method,url:url.href};
  }
  return {evidence:snapshot,read,request};
}

/** A compiled check runs in this process, so it reads the response as received. Masking protects what a model sees. */
const wholeResponse=(observationId:string,{status,body,redacted,reply,statusless}:ApiRuntimeResponse)=>
  ({domain:'http' as const,observationId,fresh:true,complete:true,redacted:redacted===true,...(!statusless&&{status}),body,...(reply&&{reply})});

/** A response a question is compiled with: the original for the local check and a masked copy for the provider. None when it cannot be masked. */
export function httpSample({status,body}:{status:number;body:string},secrets:readonly string[]) {
  try {return {seen:{status,body},shown:{status,body:observation('sample','',{status,body},secrets,'decide').evidence.response.body}};}
  catch {return undefined;}
}

/** The host evaluates read-only checks without admitting a provider. */
export function compiledApiAssertion(predicate:Predicate,instruction:string,response:ApiRuntimeResponse,secrets:readonly string[]):ApiRuntimeReceipt {
  const observationId=randomUUID();
  const base={observationId,decisions:0 as const,aiMs:0};
  try{
    if(/^\s*[\[{"]/.test(response.body))parseStrictJson(response.body);
    // Nothing leaves the process here. What the reviewed line says, such as a header value to send, is no secret to its own check.
    observation(observationId,'',response,secrets.filter(value=>!instruction.includes(value)),'assert');
    const value=evaluatePredicate(predicate,wholeResponse(observationId,response),observationId);
    if(typeof value!=='boolean')throw unsafe();
    return {...base,outcome:value?'passed':'assertion_failed',reasonCode:value?'assertion_passed':'RUNTIME_AI_ASSERTION_FALSE'};
  }catch{return {...base,outcome:'operational_failure',reasonCode:'RUNTIME_AI_EVIDENCE_UNAVAILABLE'};}
}

/** One decision on one completed response. It never sends a request. */
export async function evaluateApiRuntime(instruction:string,response:ApiRuntimeResponse,
  options:ApiRuntimeOptions):Promise<ApiRuntimeReceipt>{
  const observationId=randomUUID();
  let started:number|undefined,offBefore=0;
  const clock=options.clock??decisionClock();
  // Model time, without the caller's hooks.
  const elapsed=()=>performance.now()-started!-(clock.offMs-offBefore);
  const receipt=(reasonCode:string,outcome:ApiRuntimeReceipt['outcome']='operational_failure'):ApiRuntimeReceipt=>({
    observationId,outcome,reasonCode,decisions:started===undefined?0:1,
    aiMs:started===undefined?0:Math.round(elapsed()),
  });
  const timeout=options.timeoutMs===undefined?20000:options.timeoutMs;
  if((options.allowRuntime!==true&&!options.predicate)||!(options.signal instanceof AbortSignal)||
     !Number.isSafeInteger(timeout)||timeout<1||timeout>20000)
    return receipt('RUNTIME_AI_NOT_AUTHORIZED');
  if(options.signal.aborted)return receipt('RUNTIME_AI_CANCELLED');
  if(typeof instruction!=='string'||!instruction.trim()||instruction.length>2000)
    return receipt('RUNTIME_AI_INVALID_STEP');
  const mode=options.mode??'assert';
  let allow:ApiRuntimeEvidence['allow'];
  if(mode==='act'||mode==='type'){
    const reviewed=apiDestinations.safeParse(options.allow);
    if(!reviewed.success)return receipt('RUNTIME_AI_NOT_AUTHORIZED');
    allow=reviewed.data;
  }else if(mode!=='assert'&&mode!=='read'&&mode!=='decide')return receipt('RUNTIME_AI_INVALID_STEP');
  if(mode==='decide'&&options.predicate){
    try {
      observation(observationId,instruction,response,options.secrets??[],mode,undefined,options.labels);
      const value=evaluatePredicate(options.predicate,wholeResponse(observationId,response),observationId);
      if(options.labels ? typeof value!=='string'||!options.labels.includes(value) : typeof value!=='boolean')throw Error('Invalid predicate value');
      return {...receipt('decided','passed'),value};
    } catch {return receipt('RUNTIME_AI_EVIDENCE_UNAVAILABLE');}
  }
  if(typeof (mode==='decide'?options.provider?.decideControl:options.provider?.decideApi)!=='function')return receipt('RUNTIME_AI_PROVIDER_UNAVAILABLE');
  const budgets=new Set([options.budget]);
  if(options.userBudget!==undefined)budgets.add(options.userBudget);
  for(const entry of budgets){
    const counter=entry&&Object.getOwnPropertyDescriptor(entry,'remaining');
    if(!counter?.writable||!Number.isSafeInteger(counter.value)||counter.value<1)
      return receipt('RUNTIME_AI_BUDGET_EXCEEDED');
  }
  let observed;
  try {observed=observation(observationId,instruction,response,options.secrets===undefined?[]:options.secrets,mode,allow,mode==='decide'?options.labels:undefined);}
  catch {return receipt('RUNTIME_AI_EVIDENCE_UNAVAILABLE');}

  const signal=AbortSignal.any([options.signal,clock.start(timeout)]);
  const interrupted=()=>receipt(options.signal.aborted?'RUNTIME_AI_CANCELLED':'RUNTIME_AI_TIMEOUT');
  let stop!:()=>void;
  const cancelled=new Promise<void>(resolve=>{stop=resolve;});
  signal.addEventListener('abort',stop,{once:true});
  try {
    if(signal.aborted)return interrupted();
    // Reserve both counters synchronously, before yielding to a concurrent user.
    // The provider may have incurred a cost even if its answer never arrives.
    for(const entry of budgets)entry.remaining--;
    offBefore=clock.offMs;
    started=performance.now();
    const evidence=structuredClone(observed.evidence);
    const raw=await Promise.race([(mode==='decide'?options.provider.decideControl!(instruction,evidence,signal):options.provider.decideApi!(instruction,evidence,signal)),cancelled]);
    if(clock.failure)return receipt('RUNTIME_AI_HOOK_FAILED');
    if(signal.aborted||elapsed()>=timeout)return interrupted();
    if(mode==='decide'){
      const reply=controlDecision.safeParse(raw);
      if(!reply.success)return receipt('RUNTIME_AI_DECISION_INVALID');
      if(reply.data.observationId!==observationId)return receipt('RUNTIME_AI_TARGET_CHANGED');
      const value=reply.data.value;
      const labels=observed.evidence.labels;
      if(labels ? typeof value!=='string'||!labels.includes(value) : typeof value!=='boolean')return receipt('RUNTIME_AI_DECISION_INVALID');
      return {...receipt('decided','passed'),value};
    }
    if(mode!=='assert'){
      const schema=mode==='read'?apiValueReply:apiRequestReply;
      const reply=z.union([schema,apiUncertainReply]).safeParse(raw);
      if(!reply.success)return receipt('RUNTIME_AI_PROVIDER_UNAVAILABLE');
      if(reply.data.observationId!==observationId)return receipt('RUNTIME_AI_TARGET_CHANGED');
      if(reply.data.kind==='action')return receipt('RUNTIME_AI_TARGET_UNCERTAIN');
      if(reply.data.kind==='value'){
        const value=observed.read(reply.data.path);
        return value===undefined?receipt('RUNTIME_AI_VALUE_UNAVAILABLE')
          :{...receipt('read','passed'),choice:{value}};
      }
      const choice=observed.request(reply.data.method,reply.data.url);
      return choice?{...receipt(mode==='type'?'typed':'requested','passed'),choice}
        :receipt('RUNTIME_AI_REQUEST_DENIED');
    }
    const parsed=decision.options[0].safeParse(raw);
    if(!parsed.success)return receipt('RUNTIME_AI_PROVIDER_UNAVAILABLE');
    if(parsed.data.observationId!==observationId)return receipt('RUNTIME_AI_TARGET_CHANGED');
    if(parsed.data.outcome==='uncertain')return receipt('RUNTIME_AI_ASSERTION_UNCERTAIN');
    if(parsed.data.outcome==='fail')return receipt('RUNTIME_AI_ASSERTION_FALSE','assertion_failed');
    return receipt('assertion_passed','passed');
  } catch(error) {
    if(clock.failure)return receipt('RUNTIME_AI_HOOK_FAILED');
    if(signal.aborted)return interrupted();
    if(mode==='decide')return receipt(decisionFailure(error).message);
    const code=error instanceof Error&&'code' in error?error.code:undefined;
    if(code==='timeout')return receipt('RUNTIME_AI_TIMEOUT');
    if(code==='cancelled')return receipt('RUNTIME_AI_CANCELLED');
    if(code==='unauthorized')return receipt('RUNTIME_AI_NOT_AUTHORIZED');
    if(code==='refused')return receipt('RUNTIME_AI_PROVIDER_REFUSED');
    return receipt('RUNTIME_AI_PROVIDER_UNAVAILABLE');
  } finally {
    clock.stop();
    signal.removeEventListener('abort',stop);
  }
}

/** Evaluate a read-only control on the current response. */
export function evaluateApiControl(instruction:string,response:ApiRuntimeResponse,options:ApiRuntimeOptions){
  return evaluateApiRuntime(instruction,response,{...options,mode:'decide'});
}
