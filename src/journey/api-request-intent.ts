import {randomUUID} from 'node:crypto';
import type {ApiRuntimeProvider,ApiRuntimeReceipt} from './api-runtime.js';
import {redactEvidenceText} from '../evidence.js';
import {aiJson} from './ai-json.js';
import {startURL} from './starter.js';
import {validateApiLiteral} from './api-native-payload.js';
import {literalCredential} from './public-literal.js';
import {fields,only,type Fields} from './project.js';

export type Request = { method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; status: number; followRedirects: false };

// Only the author can choose a destination, operation or acceptance criterion.
export function apiIntentRequest(instruction: string): Request {
  const match =
    typeof instruction === 'string' &&
    instruction.length <= 2000 &&
    /^(GET|HEAD|POST|PUT|PATCH|DELETE) +(https?:\/\/[^\s?#\\]+) +(?:and +expect|expecting) +(?:status +)?([1-5]\d\d)\.?$/i.exec(
      instruction.trim(),
    );
  if (!match) throw Error('Use an explicit request such as GET https://example.org/items and expect 200');
  const [, method, url, status] = match;
  try {
    const target = new URL(startURL(url));
    const authority = url.split('/', 3)[2].toLowerCase();
    const port = target.protocol === 'http:' ? '80' : '443';
    const decoded = decodeURIComponent(url);
    if (
      (authority !== target.host && authority !== target.hostname + ':' + port) ||
      /[\x00-\x1f\x7f-\x9f\\]|\$\{|\/\.{1,2}(?:\/|$)/.test(decoded) ||
      redactEvidenceText(decoded) !== decoded
    )
      throw Error();
    aiJson([instruction, decoded], new Set(), 32768);
  } catch {
    throw Error('Use a literal public HTTP(S) URL without credentials, variables, query or fragment');
  }
  return { method: method.toUpperCase() as Request['method'], url, status: Number(status), followRedirects: false };
}

export type RequestGrant = {path:string;instruction:string;request:Request};

/** A runtime assertion, including one written as a sentence, cannot grant a request. */
export function runtimeRequestGrant(step:Fields,path:string):RequestGrant|undefined {
  if(!step.ai||typeof step.ai!=='object')return;
  const ai=fields(step.ai,path+'.ai');
  if(ai.action!=='request')return;
  only(step,['id','mode','ai'],path);
  only(ai,['mode','action','instruction','directives'],path+'.ai');
  if((ai.mode??step.mode)!=='runtime'||[step,ai].some(node=>
    Object.hasOwn(node,'mode')&&(typeof node.mode!=='string'||!['runtime','compiled','compile-on-run','auto','compile'].includes(node.mode))))
    throw Error(path+': compile this request first or choose explicit runtime mode');
  const {instruction,directives=[]}=ai;
  if(typeof instruction!=='string'||!Array.isArray(directives)||
     directives.some(value=>typeof value!=='string'||!value.trim()))
    throw Error(path+': specify a literal request and optional public directives');
  const request=apiIntentRequest(instruction);
  const prompt=[...directives,instruction].join('\n');
  try{
    if(prompt.length>2000||literalCredential(prompt)||literalCredential(decodeURIComponent(request.url)))throw Error();
    for(const text of directives)validateApiLiteral(text,path);
    aiJson(prompt,new Set(),32768);
  }catch{throw Error(path+': use public request instructions of at most 2000 characters');}
  return {path,instruction:prompt,request};
}

export type RequestEvidence = {schemaVersion:2;observationId:string;mode:'request';request:Request};

/** Hold the reviewed operation locally. A model can only confirm that operation
 * for this visit. A late, malformed or uncertain reply never releases a send. */
export async function confirmRuntimeRequest(grant:RequestGrant,provider:Partial<ApiRuntimeProvider>,
  signal:AbortSignal,timeoutMs:number,budget:{remaining:number},userBudget:{remaining:number},
  secrets:string[]):Promise<ApiRuntimeReceipt>{
  const observationId=randomUUID();
  let started:number|undefined;
  const receipt=(reasonCode:string,passed=false):ApiRuntimeReceipt=>({
    observationId,reasonCode,outcome:passed?'passed':'operational_failure',decisions:started===undefined?0:1,
    aiMs:started===undefined?0:Math.round(performance.now()-started),
  });
  const {request,instruction}=grant;
  if(typeof provider.decideRequest!=='function')return receipt('RUNTIME_AI_PROVIDER_UNAVAILABLE');
  if(budget.remaining<1||userBudget.remaining<1)return receipt('RUNTIME_AI_BUDGET_EXCEEDED');
  try{aiJson([instruction,decodeURIComponent(request.url)],new Set(secrets),32768);}
  catch{return receipt('RUNTIME_AI_EVIDENCE_UNAVAILABLE');}
  const active=AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]);
  let stop!:()=>void;
  const cancelled=new Promise<void>(resolve=>{stop=resolve;});
  active.addEventListener('abort',stop,{once:true});
  const interrupted=()=>receipt(signal.aborted?'RUNTIME_AI_CANCELLED':'RUNTIME_AI_TIMEOUT');
  try{
    if(active.aborted)return interrupted();
    const evidence:RequestEvidence={schemaVersion:2,observationId,mode:'request',request:{...request}};
    const expected=aiJson({schemaVersion:2,observationId,kind:'request',...request},new Set(),32768);
    budget.remaining--;
    userBudget.remaining--;
    started=performance.now();
    const raw=await Promise.race([provider.decideRequest(instruction,evidence,active),cancelled]);
    if(active.aborted||performance.now()-started>=timeoutMs)return interrupted();
    // Snapshot own data properties without getters or proxies. The comparison rejects extra fields.
    return aiJson(raw,new Set(),32768)===expected
      ?receipt('request_authorized',true):receipt('RUNTIME_AI_REQUEST_DENIED');
  }catch{return active.aborted?interrupted():receipt('RUNTIME_AI_PROVIDER_UNAVAILABLE');}
  finally{active.removeEventListener('abort',stop);}
}
