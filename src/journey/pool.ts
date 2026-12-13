import type {NativeControlRegistration} from '@maxoperf/miniperf-sdk';
import type {createPacer} from './pacing.js';

type Pacer=ReturnType<typeof createPacer>;
type Session={retire:AbortController; active:boolean};
type Start=(slot:number,first:boolean,retire:AbortSignal,started:()=>void)=>Promise<void>;

/** Each reserved slot owns at most one session, including teardown. A retire
 * signal only affects admissions. A replacement always gets new user state. */
export function journeyPool(pacer:Pacer, order:number[], initial:number, start:Start) {
  const sessions=new Map<number,Session>();
  const used=new Set<number>();
  const listeners=new Set<()=>void>();
  const {signal,deadline}=pacer;
  let target=initial,closed=false,active=0,draining=0;
  function retire(session:Session){
    if(session.retire.signal.aborted)return;
    draining++;
    session.retire.abort();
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
      remove(slot,session);
      if(!session.retire.signal.aborted||performance.now()>=deadline)close();
      else if(!closed&&slotWanted(slot))launch(slot);
      notify();
    },cause=>{
      error??=cause??Error('Journey session failed');
      remove(slot,session);
      close();
      notify();
    });
  }
  const rank=new Map(order.map((slot,i)=>[slot,i]));
  const slotWanted=(slot:number)=>rank.get(slot)!<target;
  function resize(value:number){
    target=value;
    for(const [slot,session] of sessions)if(!slotWanted(slot))retire(session);
    for(let i=0;i<target;i++)if(!sessions.has(order[i]))launch(order[i]);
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
      // A receipt timeout ends observation, never interrupts a held request.
      return new Promise(resolve=>{
        const observe=()=>{
          const observed=snapshot();
          const applied=!closed&&observed.active===value&&!observed.draining&&sessions.size===value;
          if(!applied&&!closed&&!request.aborted)return;
          listeners.delete(observe);
          request.removeEventListener('abort',observe);
          resolve(applied?{status:'applied',observed}:{status:'partial',reason:'Resize not confirmed',observed});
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
