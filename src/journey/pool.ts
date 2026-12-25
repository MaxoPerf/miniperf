import type {NativeControlRegistration} from '@maxoperf/miniperf-sdk';
import type {createPacer} from './pacing.js';

type Pacer=ReturnType<typeof createPacer>;
type Session={retire:AbortController; active:boolean};
type Start=(slot:number,first:boolean,retire:AbortSignal,started:()=>void)=>Promise<void>;

/** Each reserved slot owns at most one session, including teardown. A retire
 * signal stops admissions. A 'resize' reason also starts the user's drain grace.
 * A replacement always gets new user state. A failed session costs only its own
 * slot, as in a fixed journey: run() rejects when the pool finishes. A pool that a command took to zero
 * stays open until its deadline, so that a later command can give it users again. */
export function journeyPool(pacer:Pacer, order:number[], initial:number, start:Start) {
  const sessions=new Map<number,Session>();
  const used=new Set<number>();
  const lost=new Set<number>();
  // A user that ended on its own, for example at the end of its data. It is not restarted and costs the others nothing.
  const ended=new Set<number>();
  const listeners=new Set<()=>void>();
  const {signal,deadline}=pacer;
  let target=initial,closed=false,active=0,draining=0;
  function retire(session:Session,reason?:'resize'){
    if(session.retire.signal.aborted)return;
    draining++;
    session.retire.abort(reason);
  }
  function remove(slot:number,session:Session){
    if(session.active)active--;
    if(session.retire.signal.aborted)draining--;
    sessions.delete(slot);
  }
  let error:unknown;
  let timer:ReturnType<typeof setTimeout>;
  let done!:()=>void;
  const finished=new Promise<void>(resolve=>{done=resolve;});
  function notify(){
    for(const listener of [...listeners])listener();
    if(closed&&!sessions.size)done();
  }
  function close(){
    if(closed)return;
    closed=true;
    clearTimeout(timer);
    signal.removeEventListener('abort',close);
    for(const session of sessions.values())retire(session);
    notify();
  }
  function expire(){
    const remaining=deadline-performance.now();
    if(remaining<=0)close();
    else timer=setTimeout(expire,Math.min(2147483647,Math.ceil(remaining)));
  }
  function launch(slot:number){
    const session={retire:new AbortController(),active:false};
    sessions.set(slot,session);
    const first=!used.has(slot);
    used.add(slot);
    void start(slot,first,session.retire.signal,()=>{
      active++;
      session.active=true;
      notify();
    }).then(()=>{
      const retired=session.retire.signal.aborted;
      remove(slot,session);
      if(performance.now()>=deadline)close();
      else if(!retired)ended.add(slot);
      else if(!closed&&wanted.has(slot))launch(slot);
      if(!sessions.size&&!closed&&target>0)close();
      notify();
    },cause=>{
      error??=cause??Error('Journey session failed');
      lost.add(slot);
      remove(slot,session);
      if(!sessions.size&&target>0)close();
      notify();
    });
  }
  // A resize fills its target from reserved slots that have not failed. A failure alone starts nothing.
  let wanted=new Set<number>();
  function resize(value:number){
    target=value;
    wanted=new Set(order.filter(slot=>!lost.has(slot)&&!ended.has(slot)).slice(0,target));
    for(const [slot,session] of sessions)if(!wanted.has(slot))retire(session,'resize');
    for(const slot of wanted)if(!sessions.has(slot))launch(slot);
    if(target>0&&!sessions.size)close();
    notify();
  }
  const snapshot=()=>({...pacer.snapshot(),target,active,draining,
    'vus-max':order.length,complete:closed&&!sessions.size});
  const control:NativeControlRegistration={
    capabilities:[...pacer.control.capabilities,{kind:'concurrency',unit:'virtual-users'}],
    snapshot,
    async apply(command,request){
      const reject=(reason:string)=>({status:'rejected' as const,reason,observed:snapshot()});
      if(closed||request.aborted||signal.aborted||performance.now()>=deadline)return reject('Admission closed');
      if(command.kind!=='concurrency'){
        const receipt=await pacer.control.apply(command,request);
        return {...receipt,observed:snapshot()};
      }
      const value=command.target;
      if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>order.length)
        return reject('Target exceeds the reserved journey slots');
      if(pacer.snapshot().paused&&value>target)return reject('Resume the journey before growing');
      resize(value);
      const chosen=[...wanted];
      // A receipt timeout ends observation, never interrupts a held request.
      return new Promise(resolve=>{
        const observe=()=>{
          const observed=snapshot();
          const alive=chosen.filter(slot=>!lost.has(slot)).length, running=chosen.filter(slot=>!lost.has(slot)&&!ended.has(slot)).length, failed=value-alive;
          // A user that still waits for its place on the ramp is present: the ramp starts it in time, a command never hurries it.
          const settled=!closed&&observed.active+(pacer.ramping?.()??0)===running&&!observed.draining&&sessions.size===running;
          if(!settled&&!closed&&!request.aborted)return;
          listeners.delete(observe);
          request.removeEventListener('abort',observe);
          resolve(settled&&!failed?{status:'applied',observed}:{status:'partial',observed,
            reason:failed?'Failed virtual users are not restarted':'Resize not confirmed'});
        };
        listeners.add(observe);
        request.addEventListener('abort',observe,{once:true});
        observe();
      });
    }
  };
  return {control,async run(){
    if(signal.aborted||performance.now()>=deadline)close();
    else {
      signal.addEventListener('abort',close,{once:true});
      expire();
      if(!closed)resize(initial);
    }
    await finished;
    if(error!==undefined)throw error;
  }};
}
