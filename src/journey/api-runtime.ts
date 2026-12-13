import {randomUUID} from 'node:crypto';
import {redactProviderText} from '../assistant/provider.js';
import {redactEvidenceText} from '../evidence.js';
import {aiJson,collectCredentials} from './ai-json.js';
import {decision} from './runtime.js';

export interface ApiRuntimeResponse {
  status:number;
  body:string;
  headers?:Record<string,string>;
}

export interface ApiRuntimeEvidence {
  schemaVersion:2;
  observationId:string;
  mode:'assert';
  response:{status:number;body:string};
  redacted:boolean;
}

export interface ApiRuntimeProvider {
  decideApi(instruction:string,evidence:ApiRuntimeEvidence,signal:AbortSignal):Promise<unknown>;
}

export interface ApiRuntimeOptions {
  provider:ApiRuntimeProvider;
  signal:AbortSignal;
  /** The executor must verify the reviewed operation, destination and cost approval. */
  allowRuntime:boolean;
  budget:{remaining:number};
  userBudget?:{remaining:number};
  timeoutMs?:number;
  secrets?:readonly string[];
}

export interface ApiRuntimeReceipt {
  observationId:string;
  outcome:'passed'|'assertion_failed'|'operational_failure';
  reasonCode:string;
  decisions:0|1;
  aiMs:number;
}

const privateField=/password|passwd|passcode|secret|token|authorization|cookie|credential|api[-_ ]?key|private[-_ ]?key|access[-_ ]?key|session|signature|email|phone|^pwd$/i;
const credential=/\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_\w{30,}|sk-[\w-]{25,})/i;
const unsafe=()=>Error('Unsafe API evidence');
function safeText(value:string){
  if(credential.test(value)||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))throw unsafe();
  return redactProviderText(redactEvidenceText(value));
}

function observation(observationId:string,instruction:string,response:ApiRuntimeResponse,secrets:readonly string[]) {
  const {status,body,headers}=response;
  if(!Number.isInteger(status)||status<100||status>599||typeof body!=='string'||
     body.length>32768||Buffer.byteLength(body)>32768||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body)) throw unsafe();
  if(!Array.isArray(secrets)||secrets.length>128||secrets.some(s=>typeof s!=='string'||s.length>32768)) throw unsafe();
  const sensitive=new Set(secrets.filter(Boolean));
  let contentType:string|undefined;
  if(headers!==undefined){
    if(!headers||typeof headers!=='object'||Array.isArray(headers)||Object.keys(headers).length>128) throw unsafe();
    let remaining=32768;
    for(const [name,value] of Object.entries(headers)){
      if(typeof value!=='string'||(remaining-=name.length+value.length)<0) throw unsafe();
      if(name.toLowerCase()==='content-type'){
        if(contentType!==undefined)throw unsafe();
        contentType=value.split(';',1)[0].trim().toLowerCase();
        if(contentType!=='text/plain'&&!/^application\/(?:[\w.-]+\+)?json$/.test(contentType))throw unsafe();
      }
    }
    // Never send headers. Also mask private header values echoed in the body.
    collectCredentials(sensitive,headers);
  }
  // Inspect decoded JSON keys and strings, including escaped credentials.
  // Never send a truncated document or fall back to raw text on parse failure.
  const json=contentType?.endsWith('json')||/^\s*[\[{"]/.test(body);
  if(!json&&/^\s*</.test(body))throw unsafe();
  const data:unknown=json?JSON.parse(body):body;
  let redacted=false,nodes=4096;
  // Collect sensitive values before visiting public fields: the same token
  // may appear earlier under an unrelated key.
  function scan(value:unknown,depth:number){
    if(depth>16||--nodes<0||sensitive.size>512)throw unsafe();
    if(value&&typeof value==='object'){
      collectCredentials(sensitive,value);
      for(const child of Object.values(value))scan(child,depth+1);
    }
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
      const text=safeText(value);
      if(text!==value)redacted=true;
      return text;
    }
    if(typeof value==='number'&&Number.isInteger(value)&&!Number.isSafeInteger(value))throw unsafe();
    return value;
  }
  const text=json?aiJson(clean(data),sensitive,32768):clean(body) as string;
  const evidence:ApiRuntimeEvidence={schemaVersion:2,observationId,mode:'assert',response:{status,body:text},redacted};
  if(safeText(instruction)!==instruction)throw unsafe();
  aiJson({instruction,evidence},sensitive,65536);
  return evidence;
}

/** One assertion on one completed response. No retry, tool invocation or browser action. */
export async function evaluateApiRuntime(instruction:string,response:ApiRuntimeResponse,
  options:ApiRuntimeOptions):Promise<ApiRuntimeReceipt>{
  const observationId=randomUUID();
  let started:number|undefined;
  const receipt=(reasonCode:string,outcome:ApiRuntimeReceipt['outcome']='operational_failure'):ApiRuntimeReceipt=>({
    observationId,outcome,reasonCode,decisions:started===undefined?0:1,
    aiMs:started===undefined?0:Math.round(performance.now()-started),
  });
  const timeout=options.timeoutMs===undefined?20000:options.timeoutMs;
  if(options.allowRuntime!==true||!(options.signal instanceof AbortSignal)||
     !Number.isSafeInteger(timeout)||timeout<1||timeout>20000)
    return receipt('RUNTIME_AI_NOT_AUTHORIZED');
  if(options.signal.aborted)return receipt('RUNTIME_AI_CANCELLED');
  if(typeof instruction!=='string'||!instruction.trim()||instruction.length>2000)
    return receipt('RUNTIME_AI_INVALID_STEP');
  if(typeof options.provider?.decideApi!=='function')return receipt('RUNTIME_AI_PROVIDER_UNAVAILABLE');
  const budgets=new Set([options.budget]);
  if(options.userBudget!==undefined)budgets.add(options.userBudget);
  for(const entry of budgets){
    const counter=entry&&Object.getOwnPropertyDescriptor(entry,'remaining');
    if(!counter?.writable||!Number.isSafeInteger(counter.value)||counter.value<1)
      return receipt('RUNTIME_AI_BUDGET_EXCEEDED');
  }
  let evidence;
  try {evidence=observation(observationId,instruction,response,options.secrets===undefined?[]:options.secrets);}
  catch {return receipt('RUNTIME_AI_EVIDENCE_UNAVAILABLE');}

  const controller=new AbortController();
  const signal=AbortSignal.any([options.signal,controller.signal]);
  const timer=setTimeout(()=>controller.abort(),timeout);
  const interrupted=()=>receipt(options.signal.aborted?'RUNTIME_AI_CANCELLED':'RUNTIME_AI_TIMEOUT');
  let stop!:()=>void;
  const cancelled=new Promise<void>(resolve=>{stop=resolve;});
  signal.addEventListener('abort',stop,{once:true});
  try {
    if(signal.aborted)return interrupted();
    // Reserve both counters synchronously, before yielding to a concurrent user.
    // The provider may have incurred a cost even if its answer never arrives.
    for(const entry of budgets)entry.remaining--;
    started=performance.now();
    const raw=await Promise.race([options.provider.decideApi(instruction,evidence,signal),cancelled]);
    if(signal.aborted||performance.now()-started>=timeout)return interrupted();
    const parsed=decision.options[0].safeParse(raw);
    if(!parsed.success)return receipt('RUNTIME_AI_PROVIDER_UNAVAILABLE');
    if(parsed.data.observationId!==observationId)return receipt('RUNTIME_AI_TARGET_CHANGED');
    if(parsed.data.outcome==='uncertain')return receipt('RUNTIME_AI_ASSERTION_UNCERTAIN');
    if(parsed.data.outcome==='fail')return receipt('RUNTIME_AI_ASSERTION_FALSE','assertion_failed');
    return receipt('assertion_passed','passed');
  } catch(error) {
    if(signal.aborted)return interrupted();
    const code=error instanceof Error&&'code' in error?error.code:undefined;
    if(code==='timeout')return receipt('RUNTIME_AI_TIMEOUT');
    if(code==='cancelled')return receipt('RUNTIME_AI_CANCELLED');
    if(code==='unauthorized'||code==='refused'||code==='unsupported_operation')return receipt('RUNTIME_AI_NOT_AUTHORIZED');
    return receipt('RUNTIME_AI_PROVIDER_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort',stop);
  }
}
