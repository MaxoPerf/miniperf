import {confirmRuntimeRequest,type RequestGrant} from './api-request-intent.js';
import {isDeepStrictEqual} from 'node:util';
import type {Predicate} from './predicate.js';
import {providerQueue} from './api-provider-queue.js';
import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {once} from 'node:events';
import {z} from 'zod';
import {compiledApiAssertion,evaluateApiRuntime,type ApiRuntimeOptions,type ApiRuntimeProvider,type ApiRuntimeReceipt} from './api-runtime.js';
import {parseStrictJson} from './strict-json.js';
import {stepTools} from './runtime-step.js';
import {runtimeTools} from './runtime-tools.js';
import {requestEchoes} from './api-request-echoes.js';
import {budgetCounter} from './decision-budget.js';
import {isSampled,runtimeGate,type RuntimeAiPolicy} from './runtime-sampling.js';

const stepId=/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/;
const scenario=/^[^\x00-\x1f\x7f]{1,128}$/;
export const requestSchema=z.object({
  stepId:z.string().regex(stepId),scenario:z.string().regex(scenario),
  vu:z.number().int().safe().positive(),iteration:z.number().int().safe().nonnegative(),
  status:z.number().int().min(100).max(599),
  body:z.string().refine(value=>Buffer.byteLength(value)<=32768),
}).strict();
export const authorizationSchema=requestSchema.omit({body:true}).extend({
  method:z.string().max(6),url:z.string().max(2000),followRedirects:z.literal(false),
});
export function nativeRedaction(req:IncomingMessage):boolean {
  const values=req.headersDistinct['x-miniperf-redacted'];
  if(req.trailersDistinct['x-miniperf-redacted']||values&&(values.length!==1||values[0]!=='1'))
    throw Error('Invalid native redaction marker');
  return values!==undefined;
}
type Identity=Omit<z.infer<typeof requestSchema>,'status'|'body'>;
type Scope=((identity:Readonly<Identity>,signal:AbortSignal,
  execute:(provider:ApiRuntimeProvider)=>Promise<ApiRuntimeReceipt>)=>Promise<ApiRuntimeReceipt>) & {httpRequestV1?:true};
const scheduleSchema=z.strictObject({users:z.int().positive(),iterations:z.int().positive()});
export interface ApiBridgeOptions extends Omit<ApiRuntimeOptions,'userBudget'|'budget'> {
  /** v2 requires a fresh attempt header. Each listener speaks just one version. */
  protocol?:1|2;
  /** One generated scenario, with every assertion scheduled once per VU iteration. */
  schedule?:{users:number;iterations:number};
  steps:readonly {scenario:string;stepId:string;instruction:string;
    action?:'act'|'type'|'read';allow?:{origins:string[];methods:string[];calls:number};tools?:unknown[];
    /** What a type step sends. Masked in this user's later responses. */
    input?:string;headers?:Record<string,string>;body?:string}[];
  /** Required when a step lists tools. The host owns the trusted registry. */
  toolAccess?:(identity:{vu:number},names:string[],secrets:string[])=>import('./provider.js').JourneyToolAccess;
  maxCalls:number;
  maxCallsPerUser:number;
  parallelism:number;
  /** Provider calls in flight. Further decisions wait, within their own deadline. */
  concurrency?:number;
  /** Decisions allowed to wait for a slot. Defaults to parallelism. */
  queueLimit?:number;
  /** Share of assertion decisions to evaluate, in (0,1]. Chosen deterministically from the
   * user, iteration and step so a replay samples the same checks. Only a client that sends
   * `X-MiniPerf-Skippable: 1` can be skipped. It then receives {outcome:'skipped'}, which is
   * never a pass. Every other client is evaluated in full. Act, type and tool steps are never skipped. */
  sampleRate?:number;
  /** Reuse a settled passed or failed assertion for identical evidence of the same step, so a
   * repeat costs no model call or budget. Receipts carry `deduplicated`. Never applies to act, type
   * or tool steps, nor to an operational failure or an uncertain decision. */
  dedupe?:boolean;
  /** `runtimeAi.sampling`. Replaces the hash of `sampleRate` for choosing which skippable decisions run. */
  sampling?:RuntimeAiPolicy['sampling'];
  /** `runtimeAi.compile_majority`: only agreed sampled verdicts are reused. A non-sampled assertion waits for
   * the first agreed verdict, within its deadline, and is evaluated itself on a disagreement or timeout. */
  compileMajority?:boolean;
  /** `runtimeAi.budget.max_cost_usd`, charged from `costOf`. Unset, and said once, when no cost is reported. */
  maxCostUsd?:number;
  costOf?:(receipt:ApiRuntimeReceipt)=>number|undefined;
  onWarning?:(message:string)=>void;
  onReceipt?:(receipt:BridgeReceipt)=>void;
}
export type BridgeReceipt=Identity&(ApiRuntimeReceipt|{observationId:string;outcome:'skipped';reasonCode:'RUNTIME_AI_SAMPLED_OUT';decisions:0;aiMs:0})&{deduplicated?:true;
  /** End to end inside the bridge: request received to answer ready, so queue wait and inference are parts of it. */
  totalMs?:number};
function hasApiProvider(provider?:Partial<ApiRuntimeProvider>):provider is ApiRuntimeProvider {
  return typeof provider?.decideApi==='function';
}
function bounded(x:number,max:number){return Number.isSafeInteger(x)&&x>=1&&x<=max;}
const key=(...parts:(string|number|boolean)[])=>JSON.stringify(parts);

/** One ephemeral loopback listener per trusted native process. The host owns the
 * reviewed instructions and the provider. A plugin only supplies observations. */
export async function startApiRuntimeBridge(options:ApiBridgeOptions){
  return startScopedApiRuntimeBridge(options);
}

/** Internal supervisor scope. The native process never receives the provider or the scope. */
type ScopedOptions=Omit<ApiBridgeOptions,'provider'>&{provider?:Partial<ApiRuntimeProvider>};
export async function startScopedApiRuntimeBridge(options:ScopedOptions,scope?:Scope,compiled:ReadonlyMap<string,Predicate>=new Map(),
    requests:ReadonlyMap<string,RequestGrant>=new Map()){
  const {parallelism,maxCalls,maxCallsPerUser,signal,protocol=1}=options;
  signal.throwIfAborted();
  if(protocol!==1&&protocol!==2)throw Error('Invalid runtime bridge protocol');
  const path=protocol===2?'/v2/evaluate':'/evaluate';
  const live=options.steps.length-compiled.size;
  const validCalls=(value:number,max:number)=>bounded(value,max)||live===0&&value===0;
  if((live>0&&(options.allowRuntime!==true||(!scope&&live>requests.size&&!hasApiProvider(options.provider))))||
    !bounded(parallelism,256)||!validCalls(maxCalls,100000)||!validCalls(maxCallsPerUser,maxCalls)||
    !bounded(options.timeoutMs??20000,20000)||!options.steps.length||
    (options.concurrency!==undefined&&!bounded(options.concurrency,parallelism))||
    (options.queueLimit!==undefined&&(options.concurrency===undefined||
      !Number.isSafeInteger(options.queueLimit)||options.queueLimit<0||options.queueLimit>maxCalls))||
    (options.sampleRate!==undefined&&!(typeof options.sampleRate==='number'&&options.sampleRate>0&&options.sampleRate<=1))||
    (options.dedupe!==undefined&&typeof options.dedupe!=='boolean')||
    (options.maxCostUsd!==undefined&&!(Number.isFinite(options.maxCostUsd)&&options.maxCostUsd>=0)))throw Error('Invalid runtime grant or budget');
  const parsed=scheduleSchema.optional().safeParse(options.schedule);
  if(!parsed.success)throw Error('Invalid runtime schedule');
  const schedule=parsed.data;
  if(requests.size&&(protocol!==2||!schedule||(scope?scope.httpRequestV1!==true:typeof options.provider?.decideRequest!=='function')))
    throw Error('Invalid runtime request grant');
  if(compiled.size&&(!schedule||protocol!==2||schedule.users*schedule.iterations*options.steps.length>100000||
    [...compiled.keys()].some(id=>!options.steps.some(step=>step.stepId===id&&!step.action&&!step.tools))))
    throw Error('Invalid deterministic assertion schedule');
  if(schedule&&(schedule.iterations*live!==maxCallsPerUser||
    schedule.users*maxCallsPerUser!==maxCalls||
    options.steps.some(step=>step.scenario!==options.steps[0].scenario)))
    throw Error('Runtime schedule does not match the grant');
  if(scope!==undefined&&typeof scope!=='function')throw Error('Invalid runtime scope');
  const instructions=new Map<string,ApiBridgeOptions['steps'][number]>();
  for(const step of options.steps){
    const id=key(step.scenario,step.stepId);
    if(!scenario.test(step.scenario)||!stepId.test(step.stepId)||!step.instruction.trim()||
       step.instruction.length>2000||instructions.has(id)||
       (step.action==='act'||step.action==='type')!==(step.allow!==undefined)||
       (step.tools!==undefined&&!options.toolAccess))throw Error('Invalid runtime step grant');
    instructions.set(id,step);
  }
  for(const [id,grant] of requests){
    const step=instructions.get(key(options.steps[0].scenario,id));
    if(!step||compiled.has(id)||step.instruction!==grant.instruction||step.action||step.tools)
      throw Error('Invalid runtime request grant');
  }
  const token=randomBytes(32).toString('base64url'),expected=Buffer.from('Bearer '+token);
  const stop=new AbortController(),released=new AbortController(),budget={remaining:maxCalls};
  const users=new Map<string,{remaining:number}>(),seen=new Set<string>();
  const attempts=new Set<string>();
  // Follow-up requests each user has spent on each act or type step.
  const spent=new Map<string,number>();
  // Typed values each user has been asked to send. A response may echo them.
  const typed=new Map<string,Set<string>>();
  const pending=new Set<Promise<void>>();
  // Settled assertion verdicts by step and evidence digest, for `dedupe` and `compileMajority`.
  const gate=runtimeGate({sampling:options.sampling,compile_majority:options.compileMajority},options.onWarning);
  const counter=budgetCounter(budget,options.maxCostUsd,options.onWarning);
  const costStop=()=>counter.exhausted.reason==='max_cost_usd';
  const {sampleRate,dedupe,compileMajority}=options;
  const sampledOut=(user:string,iteration:number,step:string,vu:number)=>{
    if(options.sampling)return !isSampled(options.sampling,vu,iteration);
    if(sampleRate===undefined||sampleRate>=1)return false;
    const digest=createHash('sha256').update(key(user,iteration,step)).digest();
    return digest.readUInt32BE(0)/0x100000000>=sampleRate;
  };
  const policy={provider:options.provider,allowRuntime:true,budget,timeoutMs:options.timeoutMs,
    secrets:[token,...(options.secrets??[])]};
  const {concurrency,queueLimit=parallelism}=options;
  const queue=concurrency===undefined?undefined:providerQueue(concurrency,queueLimit);
  async function handle(req:IncomingMessage,res:ServerResponse){
    const received=performance.now();
    const total=()=>Math.round(performance.now()-received);
    const attemptsSent=req.headersDistinct['x-miniperf-attempt'];
    const attempt=attemptsSent?.[0];
    const reply=(status:number,answer?:Record<string,string>)=>{
      if(!res.destroyed&&!res.writableEnded)res.writeHead(status,{
        'Content-Type':'application/json','Cache-Control':'no-store',
        ...(status===200&&answer&&attempt?{'X-MiniPerf-Attempt':attempt}:{}),
      })
        .end(JSON.stringify(answer??{}));
    };
    const auth=Buffer.from(req.headers.authorization??'');
    if(auth.length!==expected.length||!timingSafeEqual(auth,expected)||req.headers.origin!==undefined)return reply(403);
    const authorize=protocol===2&&requests.size>0&&req.url==='/v2/authorize';
    if(req.method!=='POST'||(!authorize&&req.url!==path)||req.headers['content-type']?.split(';')[0]!=='application/json')return reply(400);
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
    if(authorize&&['authorization','content-type'].some(name=>req.headersDistinct[name]?.length!==1||req.trailersDistinct[name]))
      return reply(400);
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(buffers));
    const input=(authorize?authorizationSchema:requestSchema).safeParse(protocol===2?parseStrictJson(raw):JSON.parse(raw));
    if(!input.success)return reply(400);
    const {stepId,scenario,vu,iteration,...payload}=input.data;
    const identity={stepId,scenario,vu,iteration};
    const request=requests.get(stepId);
    const redacted=nativeRedaction(req);
    if(authorize!==!!request||request&&(!isDeepStrictEqual(request.request,payload)||redacted||
      req.headersDistinct['x-miniperf-skippable']||req.trailersDistinct['x-miniperf-skippable']))return reply(403);
    const {status}=payload;
    const body='body' in payload?payload.body:'';
    const grant=instructions.get(key(identity.scenario,identity.stepId));
    if(!grant||(schedule&&(identity.vu>schedule.users||identity.iteration>=schedule.iterations)))return reply(403);
    const user=key(identity.scenario,identity.vu);
    const observation=key(user,identity.iteration,identity.stepId,request?.path??'');
    if(seen.has(observation)||(attempt&&attempts.has(attempt)))return reply(409);
    const predicate=compiled.get(identity.stepId);
    if(predicate){
      seen.add(observation);
      if(attempt)attempts.add(attempt);
      const secrets=[...policy.secrets,...(typed.get(user)??[]),...(attempt?[attempt]:[])];
      const receipt=compiledApiAssertion(predicate,grant.instruction,{status,body,redacted},secrets);
      options.onReceipt?.({...identity,...receipt,totalMs:total()});
      return receipt.outcome==='operational_failure'?reply(502):reply(200,{outcome:receipt.outcome==='passed'?'pass':'fail'});
    }
    const plain=!request&&!grant.action&&!grant.tools;
    let skip=plain&&req.headers['x-miniperf-skippable']==='1'&&sampledOut(user,identity.iteration,identity.stepId,identity.vu);
    const digest=(dedupe||compileMajority)&&plain?key(identity.scenario,identity.stepId,status,redacted,
      createHash('sha256').update(body).digest('hex')):undefined;
    let known=digest===undefined?undefined:gate.known(digest);
    if(skip&&compileMajority&&digest!==undefined&&!known){
      // Q1: block on the clock for the first agreed sample. Never skip without one.
      const verdict=await gate.wait(digest,options.timeoutMs??20000,AbortSignal.any([signal,stop.signal]));
      known=verdict;
      if(!verdict)skip=false;
    }
    if(skip&&compileMajority&&known)skip=false;
    if(skip||known){
      seen.add(observation);
      if(attempt)attempts.add(attempt);
      if(skip){
        options.onReceipt?.({...identity,observationId:randomUUID(),decisions:0,aiMs:0,
          outcome:'skipped',reasonCode:'RUNTIME_AI_SAMPLED_OUT',totalMs:total()});
        return reply(200,{outcome:'skipped'});
      }
      options.onReceipt?.({...identity,observationId:randomUUID(),decisions:0,aiMs:0,
        outcome:known!.outcome,reasonCode:known!.reasonCode,deduplicated:true,totalMs:total()});
      return reply(200,{outcome:known!.outcome==='passed'?'pass':'fail'});
    }
    if((!compiled.size&&seen.size>=maxCalls)||budget.remaining<1||costStop())return reply(429);
    const userBudget=users.get(user)??{remaining:maxCallsPerUser};
    if(userBudget.remaining<1)return reply(429);
    // A scope may await authorization before evaluateApiRuntime debits the budget.
    // Hold its one user slot up front. The seen set bounds all pending slots.
    users.set(user,scope?{remaining:userBudget.remaining-1}:userBudget);
    // Reserve both identities before yielding. A failed provider call may
    // already have incurred cost, so neither identity can be used again.
    seen.add(observation);
    if(attempt)attempts.add(attempt);
    const calls=key(user,identity.stepId);
    if(grant.allow&&(spent.get(calls)??0)>=grant.allow.calls){
      options.onReceipt?.({...identity,observationId:randomUUID(),decisions:0,aiMs:0,
        outcome:'operational_failure',reasonCode:'RUNTIME_AI_CALL_BUDGET_EXCEEDED',totalMs:total()});
      return reply(429);
    }
    const disconnect=new AbortController();
    res.once('close',()=>disconnect.abort());
    const lifetime=AbortSignal.any([signal,stop.signal,released.signal,disconnect.signal]);
    let timeoutMs=policy.timeoutMs??20000,queueMs:number|undefined;
    if(queue){
      const queued=performance.now();
      const refusal=await queue.acquire(lifetime,timeoutMs);
      queueMs=Math.round(performance.now()-queued);
      // The wait spends the same deadline the engine plugin is waiting on.
      timeoutMs-=queueMs;
      if(refusal||timeoutMs<1){
        if(!refusal)queue.release();
        const reasonCode=refusal??'RUNTIME_AI_QUEUE_TIMEOUT';
        options.onReceipt?.({...identity,observationId:randomUUID(),decisions:0,aiMs:0,queueMs,
          outcome:'operational_failure',reasonCode,totalMs:total()});
        if(released.signal.aborted)return reply(200,{outcome:'stop'});
        return reply(reasonCode==='RUNTIME_AI_OVERLOADED'?503:reasonCode==='RUNTIME_AI_QUEUE_TIMEOUT'?504:502);
      }
    }
    const secrets=[...new Set([...policy.secrets,...(typed.get(user)??[]),...(attempt?[attempt]:[])])];
    let tools:ReturnType<typeof stepTools>|undefined;
    const evaluate=async(provider:ApiRuntimeProvider,active:AbortSignal)=>{
      // Required lookups run before the decision, inside the same deadline.
      tools=grant.tools?stepTools(grant.tools,
        options.toolAccess!(identity,runtimeTools(grant.tools).names,secrets)):undefined;
      return evaluateApiRuntime(grant.instruction,{status,body,redacted},{
        ...policy,timeoutMs,userBudget:scope?{remaining:1}:userBudget,secrets,signal:active,
        mode:grant.action??'assert',
        ...(grant.allow&&{allow:{origins:grant.allow.origins,methods:grant.allow.methods}}),
        provider:tools?{async decideApi(instruction,evidence,signal){
          const lookups=await tools!.lookups(signal);
          return provider.decideApi(instruction,lookups?{...evidence,lookups}:evidence,signal,tools!.model);
        }}:provider});
    };
    let receipt:ApiRuntimeReceipt;
    try{
      if(request)receipt=scope
        ?await scopedDecision(scope,identity,lifetime,timeoutMs,(provider,active)=>confirmRuntimeRequest(request,provider,active,timeoutMs,budget,userBudget,secrets))
        :await confirmRuntimeRequest(request,policy.provider!,lifetime,timeoutMs,budget,userBudget,secrets);
      else if(scope)receipt=await scopedDecision(scope,identity,lifetime,timeoutMs,evaluate);
      else if(hasApiProvider(policy.provider))receipt=await evaluate(policy.provider,lifetime);
      else throw Error('Missing API runtime provider');
    }finally{
      queue?.release();
    }
    let {choice,...done}=tools?tools.settle(receipt):receipt;
    let answer:Record<string,string>={outcome:done.outcome==='passed'?'pass':'fail'};
    if(choice&&'url' in choice){
      // Reserve before the engine can send. Never refunded.
      spent.set(calls,(spent.get(calls)??0)+1);
      if(grant.input)typed.set(user,requestEchoes([grant],126,[...(typed.get(user)??[]),grant.input]));
      answer={outcome:'request',...choice};
    }else if(choice){
      const value=String(choice.value);
      if(!value||Buffer.byteLength(value)>4096)
        done={...done,outcome:'operational_failure',reasonCode:'RUNTIME_AI_VALUE_UNAVAILABLE'};
      answer={outcome:'value',value};
    }
    if(done.decisions>0){
      counter.addCost(options.costOf?.(receipt));
      if(costStop())released.abort();
    }
    if(digest!==undefined&&!choice&&(done.outcome==='passed'||done.outcome==='assertion_failed'))
      gate.settle(digest,{outcome:done.outcome,reasonCode:done.reasonCode},plain&&
        (!options.sampling||isSampled(options.sampling,identity.vu,identity.iteration)));
    options.onReceipt?.({...identity,...done,...(queueMs!==undefined&&{queueMs}),totalMs:total()});
    if(released.signal.aborted&&done.outcome==='operational_failure')return reply(200,{outcome:'stop'});
    if(done.outcome==='operational_failure')return reply(done.reasonCode==='RUNTIME_AI_TIMEOUT'?504:502);
    if(request){
      if(done.outcome!=='passed'||lifetime.aborted)return reply(502);
      return reply(200,{outcome:'authorized'});
    }
    reply(200,answer);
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
      users.clear();gate.clear();seen.clear();attempts.clear();typed.clear();
    })();
  }
  if(signal.aborted){await close();signal.throwIfAborted();}
  signal.addEventListener('abort',abort,{once:true});
  return {environment:{MINIPERF_RUNTIME_PORT:String(port),MINIPERF_RUNTIME_TOKEN:token,
    ...(protocol===2?{MINIPERF_RUNTIME_PROTOCOL:'2' as const}:{})},close,
    // A stopping engine that records a request only after its decision must get
    // an answer first. Cancels open and later decisions and tells the plugin to
    // record its request and end that user.
    release:()=>released.abort(),
    /** Why the run must stop, read from the same counter as the 429. */
    get budget(){return counter.exhausted;},get cost(){return counter.cost;},
    disagreements:gate.disagreements};
}

// Bound authorization and settlement as well as inference. Never promote a
// scope failure to a passing verdict, even if inference already completed.
export async function scopedDecision(scope:Scope,identity:Identity,lifetime:AbortSignal,timeoutMs:number,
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
      },
      decideRequest(instruction,evidence,active){
        observationId=evidence.observationId;
        if(!provider.decideRequest)throw Error('Missing request provider');
        return provider.decideRequest(instruction,evidence,active);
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
