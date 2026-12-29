import {fetch} from '../fetch.js';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {allowanceAvailable,allowanceCode,allowanceFreeRemaining,allowanceResetAt} from '../schemas/mcp-free-allowance.js';
import type {ApiRuntimeProvider} from './api-runtime.js';
import {aiJson} from './ai-json.js';
import {parseStrictJson} from './strict-json.js';
import {decision} from './runtime.js';
import {fields,list,type Project} from './project.js';
import {childSlots,isQuestion,preparedControl,preparedHttpAssertion} from './control.js';

export interface FreeRuntimeOptions {
  origin?:string;
  onUsage?:(usage:{remaining:number;freeRemaining:number;resetAt:string})=>void;
}

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const allowance=z.object({remaining:z.number().int().min(0).max(30),freeRemaining:allowanceFreeRemaining,resetAt:allowanceResetAt});
const grant=allowance.extend({code:z.literal('admitted'),execution:z.string().regex(/^[a-f0-9]{64}$/),token:z.string().regex(/^[\w-]{43}$/),expiresAt:z.iso.datetime()});
const result=allowance.extend({code:z.literal('ok'),decision});
const unavailable=()=>Error('Free runtime unavailable. Check the API origin or select another runtime provider.');
/** Exhaustion guidance: reset time plus bring-your-own alternatives. Never switches provider or charges automatically. */
export const freeExhaustedAdvice=(reset:string)=>'Free runtime allowance exhausted. Reset '+reset+' (UTC, daily). Choose another runtime provider (bring your own: --runtime-provider with --runtime-model, --runtime-endpoint and --runtime-api-key-env) or retry after reset. Nothing was charged and no provider was switched.';
const exhausted=(reset:string)=>Object.assign(Error(freeExhaustedAdvice(reset)),{code:'free_exhausted'});

export function freeOrigin(origin='https://app.maxoperf.com'){
  const url=URL.parse(origin);
  if(!url||url.username||url.password||url.href!==url.origin+'/'||
      !(url.protocol==='https:'||url.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(url.hostname)))
    throw Error('Free runtime requires an HTTPS origin or loopback HTTP');
  return url.origin+'/v1/miniperf/runtime/';
}

const apiMode='api-assert';
function apiInstructionHash(text:unknown){
  if(typeof text!=='string'||!text.trim()||text.length>2000||text.includes('${')||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text))
    throw Error('Invalid runtime instruction');
  aiJson(text,new Set(),65536);
  return hash([apiMode,text.trim()]);
}

function manifest(project:Project){
  const steps=new Set<string>();
  function visit(rows:unknown[],api:boolean){
    for(const entry of rows){
      const row=fields(entry,'step');
      if((row.decide!==undefined||isQuestion(row.if)||row.switch!==undefined||isQuestion(row.waitFor)||row.while!==undefined||row.until!==undefined)&&preparedControl(row)?.mode!=='compiled')
        throw Error('Free runtime does not authorize AI controls. Select an explicitly authorized runtime provider.');
      if(row.ai!==undefined&&!preparedHttpAssertion(row)){
        const ai=fields(row.ai,'runtime action');
        if(ai.tools!==undefined&&list(ai.tools,'tools').length)
          throw Error('Free runtime does not accept tool calls. Select a tool-capable runtime provider.');
        const instruction=[...list(ai.directives??[],'directives'),ai.instruction].join('\n').trim();
        if(!instruction||instruction.length>2000||!['act','assert','type','read'].includes(String(ai.action)))
          throw Error('Invalid runtime instruction');
        if(api){
          if(ai.action!=='assert'||ai.input!==undefined)throw Error('Free HTTP runtime requires an assertion');
          steps.add(apiInstructionHash(instruction));
        }else steps.add(hash([ai.action,instruction]));
      }
      for(const slot of childSlots(row))visit(slot.steps,api);
    }
  }
  for(const plan of project.plans) visit(plan.steps,plan.executor==='http');
  if(steps.size>256) throw Error('Free runtime permits up to 256 distinct steps');
  return {nonce:randomUUID(),steps:[...steps]};
}

async function readReply(response:Response){
  if(!response.body)throw unavailable();
  const parts:Uint8Array[]=[];
  let size=0;
  for await(const part of response.body){
    size+=part.byteLength;
    if(size>8192)throw unavailable();
    parts.push(part);
  }
  return parseStrictJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));
}

// Tolerant of additive reply fields: unknown keys are dropped, never forwarded (public-contract-compat).
const availability=allowance.extend({
  code:allowanceCode,remaining:allowanceAvailable,
});

/** Read current anonymous capacity without reserving a session or submitting a project. */
export async function freeRuntimeAllowance(options:{origin?:string;signal?:AbortSignal}={}){
  const url=freeOrigin(options.origin)+'allowance';
  const deadline=AbortSignal.timeout(10000);
  const signal=options.signal?AbortSignal.any([options.signal,deadline]):deadline;
  try {
    signal.throwIfAborted();
    const response=await fetch(url,{method:'GET',credentials:'omit',cache:'no-store',redirect:'error',signal});
    if(response.status!==200){
      await response.body?.cancel();
      throw unavailable();
    }
    const value=availability.parse(await readReply(response));
    signal.throwIfAborted();
    if(!(Date.parse(value.resetAt)>Date.now())) throw unavailable();
    // Past the soft daily allowance the server still says 'available' (only its hard cap closes the
    // route) but no free decision is left. A session cap reports 'exhausted' with decisions unused.
    return value.freeRemaining?value:{...value,code:'exhausted' as const};
  }catch{
    options.signal?.throwIfAborted();
    throw unavailable();
  }
}

async function post(url:string,body:unknown,signal:AbortSignal,authorization?:string){
  const data=JSON.stringify(body);
  if(Buffer.byteLength(data)>3145728) throw Error('Free runtime request exceeds 3 MiB');
  try {
    const response=await fetch(url,{method:'POST',redirect:'error',credentials:'omit',
      headers:{'content-type':'application/json',...(authorization?{authorization}:{})},body:data,signal});
    const value=await readReply(response);
    const limit=z.object({code:z.literal('exhausted'),resetAt:z.iso.datetime()}).safeParse(value);
    if(limit.success) throw exhausted(limit.data.resetAt);
    if(!response.ok) throw unavailable();
    return value;
  }catch(error){
    signal.throwIfAborted();
    if(error instanceof Error&&'code' in error&&error.code==='free_exhausted') throw error;
    throw unavailable();
  }
}

async function permit(base:string,run:ReturnType<typeof manifest>,settings:FreeRuntimeOptions,
    signal:AbortSignal,required?:number){
  signal.throwIfAborted();
  // Finish a bounded API admission even on caller cancellation so we can
  // release a permit that the server may already have issued.
  const timeout=AbortSignal.timeout(10000);
  const raw=await post(base+'admit',run,required===undefined?AbortSignal.any([signal,timeout]):timeout);
  const parsed=grant.safeParse(raw);
  if(!parsed.success||parsed.data.execution!==hash(run)) throw unavailable();
  const auth='Runtime '+parsed.data.execution+'.'+parsed.data.token;
  let closing:Promise<void>|undefined;
  async function cancel(){
    const reply=await post(base+'cancel',{},AbortSignal.timeout(5000),auth);
    if(!z.object({code:z.literal('cancelled')}).safeParse(reply).success) throw unavailable();
  }
  const close=()=>closing??=cancel();
  let remaining=parsed.data.remaining,freeRemaining=parsed.data.freeRemaining;
  // Reserve synchronously across browser and API decisions. Concurrent calls
  // must not both spend the final decision before usage replies arrive.
  let callsLeft=required??Math.min(remaining,freeRemaining);
  const notify=(value:z.infer<typeof allowance>)=>{
    remaining=Math.min(remaining,value.remaining);
    freeRemaining=Math.min(freeRemaining,value.freeRemaining);
    callsLeft=Math.min(callsLeft,remaining,freeRemaining);
    settings.onUsage?.({remaining,freeRemaining,resetAt:value.resetAt});
  };
  const attempted=new Set<string>();
  const expires=Date.parse(parsed.data.expiresAt);
  try{
    signal.throwIfAborted();
    if(required!==undefined){
      if(!(expires>Date.now()&&Date.parse(parsed.data.resetAt)>Date.now()))throw unavailable();
      if(required>Math.min(remaining,freeRemaining))throw exhausted(parsed.data.resetAt);
    }
    notify(parsed.data);
    signal.throwIfAborted();
  }catch(error){await close().catch(()=>{});throw error;}
  return {
    close,
    async evaluate(mode:string,instruction:string,observation:unknown,stepSignal?:AbortSignal,apiObservationId?:string){
      const step={mode,instruction:instruction.trim()};
      if(!run.steps.includes(hash([mode,step.instruction]))) throw Error('Unapproved runtime instruction');
      if(closing || (required!==undefined && expires<=Date.now()))throw unavailable();
      const active=stepSignal?AbortSignal.any([signal,stepSignal]):signal;
      active.throwIfAborted();
      if(callsLeft<1)throw exhausted(parsed.data.resetAt);
      if(apiObservationId){
        if(attempted.has(apiObservationId))throw unavailable();
        attempted.add(apiObservationId);
      }
      callsLeft--;
      const response=await post(base+'evaluate',{run,step,observation},active,auth);
      const decoded=result.safeParse(response);
      if(!decoded.success||closing) throw unavailable();
      notify(decoded.data);
      return decoded.data.decision;
    }
  };
}

export async function admitFreeRuntime(project:Project,settings:FreeRuntimeOptions,signal:AbortSignal){
  const base=freeOrigin(settings.origin);
  const run=manifest(project);
  if(!run.steps.length) return;
  const session=await permit(base,run,settings,signal);
  return {
    close:session.close,
    ...apiProvider(session),
    async decide(instruction:string,evidence:unknown,stepSignal?:AbortSignal){
      const {mode,...observation}=fields(evidence,'evidence');
      if(typeof mode!=='string'||mode===apiMode||Object.hasOwn(observation,'response'))throw unavailable();
      return session.evaluate(mode,instruction,observation,stepSignal);
    },
  };
}

const apiEvidence=z.strictObject({
  schemaVersion:z.literal(2),observationId:z.string().uuid(),mode:z.literal('assert'),redacted:z.boolean(),
  response:z.strictObject({status:z.int().min(100).max(599),body:z.string().refine(v=>Buffer.byteLength(v)<=32768)}),
});

/** Only the trusted bridge invokes this provider, after evaluateApiRuntime has
 * masked the response. The generated engine never receives the runtime token. */
export async function admitFreeApiRuntime(steps:readonly {instruction:string}[],calls:number,
    settings:FreeRuntimeOptions,signal:AbortSignal):Promise<{close():Promise<void>;provider:ApiRuntimeProvider}>{
  if(!Number.isSafeInteger(calls)||calls<1||calls>30||!Array.isArray(steps)||!steps.length||steps.length>calls)
    throw Error('Free API runtime requires 1 to 30 calls covering all assertions. Choose another runtime provider for larger runs.');
  const approved=new Set(Array.from(steps,entry=>apiInstructionHash(entry?.instruction)));
  const run={nonce:randomUUID(),steps:[...approved]};
  const session=await permit(freeOrigin(settings.origin),run,settings,signal,calls);
  return {close:session.close,provider:apiProvider(session)};
}

function apiProvider(session:Awaited<ReturnType<typeof permit>>):ApiRuntimeProvider{
  return {
    async decideApi(instruction,evidence,stepSignal){
      stepSignal.throwIfAborted();
      const parsed=apiEvidence.safeParse(JSON.parse(aiJson(evidence,new Set(),65536)));
      if(!parsed.success)throw unavailable();
      const observation=parsed.data;
      const answer=await session.evaluate(apiMode,instruction,observation,stepSignal,observation.observationId);
      if(answer.kind!=='assertion'||answer.observationId!==observation.observationId)throw unavailable();
      return answer;
    },
  };
}
