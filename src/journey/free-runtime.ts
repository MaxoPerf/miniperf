import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {parseStrictJson} from './strict-json.js';
import {decision} from './runtime.js';
import {fields,list,type Project} from './project.js';

export interface FreeRuntimeOptions {
  origin?:string;
  onUsage?:(usage:{remaining:number;freeRemaining:number;resetAt:string})=>void;
}

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const allowance=z.object({remaining:z.number().int().min(0).max(30),freeRemaining:z.number().int().nonnegative(),resetAt:z.iso.datetime()});
const grant=allowance.extend({code:z.literal('admitted'),execution:z.string().regex(/^[a-f0-9]{64}$/),token:z.string().regex(/^[\w-]{43}$/),expiresAt:z.iso.datetime()});
const result=allowance.extend({code:z.literal('ok'),decision});
const unavailable=()=>Error('Free runtime unavailable. Check the API origin or select another runtime provider.');
const exhausted=(reset:string)=>Object.assign(Error('Free runtime allowance exhausted. Reset '+reset+'. Choose another runtime provider or retry after reset.'),{code:'free_exhausted'});

export function freeOrigin(origin='https://app.maxoperf.com'){
  const url=URL.parse(origin);
  if(!url||url.username||url.password||url.href!==url.origin+'/'||
      !(url.protocol==='https:'||url.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(url.hostname)))
    throw Error('Free runtime requires an HTTPS origin or loopback HTTP');
  return url.origin+'/v1/miniperf/runtime/';
}

function manifest(project:Project){
  const steps=new Set<string>();
  function visit(rows:unknown[]){
    for(const entry of rows){
      const row=fields(entry,'step');
      if(row.ai!==undefined){
        const ai=fields(row.ai,'runtime action');
        if(ai.tools!==undefined&&list(ai.tools,'tools').length)
          throw Error('Free runtime does not accept tool calls. Select a tool-capable runtime provider.');
        const instruction=[...list(ai.directives??[],'directives'),ai.instruction].join('\n').trim();
        if(!instruction||instruction.length>2000||!['act','assert','type','read'].includes(String(ai.action)))
          throw Error('Invalid runtime instruction');
        steps.add(hash([ai.action,instruction]));
      }
      if(row.if!==undefined){visit(list(row.then,'then'));visit(list(row.else??[],'else'));}
      else if(row.transaction!==undefined||row.repeat!==undefined||row['for-each']!==undefined)
        visit(list(row.steps??row.do,'steps'));
    }
  }
  for(const plan of project.plans) visit(plan.steps);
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

const availability=allowance.extend({
  code:z.enum(['available','exhausted']),remaining:z.literal(30),
}).strict();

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
    // A session cap can block admission even with unused decisions.
    if(!(Date.parse(value.resetAt)>Date.now()) || (value.code==='available'&&!value.freeRemaining))
      throw unavailable();
    return value;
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

export async function admitFreeRuntime(project:Project,settings:FreeRuntimeOptions,signal:AbortSignal){
  const base=freeOrigin(settings.origin);
  const run=manifest(project);
  if(!run.steps.length) return;
  const raw=await post(base+'admit',run,AbortSignal.any([signal,AbortSignal.timeout(10000)]));
  const parsed=grant.safeParse(raw);
  if(!parsed.success||parsed.data.execution!==hash(run)) throw unavailable();
  const auth='Runtime '+parsed.data.execution+'.'+parsed.data.token;
  const close=async()=>{
    const reply=await post(base+'cancel',{},AbortSignal.timeout(5000),auth);
    if(!z.object({code:z.literal('cancelled')}).safeParse(reply).success) throw unavailable();
  };
  let remaining=parsed.data.remaining,freeRemaining=parsed.data.freeRemaining;
  const notify=(value:z.infer<typeof allowance>)=>{
    remaining=Math.min(remaining,value.remaining);
    freeRemaining=Math.min(freeRemaining,value.freeRemaining);
    settings.onUsage?.({remaining,freeRemaining,resetAt:value.resetAt});
  };
  try{notify(parsed.data);}catch(error){await close().catch(()=>{});throw error;}
  return {
    close,
    async decide(instruction:string,evidence:unknown,stepSignal?:AbortSignal){
      const {mode,...observation}=fields(evidence,'evidence');
      const step={mode,instruction:instruction.trim()};
      if(!run.steps.includes(hash([mode,step.instruction]))) throw Error('Unapproved runtime instruction');
      const response=await post(base+'evaluate',{run,step,observation},stepSignal??signal,auth);
      const decoded=result.safeParse(response);
      if(!decoded.success) throw unavailable();
      notify(decoded.data);
      return decoded.data.decision;
    }
  };
}
