import {setImmediate as yieldTurn, setTimeout as sleep} from 'node:timers/promises';
import {durationMs as milliseconds} from '../plan.js';

export function parsePacing(row: Record<string,unknown>) {
  function time(key:string) {
    const value=row[key];
    if(value===undefined) return 0;
    let ms:number;
    try { ms=milliseconds(value); }
    catch { throw Error('Invalid duration for '+key); }
    if(value==='' || !Number.isFinite(ms) || ms>Number.MAX_SAFE_INTEGER || (ms===0 && key!=='ramp-up'))
      throw Error('Invalid duration for '+key);
    return ms;
  }
  if(row.duration!==undefined && row['hold-for']!==undefined)
    throw Error('Choose duration (total) or hold-for (after ramp-up)');
  const rampMs=time('ramp-up');
  const durationMs=row.duration!==undefined ? time('duration')
    : row['hold-for']!==undefined ? rampMs+time('hold-for') : null;
  if(durationMs!==null && (durationMs<rampMs || durationMs>Number.MAX_SAFE_INTEGER))
    throw Error('Invalid total duration for ramp-up');

  const {iterations,arrivalRate}=row;
  if(iterations!==undefined && (typeof iterations!=='number' || !Number.isSafeInteger(iterations) || iterations<1))
    throw Error('iterations must be a positive integer');
  if(arrivalRate!==undefined && (typeof arrivalRate!=='number' || !Number.isFinite(arrivalRate) ||
    arrivalRate<=0 || !Number.isFinite(1000/arrivalRate)))
    throw Error('arrivalRate must be a positive number of iterations per second');
  return {rampMs,durationMs,arrivalRate:arrivalRate??null,iterations:iterations??(durationMs===null?1:null)};
}

/** One pacer per plan. Only admission waits are timed, so a deadline never interrupts a step. */
export function createPacer(settings:ReturnType<typeof parsePacing>, users:number, signal:AbortSignal) {
  if(!Number.isSafeInteger(users) || users<1) throw Error('Expected positive number of users');
  const start=performance.now();
  const deadline=start+(settings.durationMs??Infinity);
  const interval=settings.arrivalRate===null ? 0 : 1000/settings.arrivalRate;
  const pending=new Set<number>();
  let next=start;
  let queue=Promise.resolve();

  async function waitUntil(at:number) {
    // Recheck the monotonic clock after early wake-ups. Node wraps delays above 2^31-1.
    for(let left=at-performance.now();left>0;left=at-performance.now())
      await sleep(Math.min(2147483647,Math.ceil(left)),undefined,{signal});
    signal.throwIfAborted();
  }

  async function takeSlot() {
    signal.throwIfAborted();
    if(performance.now()>=deadline) return false;
    await waitUntil(Math.min(next,deadline));
    signal.throwIfAborted();
    const now=performance.now();
    if(now>=deadline) return false;
    // Allow at most one millisecond of timer jitter, never bank slots from idle periods.
    next=Math.max(next,now-1)+interval;
    return true;
  }

  async function admit(userIndex:number,iteration:number):Promise<boolean> {
    signal.throwIfAborted();
    if(!Number.isSafeInteger(userIndex) || userIndex<0 || userIndex>=users) throw Error('Invalid user index');
    if(!Number.isSafeInteger(iteration) || iteration<1) throw Error('Invalid iteration');
    if(settings.iterations!==null && iteration>settings.iterations) return false;
    if(performance.now()>=deadline) return false;
    if(pending.has(userIndex)) throw Error('Admission already pending for user '+userIndex);
    pending.add(userIndex);
    try {
      if(iteration===1 && settings.rampMs && userIndex)
        await waitUntil(start+settings.rampMs*userIndex/users);
      // A journey of synchronous steps must still let timers and cancellation run.
      if(iteration%256===0) await yieldTurn(undefined,{signal});
      signal.throwIfAborted();
      if(performance.now()>=deadline) return false;
      if(!interval) return true;
      // Queue only eligible users and only on demand. No producer runs ahead of slow workers.
      const admission=queue.then(takeSlot);
      queue=admission.then(()=>{},()=>{});
      return await admission;
    } finally {pending.delete(userIndex);}
  }
  return {admit};
}
