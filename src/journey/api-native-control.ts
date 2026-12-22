import {confirmRuntimeRequest} from './api-request-intent.js';
import type {ApiNativePlan} from './api-native-plan.js';
import {providerQueue} from './api-provider-queue.js';
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {RuntimeFailure} from './runtime.js';
import {parseStrictJson} from './strict-json.js';
import type {openControlVisit} from './broker.js';
import {evaluateCompiledPageControl,evaluatePageControl,pageEvidence} from './browser-control-evidence.js';
import {nativeRedaction,requestSchema,authorizationSchema,scopedDecision,type BridgeReceipt} from './api-runtime-bridge.js';
import {compiledApiAssertion,evaluateApiControl,evaluateApiRuntime,type ApiRuntimeProvider,type ApiRuntimeReceipt} from './api-runtime.js';
import type {NativeControlItem,ApiNativeCheck} from './api-native-plan.js';
import {controlInstruction,type DecisionValue} from './control.js';
import type {Predicate} from './predicate.js';
import {assign} from './variables.js';
import {condition} from './conditions.js';
import {decisionsPerRun} from './decision-budget.js';

const id=z.string().min(1).max(512),positive=z.int().positive(),version=z.literal(3);
export const controlRequestFrame=z.discriminatedUnion('kind',[
  z.strictObject({schemaVersion:version,kind:z.literal('handshake'),capability:z.literal('aiControlV1')}),
  z.strictObject({schemaVersion:version,kind:z.literal('visit-start'),visitId:id,nodeId:id,path:id,user:positive,iteration:positive,loop:z.array(positive).max(32)}),
  z.strictObject({schemaVersion:version,kind:z.literal('observation'),visitId:id,observationId:id,attempt:positive,
    evidence:z.union([pageEvidence,z.strictObject({kind:z.literal('capture')}),z.strictObject({status:z.int().min(100).max(599),body:z.string().refine(s=>Buffer.byteLength(s)<=32768)})])}),
  z.strictObject({schemaVersion:version,kind:z.literal('acknowledgement'),visitId:id,observationId:id}),
  z.strictObject({schemaVersion:version,kind:z.literal('terminal'),visitId:id,observationId:id.nullable(),staleObservationId:z.uuid().optional(),outcome:z.enum(['passed','operational_failure','cancelled']),
    skippedSlots:z.array(id),bodyCount:z.int().nonnegative(),exhausted:z.literal(true).optional()})
]);
export type ControlRequestFrame=z.infer<typeof controlRequestFrame>;
type Frame=ControlRequestFrame;
type Start=Extract<Frame,{kind:'visit-start'}>;
type Node=Omit<Exclude<NativeControlItem,{kind:'request'|'ifValue'}>,'children'>&{children:Record<string,HostControlItem[]>};
export type HostControlItem=Node|Extract<NativeControlItem,{kind:'request'|'ifValue'}>
  |{kind:'repeat';count:number;steps:HostControlItem[]}
  |{kind:'predicate';expression:unknown;then:HostControlItem[];else:HostControlItem[]};
type Terminal=Extract<Frame,{kind:'terminal'}> & Omit<Start,'kind'>;
type Progress=Pick<Terminal,'bodyCount'|'skippedSlots'>;
type TerminalReason='RUNTIME_AI_ATTEMPTS_EXHAUSTED'|'RUNTIME_AI_TIMEOUT'|'RUNTIME_AI_EVIDENCE_UNAVAILABLE';
type Expected={kind:'visit-start'|'observation'|'acknowledgement'|'terminal';node:Node;loop:number[];deadline:number;
  openedAt?:number;attempt?:number;exhausted?:boolean;progress:Progress}
  | {kind:'assert';check:ApiNativeCheck;deadline:number}
  | {kind:'authorize';stepId:string;deadline:number};
type Trace=Generator<Expected,void,DecisionValue|undefined>;
type ManagedVisit=Awaited<ReturnType<typeof openControlVisit>>;
export interface BrowserVerifier {
  capture:(id:string,labels:string[]|undefined,signal:AbortSignal)=>Promise<unknown>;
  confirm:(id:string,signal:AbortSignal)=>Promise<void>;
}
type FinishHook=(outcome:Terminal['outcome'],signal:AbortSignal)=>Promise<void>;
interface Options {
  openHook?:(start:Start,signal:AbortSignal)=>Promise<FinishHook|undefined>;
  /** The earliest enclosing monotonic deadline for this browser iteration. */
  onBrowserDeadline?:(identity:Pick<Start,'user'|'iteration'>,deadline:number)=>void;
  pageVerifier?:(identity:Pick<Start,'user'|'iteration'>)=>BrowserVerifier;
  evidence?:'http'|'page';
  openVisit?:(start:Start,node:Node,signal:AbortSignal)=>Promise<ManagedVisit>;
  scope?:Parameters<typeof scopedDecision>[0];
  control:HostControlItem[];
  requestGrants?:ApiNativePlan['requestGrants'];
  /** Trusted, locally verified bindings. Never accepted from native frames. */
  compiledPredicates?:ReadonlyMap<string,Predicate>;
  // JMeter negotiates once at setup, Gatling once per user, the others once per iteration.
  handshakeScope?:'setup'|'user';
  users:number;iterations:number;shard?:{index:number;count:number};
  maxCalls:number;signal:AbortSignal;allowRuntime:boolean;
  /** Caller cancellation, when the bridge lifetime also includes internal driver failures. */
  cancellationSignal?:AbortSignal;
  concurrency?:number;queueLimit?:number;
  provider:Partial<ApiRuntimeProvider>;
  scenario?:string;
  steps?:{id:string;assertions:ApiNativeCheck[]}[];
  onAssertion?:(receipt:BridgeReceipt)=>void;
  secrets?:readonly string[];timeoutMs?:number;
  onTerminal?:(row:Terminal,attempt:number,receipt?:ApiRuntimeReceipt,unconfirmed?:boolean,reason?:TerminalReason)=>void;
  onReceipt?:(start:Start,attempt:number,receipt:ApiRuntimeReceipt)=>void;
}
const conflict=()=>Error('Invalid native control sequence');

// Independently walk the reviewed tree. Each yield is the only next legal
// frame for this user. The engine cannot assert that an arbitrary path ran.
function traversal(items:HostControlItem[],requests:Map<string,number>,checks:Map<string,ApiNativeCheck[]>,user:number,iteration:number,page:boolean,
    deadlineChanged?:Options['onBrowserDeadline'],requestGrants?:Options['requestGrants']){
  const scope:Record<string,unknown>={user:{id:user},iteration:{id:iteration}};
  const values=new Map<string,DecisionValue>();
  function count(label:string){requests.set(label,(requests.get(label)??0)+1);}
  function* walk(items:HostControlItem[],loop:number[],parent:number):Trace{
    for(const node of items){
      if(node.kind==='request'){
        if(requestGrants?.has(node.stepId))yield {kind:'authorize',stepId:node.stepId,deadline:parent};
        count(node.stepId);
        for(const check of checks.get(node.stepId)??[])yield {kind:'assert',check,deadline:parent};
        continue;
      }
      if(node.kind==='repeat'){
        const outer=scope.loop;
        for(let i=0;i<node.count;i++){
          scope.loop={index:i,number:i+1,count:node.count,first:i===0,last:i===node.count-1,parent:outer};
          yield* walk(node.steps,[...loop,i+1],parent);
        }
        scope.loop=outer;
        continue;
      }
      if(node.kind==='predicate'){
        yield* walk(condition(node.expression)(scope)?node.then:node.else,loop,parent);
        continue;
      }
      if(node.kind==='ifValue'){
        const value=values.get(node.variable);
        if(typeof value!==(node.equals===undefined?'boolean':'string'))throw conflict();
        const matches=node.equals===undefined?value===true:value===node.equals;
        yield* walk((matches?node.children.then:node.children.else)??[],loop,parent);
        continue;
      }
      // Retain each enclosing visit's progress even if its child fails.
      const progress={bodyCount:0,skippedSlots:Object.keys(node.children)};
      const admission:Expected={kind:'visit-start',node,loop,deadline:parent,progress};
      yield admission;
      const deadline=Math.min(parent,node.timeoutMs===undefined?Infinity:(admission.openedAt??performance.now())+node.timeoutMs);
      if(node.timeoutMs!==undefined)deadlineChanged?.({user,iteration},deadline);
      const base={node,loop,deadline,progress};
      const body=node.children.steps??node.children.do??[];
      function* enterBody():Trace{
        progress.skippedSlots=[];
        const number=++progress.bodyCount,outer=scope.loop;
        scope.loop={number,index:number-1,first:number===1,count:max,last:number===max,parent:outer};
        try{yield* walk(body,[...loop,number],deadline);}
        finally{scope.loop=outer;}
      }
      let exhausted=false;
      const max=node.maxAttempts??1;
      for(let attempt=1;attempt<=max;attempt++){
        if(node.kind==='until')yield* enterBody();
        if(node.refresh)count(node.id);
        const value=yield {...base,kind:'observation',attempt};
        if(value===undefined)throw conflict();
        yield {...base,kind:'acknowledgement',attempt};
        if(node.kind==='if'||node.kind==='switch'){
          const slot=node.kind==='switch'?'cases.'+value:value?'then':'else';
          progress.skippedSlots=Object.keys(node.children).filter(key=>key!==slot);
          yield* walk(node.children[slot]??[],loop,deadline);
          break;
        }
        if(node.kind==='decide'){
          if(page)assign(scope,node.destination!,value);
          else values.set(node.destination!,value);
          break;
        }
        if(node.kind==='while'){
          if(!value)break;
          yield* enterBody();
        }else if(value)break;
        if(attempt===max)exhausted=true;
      }
      yield {...base,kind:'terminal',exhausted};
    }
  }
  return walk(items,[],Infinity);
}

// AbortSignal.timeout is held weakly; on Node 22.14 an AbortSignal.any dependent could lose its timer to GC,
// so a deadline never fired. The timer callback holds this controller strongly.
function within(parent:AbortSignal,ms:number):AbortSignal {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(new DOMException('The operation timed out.','TimeoutError')),ms).unref();
  const signal=AbortSignal.any([parent,controller.signal]);
  signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  return signal;
}

export async function startNativeControlBridge(options:Options){
  const {signal,users,iterations,maxCalls,shard={index:0,count:1},provider,scope}=options;
  signal.throwIfAborted();
  if(options.timeoutMs!==undefined&&(!Number.isSafeInteger(options.timeoutMs)||options.timeoutMs<1||options.timeoutMs>20000))
    throw Error('Invalid runtime timeout');
  if(options.openHook&&(options.openVisit||options.scope||options.pageVerifier))throw Error('Local HTTP hooks require an isolated native control host');
  const compiledPredicates=new Map([...options.compiledPredicates??[]].map(([path,predicate])=>[path,structuredClone(predicate)]));
  const hasLive=(items:HostControlItem[]):boolean=>items.some(node=>node.kind==='repeat'?hasLive(node.steps):node.kind==='predicate'?hasLive(node.then)||hasLive(node.else):node.kind==='request'?false:node.kind==='ifValue'?Object.values(node.children).some(hasLive):!compiledPredicates.has(node.path)||Object.values(node.children).some(hasLive));
  const live=hasLive(options.control);
  const requestGrants=new Map(structuredClone([...options.requestGrants??[]]));
  if(requestGrants.size&&(options.allowRuntime!==true||!options.scenario||(scope?scope.httpRequestV1!==true:typeof provider.decideRequest!=='function')||options.openVisit||options.evidence==='page'))throw Error('Invalid native request grant');
  if((live&&(options.allowRuntime!==true||(!options.openVisit&&typeof provider?.decideControl!=='function')))||
    !positive.safeParse(users).success||!positive.safeParse(iterations).success||
    !z.int().nonnegative().safeParse(maxCalls).success||maxCalls>decisionsPerRun||
    !positive.safeParse(shard.count).success||!Number.isSafeInteger(shard.index)||shard.index<0||shard.index>=shard.count)
    throw Error('Invalid native control grant');
  const {concurrency,queueLimit}=options;
  if(concurrency!==undefined&&(!Number.isSafeInteger(concurrency)||concurrency<1)||
    queueLimit!==undefined&&(concurrency===undefined||!Number.isSafeInteger(queueLimit)||queueLimit<0||queueLimit>maxCalls))
    throw Error('Invalid runtime provider queue');
  const queue=concurrency===undefined?undefined:providerQueue(Math.min(concurrency,users),queueLimit??users);
  async function withProvider(signal:AbortSignal,deadline:number,evaluate:(timeoutMs:number)=>Promise<ApiRuntimeReceipt>){
    const remaining=()=>Math.ceil(deadline-performance.now());
    const started=performance.now();
    const refusal=queue?await queue.acquire(signal,Math.max(0,remaining())):undefined;
    const queueMs=queue?Math.round(performance.now()-started):undefined;
    try{
      const timeoutMs=remaining();
      if(refusal||timeoutMs<1)return {outcome:'operational_failure' as const,
        reasonCode:refusal??(queue?'RUNTIME_AI_QUEUE_TIMEOUT':'RUNTIME_AI_TIMEOUT'),
        observationId:randomUUID(),decisions:0 as const,aiMs:0,queueMs};
      const receipt=await evaluate(timeoutMs);
      return queueMs===undefined?receipt:{...receipt,queueMs};
    }finally{if(!refusal)queue?.release();}
  }
  const control=structuredClone(options.control);
  const checks=new Map(structuredClone(options.steps??[]).map(step=>[step.id,step.assertions]));
  for(const list of checks.values())for(const check of list){
    if(check.action||check.tools||!options.scenario||
      (!check.predicate&&(options.allowRuntime!==true||(!scope&&typeof provider.decideApi!=='function'))))
      throw Error('A native decision plan requires read-only assertions without tools');
  }
  const nonces=new Set<string>();
  const stop=new AbortController(),lifetime=AbortSignal.any([signal,stop.signal]);
  const token=randomBytes(32).toString('base64url'),expected=Buffer.from('Bearer '+token);
  const secrets=[...options.secrets??[],token],budget={remaining:maxCalls};
  const terminals:Terminal[]=[];
  const observed=new Set<string>(),visited=new Set<string>();
  type Session={iteration:number;trace:Trace;next:IteratorResult<Expected,void>;stack:Start[];
    busy:boolean;requests:Map<string,number>};
  const sessions=new Map<number,Session>();
  type Visit={deadline:number;finishHook?:FinishHook;captureFailure?:TerminalReason;parentDeadline?:number;start:Start;session:Session;progress:Progress;last?:string;managed?:ManagedVisit;receipt?:ApiRuntimeReceipt;attempt:number;pendingAck?:boolean;staleObservationId?:string;verifier?:BrowserVerifier};
  const visits=new Map<string,Visit>();
  const cancellation=options.cancellationSignal??signal;
  type End=Extract<Frame,{kind:'terminal'}>;
  const rejectedTerminals=new Map<string,End>();
  function interrupted(visit:Visit):End{
    return {schemaVersion:3,kind:'terminal',visitId:visit.start.visitId,observationId:visit.last??null,
      outcome:cancellation.aborted?'cancelled':'operational_failure',...visit.progress};
  }
  function unconfirmedDecision(visit:Visit,cancelled:boolean,expired:boolean){
    if(!visit.receipt||(!visit.pendingAck&&!visit.staleObservationId))return;
    visit.receipt={...visit.receipt,value:undefined,outcome:'operational_failure',
      reasonCode:cancelled?'RUNTIME_AI_CANCELLED':expired?'RUNTIME_AI_TIMEOUT':
        visit.staleObservationId?'RUNTIME_AI_TARGET_CHANGED':'RUNTIME_AI_RECEIPT_UNCONFIRMED'};
    if(visit.pendingAck)options.onReceipt?.(visit.managed?{...visit.start,visitId:visit.managed.visitId}:visit.start,visit.attempt,visit.receipt);
    visit.pendingAck=false;
  }
  function exhaustedNode(visit:Visit,frame:Extract<Frame,{kind:'terminal'}>){
    const next=visit.session.next.value;
    if(next?.kind==='terminal'&&next.node.path===visit.start.path&&next.exhausted&&
      frame.outcome==='operational_failure'&&!frame.staleObservationId&&!visit.staleObservationId&&
      next.progress.bodyCount===frame.bodyCount&&isDeepStrictEqual(next.progress.skippedSlots,frame.skippedSlots))
      return next.node;
  }
  async function settle(visit:Visit,frame:Extract<Frame,{kind:'terminal'}>,settlement?:AbortSignal){
    // Take ownership once, even when the supervisor's reply is lost.
    visits.delete(frame.visitId);
    const row={...visit.start,...frame,visitId:visit.managed?.visitId??visit.start.visitId};
    const expected=visit.session.next.value;
    const expired=performance.now()>=visit.deadline;
    const node=exhaustedNode(visit,frame);
    // Browser action leaves are absent from this trace. A nonempty while body
    // needs the adapter's completion marker as well as the host's confirmed check.
    const emptyBody=node&&options.evidence!=='page'&&!(node.children.steps??node.children.do)?.length;
    const exhausted=node&&!settlement&&(frame.exhausted||node.kind!=='while'||emptyBody);
    const reason=frame.outcome==='operational_failure'?
      (expired?'RUNTIME_AI_TIMEOUT':visit.captureFailure??(exhausted?'RUNTIME_AI_ATTEMPTS_EXHAUSTED':undefined)):undefined;
    let hookFailed=false;
    try{
      if(visit.finishHook){
        const timeout=Math.min(options.timeoutMs??18000,(expected?.deadline??Infinity)-performance.now());
        const wait=settlement??within(lifetime,Math.max(0,Math.ceil(timeout)));
        await visit.finishHook(frame.outcome,wait);
        if(frame.outcome==='passed'&&(wait.aborted||expected&&performance.now()>=expected.deadline))throw conflict();
      }
    }
    catch{
      failed=hookFailed=true;
      row.outcome='operational_failure';
    }
    let unconfirmed=false;
    try{await visit.managed?.finish(row.outcome,frame.bodyCount,frame.skippedSlots,
      settlement??(row.outcome==='passed'?undefined:AbortSignal.timeout(options.timeoutMs??18000)),
      row.outcome==='operational_failure'&&!expired?visit.staleObservationId:undefined,
      row.outcome==='operational_failure'&&expired?'timedOut':!hookFailed&&reason==='RUNTIME_AI_ATTEMPTS_EXHAUSTED'?'exhausted':undefined);}
    catch{
      failed=unconfirmed=true;
      row.outcome='operational_failure';
    }finally{visit.managed?.close();}
    if(visit.parentDeadline!==undefined)options.onBrowserDeadline?.({user:visit.start.user,iteration:visit.start.iteration},visit.parentDeadline);
    unconfirmedDecision(visit,frame.outcome==='cancelled',expired);
    terminals.push(row);
    options.onTerminal?.(row,visit.attempt,visit.receipt,unconfirmed,reason);
    if((unconfirmed||hookFailed)&&!settlement)throw conflict();
  }
  const limit=options.handshakeScope==='setup'?1:options.handshakeScope==='user'?users:users*iterations;
  let handshakes=0,failed=false,sealed=false;
  const ok={schemaVersion:3,kind:'acknowledgement'};
  function begin({user,iteration}:Pick<Start,'user'|'iteration'>){
    const index=(user-1-shard.index)/shard.count;
    const previous=sessions.get(user);
    if(!Number.isInteger(index)||index<0||index>=users||iteration>iterations||
      (previous&&!previous.next.done)||iteration!==(previous?.iteration??0)+1)throw conflict();
    const requests=previous?.requests??new Map<string,number>();
    const trace=traversal(control,requests,checks,user,iteration,options.evidence==='page',options.onBrowserDeadline,requestGrants);
    const session:Session={iteration,trace,next:trace.next(),stack:[],busy:false,requests};
    sessions.set(user,session);
    return session;
  }
  async function authorize(input:unknown,nonce:string,active:AbortSignal,redacted:boolean){
    if(failed||!handshakes||!/^[a-f0-9]{32}$/.test(nonce)||nonces.has(nonce)||redacted)throw conflict();
    const {stepId,scenario,vu,iteration,...payload}=authorizationSchema.parse(input);
    if(scenario!==options.scenario)throw conflict();
    const grant=requestGrants.get(stepId);
    if(!grant||!isDeepStrictEqual(grant.request,payload))throw conflict();
    const user=1+shard.index+(vu-1)*shard.count,iterationNumber=iteration+1;
    const previous=sessions.get(user);
    const session=previous?.iteration===iterationNumber?previous:begin({user,iteration:iterationNumber});
    const next=session.next.value;
    if(session.busy||!next||next.kind!=='authorize'||next.stepId!==stepId||performance.now()>=next.deadline)throw conflict();
    session.busy=true;
    nonces.add(nonce);
    try{
      const deadline=Math.min(next.deadline,performance.now()+(options.timeoutMs??18000));
      const identity={stepId,scenario,vu,iteration};
      const receipt=await withProvider(active,deadline,timeoutMs=>scope
        ?scopedDecision(scope,identity,active,timeoutMs,(scoped,signal)=>confirmRuntimeRequest(grant,scoped,signal,timeoutMs,budget,{remaining:maxCalls},[...secrets,nonce]))
        :confirmRuntimeRequest(grant,provider,active,timeoutMs,budget,{remaining:maxCalls},[...secrets,nonce]));
      options.onAssertion?.({stepId,scenario,vu,iteration,...receipt});
      if(active.aborted||failed||performance.now()>=next.deadline||receipt.outcome!=='passed')throw conflict();
      session.next=session.trace.next();
      return {outcome:'authorized'};
    }finally{session.busy=false;}
  }
  async function assertion(input:unknown,nonce:string,active:AbortSignal,redacted:boolean){
    if(failed||!handshakes||!/^([a-f0-9]{32})$/.test(nonce)||nonces.has(nonce))throw conflict();
    const {body,status,...identity}=requestSchema.parse(input);
    if(identity.scenario!==options.scenario)throw conflict();
    const user=1+shard.index+(identity.vu-1)*shard.count,iteration=identity.iteration+1;
    const previous=sessions.get(user);
    const session=previous?.iteration===iteration?previous:begin({user,iteration});
    const next=session.next.value;
    if(session.busy||!next||next.kind!=='assert'||next.check.id!==identity.stepId||
      performance.now()>=next.deadline)throw conflict();
    session.busy=true;
    nonces.add(nonce);
    try{
      const deadline=Math.min(next.deadline,performance.now()+(options.timeoutMs??18000));
      const receipt=next.check.predicate?compiledApiAssertion(next.check.predicate,next.check.instruction,{body,status,redacted},[...secrets,nonce]):await withProvider(active,deadline,timeoutMs=>{
        const evaluate=(provider:ApiRuntimeProvider,signal:AbortSignal)=>evaluateApiRuntime(next.check.instruction,{body,status,redacted},{
          provider,signal,budget,secrets:[...secrets,nonce],allowRuntime:true,timeoutMs
        });
        return scope?scopedDecision(scope,identity,active,timeoutMs,evaluate):evaluate({decideApi:provider.decideApi!},active);
      });
      options.onAssertion?.({...identity,...receipt});
      if(active.aborted||failed||performance.now()>=next.deadline||receipt.outcome==='operational_failure')throw conflict();
      if(receipt.outcome!=='passed')failed=true;
      else session.next=session.trace.next();
      return {outcome:failed?'fail':'pass'};
    }finally{session.busy=false;}
  }
  async function handle(f:Frame,active:AbortSignal,redacted:boolean){
    if(redacted&&(f.kind!=='observation'||!('body' in f.evidence)))throw conflict();
    active.throwIfAborted();
    if(failed){
      // A rejected confirmation already settled this visit. Acknowledge the
      // adapter's matching cleanup frame without issuing another broker call.
      if(f.kind==='terminal'&&isDeepStrictEqual(f,rejectedTerminals.get(f.visitId))){
        rejectedTerminals.delete(f.visitId);
        return ok;
      }
      throw conflict();
    }
    if(f.kind==='handshake'){
      if(++handshakes>limit)throw conflict();
      return ok;
    }
    if(!handshakes)throw conflict();
    if(f.kind==='visit-start'){
      const current=sessions.get(f.user);
      const session=current?.iteration===f.iteration?current:begin(f);
      const next=session.next.value;
      if(session.busy||!next||next.kind!==f.kind||next.node.id!==f.nodeId||next.node.path!==f.path||
        !isDeepStrictEqual(f.loop,next.loop)||visited.has(f.visitId)||performance.now()>=next.deadline)throw conflict();
      visited.add(f.visitId);
      session.stack.push(f);
      session.busy=true;
      try{
        next.openedAt=performance.now();
        const deadline=Math.min(next.deadline,next.openedAt+(next.node.timeoutMs??Infinity));
        const grantSignal=Number.isFinite(deadline)?within(lifetime,Math.max(0,Math.ceil(deadline-next.openedAt))):lifetime;
        const managed=compiledPredicates.has(next.node.path)?undefined:await options.openVisit?.(f,next.node,grantSignal);
        const visit:Visit={deadline,start:f,session,managed,progress:next.progress,attempt:0,
          parentDeadline:next.node.timeoutMs===undefined?undefined:next.deadline};
        visits.set(f.visitId,visit);
        if(options.openHook){
          const timeout=Math.min(options.timeoutMs??18000,next.node.timeoutMs??Infinity,next.deadline-next.openedAt);
          const hookSignal=within(active,Math.max(0,Math.ceil(timeout)));
          visit.finishHook=await options.openHook(f,hookSignal);
          hookSignal.throwIfAborted();
        }
        active.throwIfAborted();
        if(failed||performance.now()>=deadline)throw conflict();
        session.next=session.trace.next();
      }finally{session.busy=false;}
      return ok;
    }
    const visit=visits.get(f.visitId);
    if(!visit)throw conflict();
    const {session,start}=visit;
    const next=session.next.value;
    if(f.kind==='terminal'&&f.exhausted&&!exhaustedNode(visit,f))throw conflict();
    if(f.kind==='terminal'&&f.staleObservationId!==undefined){
      if(f.outcome!=='operational_failure'||options.evidence!=='page'||f.staleObservationId!==visit.last||
        f.observationId!==visit.last||visit.receipt?.outcome!=='passed'||session.busy||session.stack.at(-1)!==start)
        throw conflict();
      visit.staleObservationId=f.staleObservationId;
    }
    if(f.kind==='terminal'&&f.outcome!=='passed'&&!session.busy&&session.stack.at(-1)===start&&f.observationId===(visit.last??null)){
      failed=true;
      await settle(visit,f);
      return ok;
    }
    if(session.busy||session.stack.at(-1)!==start||!next||next.kind!==f.kind||performance.now()>=next.deadline)
      throw conflict();
    if(f.kind==='observation'){
      if(observed.has(f.observationId)||next.attempt!==f.attempt)throw conflict();
      observed.add(f.observationId);
      visit.attempt=f.attempt;
      session.busy=true;
      try{
        const decideControl=visit.managed?.decideControl??provider.decideControl;
        const predicate=compiledPredicates.get(next.node.path);
        if((!predicate&&!decideControl)||(predicate&&options.evidence==='page'&&!options.pageVerifier)||!!options.pageVerifier!==('kind' in f.evidence))throw conflict();
        const deadline=Math.min(next.deadline,performance.now()+(options.timeoutMs??18000));
        const remaining=()=>Math.ceil(deadline-performance.now());
        const observationSignal=within(active,Math.max(0,remaining()));
        let evidence;
        if('kind' in f.evidence){
          if(options.evidence!=='page')throw conflict();
          // Only the trusted host may supply page pixels when using an external browser.
          try{
            visit.verifier=options.pageVerifier!(start);
            evidence=pageEvidence.parse(await visit.verifier.capture(f.observationId,next.node.labels,observationSignal));
          }catch(error){
            if(!active.aborted)visit.captureFailure=observationSignal.aborted||performance.now()>=deadline?
              'RUNTIME_AI_TIMEOUT':'RUNTIME_AI_EVIDENCE_UNAVAILABLE';
            throw error;
          }
        }else evidence=f.evidence;
        if((options.evidence==='page')!==('pngBase64' in evidence))throw conflict();
        observationSignal.throwIfAborted();
        const evaluate=(timeoutMs:number)=>{
          const policy={budget,secrets,signal:active,timeoutMs};
          return 'pngBase64' in evidence
            ? (predicate ? evaluateCompiledPageControl(next.node,evidence,f.observationId,predicate,policy) : evaluatePageControl({...next.node,question:controlInstruction(next.node)},evidence,f.observationId,decideControl!,policy))
            : evaluateApiControl(predicate?next.node.question:controlInstruction(next.node),{...evidence,redacted},{
              ...policy,predicate,provider:{decideControl,async decideApi(){throw conflict();}},
              allowRuntime:!predicate,labels:next.node.labels
            });
        };
        const receipt=predicate?await evaluate(Math.max(1,remaining())):await withProvider(active,deadline,evaluate);
        if(receipt.outcome!=='passed')options.onReceipt?.(visit.managed?{...start,visitId:visit.managed.visitId}:start,f.attempt,receipt);
        visit.receipt=receipt;
        visit.pendingAck=receipt.outcome==='passed';
        if(failed||active.aborted||performance.now()>=next.deadline||receipt.outcome!=='passed'||receipt.value===undefined)
          throw conflict();
        visit.last=f.observationId;
        session.next=session.trace.next(receipt.value);
        return {schemaVersion:3,kind:'decision',observationId:f.observationId,value:receipt.value};
      }finally{session.busy=false;}
    }
    if(f.observationId!==visit.last)throw conflict();
    if(f.kind==='acknowledgement'){
      const receipt=visit.receipt;
      if(!receipt||receipt.value===undefined)throw conflict();
      session.busy=true;
      try{
        const confirmSignal=within(active,Math.min(options.timeoutMs??18000,
          Math.max(0,Math.ceil(next.deadline-performance.now()))));
        await visit.verifier?.confirm(f.observationId,confirmSignal);
        try{await visit.managed?.confirm(receipt.observationId,receipt.value,confirmSignal);}
        catch(error){
          // Settle from the host's pre-branch progress before the driver sees
          // the rejection and stops its process or abandons its cleanup frame.
          failed=true;
          const terminal=interrupted(visit);
          await settle(visit,terminal);
          rejectedTerminals.set(f.visitId,terminal);
          throw error;
        }
        await visit.verifier?.confirm(f.observationId,confirmSignal);
        confirmSignal.throwIfAborted();
        active.throwIfAborted();
        if(performance.now()>=next.deadline||failed)throw conflict();
      }catch(error){
        if(visit.verifier&&error instanceof RuntimeFailure&&error.message==='RUNTIME_AI_TARGET_CHANGED')
          visit.staleObservationId=f.observationId;
        unconfirmedDecision(visit,cancellation.aborted,performance.now()>=visit.deadline);
        throw error;
      }finally{session.busy=false;}
      visit.pendingAck=false;
      options.onReceipt?.(visit.managed?{...start,visitId:visit.managed.visitId}:start,next.attempt!,receipt);
    }
    if(f.kind==='terminal'){
      if(next.exhausted||next.progress.bodyCount!==f.bodyCount||!isDeepStrictEqual(next.progress.skippedSlots,f.skippedSlots))throw conflict();
      session.busy=true;
      try{await settle(visit,f);}
      finally{session.busy=false;}
      session.stack.pop();
    }
    session.next=session.trace.next();
    return ok;
  }
  const pending=new Set<Promise<void>>();
  const server=createServer({requestTimeout:5000,headersTimeout:3000,maxHeaderSize:4096},(req,res)=>{
    const auth=Buffer.from(req.headers.authorization??'');
    const authorizeRequest=req.url==='/v2/authorize';
    const legacy=req.url==='/v2/evaluate'||authorizeRequest;
    if(sealed||lifetime.aborted||req.headersDistinct.authorization?.length!==1||req.headers.origin!==undefined||(!legacy&&req.url!=='/v3/control')||req.method!=='POST'||auth.length!==expected.length||!timingSafeEqual(auth,expected)){
      res.writeHead(403).end();return;
    }
    const disconnect=new AbortController();
    res.once('close',()=>disconnect.abort());
    const task=(async()=>{
      const chunks:Buffer[]=[];
      let bytes=0;
      for await(const chunk of req){
        bytes+=chunk.length;
        if(bytes>(options.evidence==='page'?3*1024*1024:256*1024))throw conflict();
        chunks.push(chunk);
      }
      const input=parseStrictJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
      const active=AbortSignal.any([lifetime,disconnect.signal]);
      const attempts=req.headersDistinct['x-miniperf-attempt'];
      if(legacy&&(attempts?.length!==1||req.trailersDistinct['x-miniperf-attempt']||
        req.headers['content-type']?.split(';')[0]!=='application/json'))throw conflict();
      if(authorizeRequest&&(['authorization','content-type'].some(name=>req.headersDistinct[name]?.length!==1||req.trailersDistinct[name])||req.headersDistinct['x-miniperf-skippable']||req.trailersDistinct['x-miniperf-skippable']))throw conflict();
      const redacted=nativeRedaction(req);
      const reply=authorizeRequest?await authorize(input,attempts![0],active,redacted):legacy?await assertion(input,attempts![0],active,redacted):await handle(controlRequestFrame.parse(input),active,redacted);
      if(legacy)res.setHeader('X-MiniPerf-Attempt',attempts![0]);
      res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'}).end(JSON.stringify(reply));
    })().catch(()=>{
      failed=true;
      if(!res.headersSent&&!res.destroyed)res.writeHead(409).end();
    }).finally(()=>pending.delete(task));
    pending.add(task);
  });
  server.maxConnections=users+8;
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
      // Settle innermost first, sharing one deadline across the entire drain.
      const settlement=AbortSignal.timeout(options.timeoutMs??18000);
      for(const visit of [...visits.values()].reverse()){
        failed=true;
        await settle(visit,interrupted(visit),settlement);
      }
    })();
  }
  if(signal.aborted){await close();signal.throwIfAborted();}
  signal.addEventListener('abort',abort,{once:true});
  return {environment:{MINIPERF_RUNTIME_PORT:String(port),MINIPERF_RUNTIME_TOKEN:token,MINIPERF_RUNTIME_PROTOCOL:'3'},
    close,release:()=>stop.abort(),
    // A deterministic browser predicate can skip every model call. Register
    // the iteration locally so the trace still has to prove there was no visit.
    beginBrowserIteration(user:number,iteration:number){
      if(options.evidence!=='page'||failed||lifetime.aborted)throw conflict();
      begin({user,iteration});
    },
    requests(){
      const counts=new Map<string,number>();
      for(const row of sessions.values())for(const [id,n] of row.requests)counts.set(id,(counts.get(id)??0)+n);
      return counts;
    },
    completed,
    finish(){completed(false);return structuredClone(terminals);}
  };
  // A drain can stop between iterations or before a user starts. It cannot
  // turn a partial trace, a missing terminal or a failed visit into success.
  function completed(drained:boolean){
    const incomplete=()=>Error('Incomplete native control receipts');
    if(failed||!handshakes||visits.size||pending.size||!drained&&handshakes!==limit)throw incomplete();
    let total=0;
    for(let index=0;index<users;index++){
      const row=sessions.get(1+shard.index+index*shard.count);
      if((!drained&&row?.iteration!==iterations)||(row&&(!row.next.done||row.busy||row.stack.length)))throw incomplete();
      total+=row?.iteration??0;
    }
    // A drain probe can inspect a partial prefix while other users finish.
    if(!drained)sealed=true;
    return total;
  }
}
