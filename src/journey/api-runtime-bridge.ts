import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {once} from 'node:events';
import {z} from 'zod';
import {evaluateApiRuntime,type ApiRuntimeOptions,type ApiRuntimeProvider,type ApiRuntimeReceipt} from './api-runtime.js';
import {parseStrictJson} from './strict-json.js';

const stepId=/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/;
const scenario=/^[^\x00-\x1f\x7f]{1,128}$/;
const requestSchema=z.object({
  stepId:z.string().regex(stepId),scenario:z.string().regex(scenario),
  vu:z.number().int().safe().positive(),iteration:z.number().int().safe().nonnegative(),
  status:z.number().int().min(100).max(599),
  body:z.string().refine(value=>Buffer.byteLength(value)<=32768),
}).strict();
type Identity=Omit<z.infer<typeof requestSchema>,'status'|'body'>;
type Scope=(identity:Readonly<Identity>,signal:AbortSignal,
  execute:(provider:ApiRuntimeProvider)=>Promise<ApiRuntimeReceipt>)=>Promise<ApiRuntimeReceipt>;
const scheduleSchema=z.strictObject({users:z.int().positive(),iterations:z.int().positive()});
export interface ApiBridgeOptions extends Omit<ApiRuntimeOptions,'userBudget'|'budget'> {
  /** v2 requires a fresh attempt header. Each listener speaks just one version. */
  protocol?:1|2;
  /** One generated scenario, with every assertion scheduled once per VU iteration. */
  schedule?:{users:number;iterations:number};
  steps:readonly {scenario:string;stepId:string;instruction:string}[];
  maxCalls:number;
  maxCallsPerUser:number;
  parallelism:number;
  onReceipt?:(receipt:Identity&ApiRuntimeReceipt)=>void;
}
function bounded(x:number,max:number){return Number.isSafeInteger(x)&&x>=1&&x<=max;}
const key=(...parts:(string|number)[])=>JSON.stringify(parts);

/** One ephemeral loopback listener per trusted native process. The host owns the
 * reviewed instructions and the provider. A plugin only supplies observations. */
export async function startApiRuntimeBridge(options:ApiBridgeOptions){
  return startScopedApiRuntimeBridge(options);
}

/** Internal supervisor scope. The native process never receives the provider or the scope. */
type ScopedOptions=Omit<ApiBridgeOptions,'provider'>&{provider?:ApiRuntimeProvider};
export async function startScopedApiRuntimeBridge(options:ScopedOptions,scope?:Scope){
  const {parallelism,maxCalls,maxCallsPerUser,signal,protocol=1}=options;
  signal.throwIfAborted();
  if(protocol!==1&&protocol!==2)throw Error('Invalid runtime bridge protocol');
  const path=protocol===2?'/v2/evaluate':'/evaluate';
  if(options.allowRuntime!==true||(!scope&&typeof options.provider?.decideApi!=='function')||
    !bounded(parallelism,256)||!bounded(maxCalls,100000)||!bounded(maxCallsPerUser,maxCalls)||
    !bounded(options.timeoutMs??20000,20000)||!options.steps.length)throw Error('Invalid runtime grant or budget');
  const parsed=scheduleSchema.optional().safeParse(options.schedule);
  if(!parsed.success)throw Error('Invalid runtime schedule');
  const schedule=parsed.data;
  if(schedule&&(schedule.iterations*options.steps.length!==maxCallsPerUser||
    schedule.users*maxCallsPerUser!==maxCalls||
    options.steps.some(step=>step.scenario!==options.steps[0].scenario)))
    throw Error('Runtime schedule does not match the grant');
  if(scope!==undefined&&typeof scope!=='function')throw Error('Invalid runtime scope');
  const instructions=new Map<string,string>();
  for(const step of options.steps){
    const id=key(step.scenario,step.stepId);
    if(!scenario.test(step.scenario)||!stepId.test(step.stepId)||!step.instruction.trim()||
       step.instruction.length>2000||instructions.has(id))throw Error('Invalid runtime step grant');
    instructions.set(id,step.instruction);
  }
  const token=randomBytes(32).toString('base64url'),expected=Buffer.from('Bearer '+token);
  const stop=new AbortController(),budget={remaining:maxCalls};
  const users=new Map<string,{remaining:number}>(),seen=new Set<string>();
  const attempts=new Set<string>();
  const pending=new Set<Promise<void>>();
  const policy={provider:options.provider,allowRuntime:true,budget,timeoutMs:options.timeoutMs,
    secrets:[token,...(options.secrets??[])]};
  async function handle(req:IncomingMessage,res:ServerResponse){
    const attemptsSent=req.headersDistinct['x-miniperf-attempt'];
    const attempt=attemptsSent?.[0];
    const reply=(status:number,outcome?:'pass'|'fail')=>{
      if(!res.destroyed&&!res.writableEnded)res.writeHead(status,{
        'Content-Type':'application/json','Cache-Control':'no-store',
        ...(status===200&&outcome&&attempt?{'X-MiniPerf-Attempt':attempt}:{}),
      })
        .end(JSON.stringify(outcome?{outcome}:{}));
    };
    const auth=Buffer.from(req.headers.authorization??'');
    if(auth.length!==expected.length||!timingSafeEqual(auth,expected)||req.headers.origin!==undefined)return reply(403);
    if(req.method!=='POST'||req.url!==path||req.headers['content-type']?.split(';')[0]!=='application/json')return reply(400);
    if(protocol===2){
      if(attemptsSent?.length!==1||!attempt||!/^[a-f0-9]{32}$/.test(attempt))return reply(400);
    }else if(attemptsSent!==undefined)return reply(400);
    if(stop.signal.aborted||pending.size>=parallelism)return reply(503);
    const buffers:Buffer[]=[];
    let size=0;
    for await(const chunk of req){
      if((size+=chunk.length)>131072)return reply(413);
      buffers.push(chunk);
    }
    if(req.trailersDistinct['x-miniperf-attempt'])return reply(400);
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(buffers));
    const input=requestSchema.safeParse(protocol===2?parseStrictJson(raw):JSON.parse(raw));
    if(!input.success)return reply(400);
    const {status,body,...identity}=input.data;
    const instruction=instructions.get(key(identity.scenario,identity.stepId));
    if(!instruction||(schedule&&(identity.vu>schedule.users||identity.iteration>=schedule.iterations)))return reply(403);
    const user=key(identity.scenario,identity.vu);
    const observation=key(user,identity.iteration,identity.stepId);
    if(seen.has(observation)||(attempt&&attempts.has(attempt)))return reply(409);
    if(seen.size>=maxCalls||budget.remaining<1)return reply(429);
    const userBudget=users.get(user)??{remaining:maxCallsPerUser};
    if(userBudget.remaining<1)return reply(429);
    // A scope may await authorization before evaluateApiRuntime debits the budget.
    // Hold its one user slot up front. The seen set bounds all pending slots.
    users.set(user,scope?{remaining:userBudget.remaining-1}:userBudget);
    // Reserve both identities before yielding. A failed provider call may
    // already have incurred cost, so neither identity can be used again.
    seen.add(observation);
    if(attempt)attempts.add(attempt);
    const disconnect=new AbortController();
    res.once('close',()=>disconnect.abort());
    const lifetime=AbortSignal.any([signal,stop.signal,disconnect.signal]);
    const evaluate=(provider:ApiRuntimeProvider,active:AbortSignal)=>evaluateApiRuntime(instruction,{status,body},{
      ...policy,provider,userBudget:scope?{remaining:1}:userBudget,
      secrets:attempt?[...policy.secrets,attempt]:policy.secrets,
      signal:active});
    const receipt=scope
      ?await scopedDecision(scope,identity,lifetime,policy.timeoutMs??20000,evaluate)
      :await evaluate(policy.provider!,lifetime);
    options.onReceipt?.({...identity,...receipt});
    if(receipt.outcome==='operational_failure')return reply(receipt.reasonCode==='RUNTIME_AI_TIMEOUT'?504:502);
    reply(200,receipt.outcome==='passed'?'pass':'fail');
  }
  const server=createServer({requestTimeout:5000,headersTimeout:3000,maxHeaderSize:4096},(req,res)=>{
    const work=handle(req,res).catch(()=>{
      if(!res.headersSent&&!res.destroyed)res.writeHead(400).end();
    }).finally(()=>pending.delete(work));
    pending.add(work);
  });
  server.maxConnections=parallelism+8;
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=(server.address() as {port:number}).port;
  let closing:Promise<void>|undefined;
  const abort=()=>{void close();};
  function close(){
    return closing??=(async()=>{
      signal.removeEventListener('abort',abort);
      stop.abort();
      const closed=new Promise<void>(resolve=>server.close(()=>resolve()));
      server.closeAllConnections();
      await closed;
      await Promise.allSettled([...pending]);
      users.clear();seen.clear();attempts.clear();
    })();
  }
  if(signal.aborted){await close();signal.throwIfAborted();}
  signal.addEventListener('abort',abort,{once:true});
  return {environment:{MINIPERF_RUNTIME_PORT:String(port),MINIPERF_RUNTIME_TOKEN:token,
    ...(protocol===2?{MINIPERF_RUNTIME_PROTOCOL:'2' as const}:{})},close};
}

// Bound authorization and settlement as well as inference. Never promote a
// scope failure to a passing verdict, even if inference already completed.
async function scopedDecision(scope:Scope,identity:Identity,lifetime:AbortSignal,timeoutMs:number,
  evaluate:(provider:ApiRuntimeProvider,signal:AbortSignal)=>Promise<ApiRuntimeReceipt>):Promise<ApiRuntimeReceipt>{
  const deadline=AbortSignal.timeout(timeoutMs);
  const local=new AbortController();
  const signal=AbortSignal.any([lifetime,deadline,local.signal]);
  let stop!:()=>void;
  const interrupted=new Promise<void>(resolve=>{stop=resolve;});
  signal.addEventListener('abort',stop,{once:true});
  const started=performance.now();
  let called=false,observationId:string|undefined,receipt:ApiRuntimeReceipt|undefined;
  const execute=async(provider:ApiRuntimeProvider)=>{
    if(called||signal.aborted)throw Error('Runtime scope closed');
    called=true;
    receipt=Object.freeze(await evaluate({
      decideApi(instruction,evidence,active){
        observationId=evidence.observationId;
        return provider.decideApi(instruction,evidence,active);
      }
    },signal));
    return receipt;
  };
  try{
    signal.throwIfAborted();
    const result=await Promise.race([scope(Object.freeze(identity),signal,execute),interrupted]);
    if(!signal.aborted&&receipt&&result===receipt)return receipt;
  }catch{
    // Scope exceptions may include private broker details.
  }finally{
    signal.removeEventListener('abort',stop);
    local.abort();
  }
  return {observationId:observationId??receipt?.observationId??randomUUID(),decisions:observationId?1:0,
    outcome:'operational_failure',aiMs:observationId?Math.round(performance.now()-started):0,
    reasonCode:lifetime.aborted?'RUNTIME_AI_CANCELLED':deadline.aborted?'RUNTIME_AI_TIMEOUT':'RUNTIME_AI_PROVIDER_UNAVAILABLE'};
}
