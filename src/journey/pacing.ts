import {normalizeTiming} from './timing-keys.js';
import {YamlKeyConflict} from './yaml-keys.js';
import {setImmediate as yieldTurn, setTimeout as sleep} from 'node:timers/promises';
import type {NativeControlRegistration,Scheduler} from '@maxoperf/miniperf-sdk';
import {bounded} from './part-limits.js';
import {durationMs as milliseconds} from '../plan.js';

/** `onFailure` of an execution row: `stop` (the default) or `next-transaction`. */
export function parseOnFailure(row:Record<string,unknown>):'next-transaction'|undefined {
  if(Object.hasOwn(row,'onFailure')&&Object.hasOwn(row,'on-failure'))throw new YamlKeyConflict('onFailure','on-failure');
  const value=Object.hasOwn(row,'onFailure')?row.onFailure:row['on-failure'];
  if(value===undefined||value==='stop')return;
  if(value==='next-transaction')return value;
  throw Error('onFailure must be stop or next-transaction');
}

export function parsePacing(input: Record<string,unknown>) {
  const row=normalizeTiming(input);
  function time(key:string) {
    const value=row[key];
    if(value===undefined) return 0;
    let ms:number;
    try { ms=milliseconds(value); }
    catch { throw Error('Invalid duration for '+key); }
    if(value==='' || !Number.isFinite(ms) || ms>Number.MAX_SAFE_INTEGER || (ms===0 && key!=='rampUp'))
      throw Error('Invalid duration for '+key);
    return ms;
  }
  if(row.duration!==undefined && row.holdFor!==undefined)
    throw Error('Choose duration (total) or holdFor (after ramp-up)');
  const rampMs=time('rampUp');
  const durationMs=row.duration!==undefined ? time('duration')
    : row.holdFor!==undefined ? rampMs+time('holdFor') : null;
  if(durationMs!==null && (durationMs<rampMs || durationMs>Number.MAX_SAFE_INTEGER))
    throw Error('Invalid total duration for ramp-up');

  const {iterations,arrivalRate}=row;
  if(iterations!==undefined && (typeof iterations!=='number' || !Number.isSafeInteger(iterations) || iterations<1))
    throw Error('iterations must be a positive integer');
  if(arrivalRate!==undefined && (typeof arrivalRate!=='number' || !Number.isFinite(arrivalRate) ||
    arrivalRate<=0 || !Number.isFinite(1000/arrivalRate)))
    throw Error('arrivalRate must be a positive number of iterations per second');
  const initial=row.initialConcurrency;
  if(initial!==undefined&&(!Number.isSafeInteger(initial)||typeof initial!=='number'||initial<1||
    typeof row.concurrency!=='number'||initial>row.concurrency||durationMs===null||iterations!==undefined))
    throw Error('initialConcurrency requires a timed journey, no iterations and 1 to concurrency initial users');
  const workers=row.rampWorkers;
  const concurrency=row.concurrency??1;
  if(workers!==undefined && (typeof workers!=='number'||!Number.isSafeInteger(workers)||workers<1||
      typeof concurrency!=='number'||workers>concurrency||row.executor!=='http'||row.driver!==undefined||
      !rampMs||initial!==undefined||arrivalRate!==undefined))
    throw Error('rampWorkers requires executor: http, positive rampUp and 1 to concurrency workers, without driver, arrivalRate or initialConcurrency');
  return {...(workers===undefined?{}:{rampWorkers:workers}),
    ...(initial===undefined?{}:{initialConcurrency:initial}),rampMs,durationMs,arrivalRate:arrivalRate??null,iterations:iterations??(durationMs===null?1:null)};
}

export const pacerControls:NativeControlRegistration['capabilities']=[{kind:'pause'},{kind:'resume'},{kind:'stop'}];
/** The live control actor of one execution. Execution rows can repeat a scenario, so it is unique and filesystem-safe. */
export const journeyActor=(plan:{scenarioId?:string},index:number)=>'journey-'+(plan.scenarioId??'local-'+(index+1));

// Retirement wakes a paused or queued admission without releasing any siblings.
function interruptible<T>(work:Promise<T>,wait:AbortSignal){
  return new Promise<T>((resolve,reject)=>{
    const cancel=()=>reject(wait.reason);
    wait.addEventListener('abort',cancel,{once:true});
    work.then(resolve,reject).finally(()=>wait.removeEventListener('abort',cancel));
    if(wait.aborted)cancel();
  });
}
async function waitUntil(at:number,signal:AbortSignal) {
  // Recheck the monotonic clock after early wake-ups. Node wraps delays above 2^31-1.
  for(let left=at-performance.now();left>0;left=at-performance.now())
    await sleep(Math.min(2147483647,Math.ceil(left)),undefined,{signal});
  signal.throwIfAborted();
}

type Group={start:number;first:number;stride:number;total:number;
  /** Threads of one local run share one arrival grid: the next free slot, and how many users wait in all of them. */ slots?:BigInt64Array;
  /** The common start time of those threads. */ atUnixMs?:number};
/** What the host gives its own pacing. Pause, stop and the deadline stay with the host. */
export interface PacingHost {
  settings:ReturnType<typeof parsePacing>; users:number; start:number; deadline:number; group:Group|undefined;
  /** Users who are waiting to be admitted. */
  pending:ReadonlySet<number>;
  /** Resolves when a pause ends. Undefined while the run is not paused. */
  gate:()=>Promise<void>|undefined;
  admitted:()=>void;
  /** Counts the users that the ramp holds back: +1 when one begins to wait for its place, -1 when it is released. */
  ramped?:(delta:number)=>void;
}

/** `miniperf:pacing`: the ramp-up of each first iteration, and the arrival grid. It has host access, because the
 *  shared arrival grid is not part of the public scheduler contract. */
export function builtinPacing({settings,users,start,deadline,group,pending,gate,admitted,ramped}:PacingHost) {
  const interval=settings.arrivalRate===null ? 0 : 1000/settings.arrivalRate;
  // Each partition takes every Nth arrival. Never multiply a project rate by worker count.
  const stride=group?.stride??1;
  const period=interval*stride;
  let next=start+(group?.first??0)*interval;
  let queue=Promise.resolve();

  async function ramp(userIndex:number,signal:AbortSignal) {
    const globalIndex=(group?.first??0)+userIndex*stride;
    // Stripe logical workers exactly as executeProject does, including
    // locally when a single process owns every slot. The default ramp
    // spans the whole execution, even on a partitioned fleet.
    const workers=settings.rampWorkers??1;
    const total=group?.total??users;
    const workerUsers=Math.ceil((total-globalIndex%workers)/workers);
    const position=Math.floor(globalIndex/workers);
    const at=start+settings.rampMs*position/workerUsers;
    // Only a user that the ramp holds back counts as held: one whose time has come starts at once.
    const held=at>performance.now();
    if(held)ramped?.(1);
    try {await waitUntil(at,signal);}
    finally {if(held)ramped?.(-1);}
  }

  async function takeSlot(signal:AbortSignal,asked:number) {
    signal.throwIfAborted();
    if(performance.now()>=deadline) return false;
    // Catch-up rule: slots that fell due while a user was already asking (a stalled loop) are admitted
    // back to back (another user was already waiting). Slots that fell due before anyone asked, or while
    // paused, are idle time and are skipped.
    const local=!group;
    if(local&&pending.size<2){const idle=asked-next-Math.min(100,interval/4);if(idle>0)next+=Math.ceil(idle/period)*period;}
    for(;;){
      // Keep each worker on the shared grid after a late start or pause. Allow
      // timer jitter at the boundary without replaying a backlog of missed slots.
      const late=performance.now()-next-Math.min(100,interval/4);
      if(!local&&late>0)next+=Math.ceil(late/period)*period;
      await waitUntil(Math.min(next,deadline),signal);
      signal.throwIfAborted();
      let paused=gate();
      if(!paused)break;
      for(;paused;paused=gate())await (settings.initialConcurrency===undefined?paused:interruptible(paused,signal));
      signal.throwIfAborted();
      if(local){const idle=performance.now()-next-Math.min(100,interval/4);if(idle>0)next+=Math.ceil(idle/period)*period;}
      if(!group||performance.now()>=deadline)break;
    }
    const now=performance.now();
    if(now>=deadline) return false;
    // The schedule is an absolute grid: a late wake-up never moves later slots.
    next+=period;
    admitted();
    return true;
  }

  /** The same rules on the grid that the threads share, so a free user in any thread takes the next slot. */
  async function takeShared(slots:BigInt64Array,signal:AbortSignal,asked:number) {
    const slack=Math.min(100,interval/4);
    let idle=Atomics.load(slots,1)<2n;
    for(;;){
      signal.throwIfAborted();
      if(performance.now()>=deadline)return false;
      let slot:bigint,free:bigint;
      do {
        slot=free=Atomics.load(slots,0);
        const late=idle?asked-(start+Number(slot)*interval)-slack:0;
        if(late>0)slot+=BigInt(Math.ceil(late/interval));
      } while(Atomics.compareExchange(slots,0,free,slot+1n)!==free);
      const at=start+Number(slot)*interval;
      await waitUntil(Math.min(at,deadline),signal);
      let paused=gate();
      const held=!!paused;
      for(;paused;paused=gate())await paused;
      signal.throwIfAborted();
      if(performance.now()>=deadline)return false;
      // A slot that passed during a pause is idle time.
      if(!held||performance.now()-at<=slack){admitted();return true;}
      idle=true;
      asked=performance.now();
    }
  }

  return {
    ramp:group||settings.rampMs?ramp:undefined,
    // Queue only eligible users and only on demand. No producer runs ahead of slow workers.
    arrival:interval?(signal:AbortSignal,retire?:AbortSignal)=>{
      const asked=performance.now();
      const admission=queue.then(()=>group?.slots?takeShared(group.slots,signal,asked):takeSlot(signal,asked));
      queue=admission.then(()=>{},()=>{});
      return retire?interruptible(admission,signal):admission;
    }:undefined,
  };
}

/** One pacer per plan. Only admission waits are timed, so a deadline never interrupts a step. */
export function createPacer(settings:ReturnType<typeof parsePacing>, users:number, parent:AbortSignal, runDrain?:AbortSignal,
  group?:Group,
  /** Decides when users start, instead of ramp and arrival waits. `fail` records the failure and returns it. */
  scheduler?:{part:Scheduler;fail:(call:string,error:unknown)=>Error},
  pacing=builtinPacing) {
  if(!Number.isSafeInteger(users) || users<1) throw Error('Expected positive number of users');
  const start=group?.start??performance.now();
  const deadline=start+(settings.durationMs??Infinity);
  const pending=new Set<number>();
  const drain=new AbortController();
  const stopped=runDrain?AbortSignal.any([runDrain,drain.signal]):drain.signal;
  const signal=AbortSignal.any([parent,stopped]);
  let paused=false,pausedThroughDeadline=false,admitted=0,ramping=0;
  let wake:(()=>void)|undefined;
  let gate:Promise<void>|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  function release(){
    clearTimeout(timer);
    signal.removeEventListener('abort',release);
    if(paused && performance.now()>=deadline) pausedThroughDeadline=true;
    paused=false;
    wake?.();
    gate=undefined;
    wake=undefined;
  }
  function expire(){
    const left=deadline-performance.now();
    if(left<=0) release();
    else if(Number.isFinite(left)) timer=setTimeout(expire,Math.min(2147483647,Math.ceil(left)));
  }
  const snapshot=()=>({paused,stopped:stopped.aborted,admitted,waiting:pending.size,users});
  const startsAtMs=group?.atUnixMs??Date.now()+(start-performance.now());
  // A scheduler may wait for ever. The deadline then ends its call.
  const due=scheduler&&new AbortController();
  const dueSignal=due&&AbortSignal.any([signal,due.signal]);
  let dueTimer:ReturnType<typeof setTimeout>|undefined;
  function arm(){
    const left=deadline-performance.now();
    if(left<=0)due!.abort();
    else if(Number.isFinite(left))dueTimer=setTimeout(arm,Math.min(2147483647,Math.ceil(left)));
  }
  if(due)arm();
  const host:NativeControlRegistration={
    capabilities:pacerControls,
    snapshot,
    apply(command,request){
      if(request.aborted||signal.aborted||performance.now()>=deadline)
        return {status:'rejected',reason:'Admission closed',observed:snapshot()};
      switch(command.kind){
        case 'pause':
          if(!paused){
            paused=true;
            gate=new Promise(done=>{wake=done;});
            signal.addEventListener('abort',release,{once:true});
            expire();
          }
          break;
        case 'resume': release();break;
        case 'stop': drain.abort();break;
        default:return {status:'rejected',reason:'Unsupported journey control',observed:snapshot()};
      }
      return {status:'applied',observed:snapshot()};
    }
  };
  const control=scheduler?.part.control?withSchedulerControl(host,scheduler.part.control,snapshot,
    request=>request.aborted||signal.aborted||performance.now()>=deadline):host;
  const shared=settings.arrivalRate===null?undefined:group?.slots;
  const {ramp,arrival}=pacing({settings,users,start,deadline,group,pending,gate:()=>gate,admitted(){admitted++;},ramped(delta){ramping+=delta;}});

  const sessionSignals=new WeakMap<AbortSignal,AbortSignal>();
  function sessionSignal(retire?:AbortSignal){
    if(!retire)return signal;
    let combined=sessionSignals.get(retire);
    if(!combined){
      combined=AbortSignal.any([signal,retire]);
      sessionSignals.set(retire,combined);
    }
    return combined;
  }
  async function admit(userIndex:number,iteration:number,retire?:AbortSignal):Promise<boolean> {
    const signal=sessionSignal(retire);
    parent.throwIfAborted();
    if(stopped.aborted||retire?.aborted) return false;
    if(!Number.isSafeInteger(userIndex) || userIndex<0 || userIndex>=users) throw Error('Invalid user index');
    if(!Number.isSafeInteger(iteration) || iteration<1) throw Error('Invalid iteration');
    if(settings.iterations!==null && iteration>settings.iterations) return false;
    // Independent ramps reserve the first pass of every fixed user. Timer
    // jitter can delay that pass past the cutoff, but cannot undo an operator pause.
    const firstPass=iteration===1 && settings.rampWorkers!==undefined;
    const expired=()=>performance.now()>=deadline && (!firstPass||paused||pausedThroughDeadline);
    if(expired()) return false;
    if(pending.has(userIndex)) throw Error('Admission already pending for user '+userIndex);
    pending.add(userIndex);
    if(shared)Atomics.add(shared,1,1n);
    try {
      if(iteration===1&&ramp)await ramp(userIndex,signal);
      // A journey of synchronous steps must still let timers and cancellation run.
      if(iteration%256===0) await yieldTurn(undefined,{signal});
      signal.throwIfAborted();
      if(expired()) return false;
      if(scheduler){
        while(gate)await gate;
        signal.throwIfAborted();
        if(expired()) return false;
        const wait=retire?AbortSignal.any([dueSignal!,retire]):dueSignal!;
        const user=(group?.first??0)+userIndex*(group?.stride??1);
        let go:unknown;
        try {go=await bounded(()=>scheduler.part.admit(user,iteration,{startsAtMs,signal:wait}),undefined,wait,'');}
        catch(error){
          if(!wait.aborted)throw scheduler.fail('admit',error);
          if(due!.signal.aborted)return false;
          throw signal.reason;
        }
        if(typeof go!=='boolean')throw scheduler.fail('admit',Error('expected true or false, not '+typeof go));
        if(!go) return false;
        // The host decides last: a pause, stop or deadline during the call still holds.
        while(gate)await gate;
        signal.throwIfAborted();
        if(expired()) return false;
        admitted++;
        return true;
      }
      if(!arrival){
        while(gate)await (settings.initialConcurrency===undefined?gate:interruptible(gate,signal));
        signal.throwIfAborted();
        if(expired()) return false;
        admitted++;
        return true;
      }
      return await arrival(signal,retire);
    } catch(error) {
      if((stopped.aborted||retire?.aborted)&&!parent.aborted) return false;
      throw error;
    } finally {
      pending.delete(userIndex);
      if(shared)Atomics.sub(shared,1,1n);
    }
  }
  return {admit,control,snapshot,signal,stopped,deadline,ramping:()=>ramping,dispose(){clearTimeout(dueTimer);release();}};
}

/** Pause, resume, stop and user count stay with the host. A scheduler adds only the other live commands. */
function withSchedulerControl(host:NativeControlRegistration,own:NativeControlRegistration,snapshot:()=>Record<string,unknown>,
  closed:(request:AbortSignal)=>boolean):NativeControlRegistration {
  const kinds=new Set(own.capabilities.map(capability=>capability.kind));
  return {
    capabilities:[...host.capabilities,...own.capabilities],
    snapshot:own.snapshot?async signal=>({...await own.snapshot!(signal),...snapshot()}):snapshot,
    async apply(command,request){
      if(!kinds.has(command.kind))return host.apply(command,request);
      if(closed(request))return {status:'rejected',reason:'Admission closed',observed:snapshot()};
      const receipt=await own.apply(command,request);
      return {...receipt,observed:{...receipt.observed,...snapshot()}};
    }
  };
}

// The request value replaces the scenario default, including an explicit zero.
export function parseThinkTime(spec:Record<string,unknown>,where:string,fallback?:number):number|undefined {
  if(spec.thinkTime!==undefined&&spec['think-time']!==undefined)
    throw Error(where+' cannot specify both thinkTime and think-time');
  const value=spec.thinkTime??spec['think-time'];
  if(value===undefined)return fallback;
  let ms=NaN;
  try {if(value!=='')ms=milliseconds(value);}
  catch {/* Report the field, never the authored text. */}
  // Decimal seconds such as 16.1s are not exact in binary.
  if(Math.abs(ms-Math.round(ms))<1e-6)ms=Math.round(ms);
  if(!Number.isInteger(ms)||ms>3600000)
    throw Error(where+'.think-time requires a duration in whole milliseconds, at most one hour');
  return ms;
}
