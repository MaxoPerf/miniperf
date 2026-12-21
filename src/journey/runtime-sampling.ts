import {createHash} from 'node:crypto';

/** The scenario's `runtimeAi` block (schema 1.27.0). */
export interface RuntimeAiPolicy {
  sampling?:{strategy:'cohort'|'iterationsEvery';users?:number;iterationsEvery?:number};
  budget?:{max_decisions?:number;max_cost_usd?:number;stop_on_exhaust?:'hard'};
  compile_majority?:boolean;
}
export type Verdict={outcome:'passed'|'assertion_failed';reasonCode:string};

/** Cohort: the first `users` VUs decide. iterationsEvery: every Nth iteration decides. */
export function isSampled(sampling:NonNullable<RuntimeAiPolicy['sampling']>,vu:number,iteration:number){
  return sampling.strategy==='cohort'?vu<=(sampling.users??1):iteration%(sampling.iterationsEvery??1)===0;
}

/** N=2 needs unanimity, N>=3 a strict majority of the N sampled decisions per input. */
export function majorityVote(n=2){
  const need=Math.max(2,n);
  const votes=new Map<string,Verdict[]>();
  return {
    need,
    record(key:string,verdict:Verdict):{state:'pending'}|{state:'promoted';verdict:Verdict}|{state:'disagreement';verdicts:Verdict[]}{
      const list=votes.get(key)??[];
      list.push(verdict);votes.set(key,list);
      if(list.length<need)return {state:'pending'};
      const passed=list.filter(v=>v.outcome==='passed').length,half=need/2;
      const win=passed>half?'passed':list.length-passed>half?'assertion_failed':undefined;
      const agreed=win&&list.find(v=>v.outcome===win);
      return agreed?{state:'promoted',verdict:agreed}:{state:'disagreement',verdicts:list};
    },
  };
}

/** Settled verdicts by evidence key, with callers waiting for the first promotion (Q1: block, never skip). */
export function promotions(){
  const settled=new Map<string,Verdict>(),waiters=new Map<string,((v:Verdict|undefined)=>void)[]>();
  return {
    get:(key:string)=>settled.get(key),
    set(key:string,verdict:Verdict){if(settled.size>=10000&&!settled.has(key))return;settled.set(key,verdict);for(const w of waiters.get(key)??[])w(verdict);waiters.delete(key);},
    /** Resolves undefined on a disagreement (via release), a timeout or an abort. */
    wait(key:string,ms:number,signal:AbortSignal):Promise<Verdict|undefined>{
      const have=settled.get(key);
      if(have)return Promise.resolve(have);
      return new Promise(resolve=>{
        const list=waiters.get(key)??[];waiters.set(key,list);
        const done=(v:Verdict|undefined)=>{
          clearTimeout(timer);signal.removeEventListener('abort',cancel);
          const at=list.indexOf(done);if(at>=0)list.splice(at,1);resolve(v);
        };
        const cancel=()=>done(undefined),timer=setTimeout(cancel,ms);
        list.push(done);signal.addEventListener('abort',cancel,{once:true});
      });
    },
    release(key:string){for(const w of waiters.get(key)??[])w(undefined);waiters.delete(key);},
    clear(){settled.clear();waiters.clear();},
  };
}

export const sampledOutReceipt={outcome:'skipped' as const,reasonCode:'RUNTIME_AI_SAMPLED_OUT' as const,decisions:0 as const,aiMs:0 as const};
export const evidenceKey=(...parts:(string|number|Buffer)[])=>
  createHash('sha256').update(JSON.stringify(parts.map(p=>typeof p==='string'||typeof p==='number'?p:p.toString('base64')))).digest('hex');

/** One gate for the browser path, mirroring the protocol bridge: sample, reuse, vote. Same receipts. */
export function runtimeGate(policy:RuntimeAiPolicy,warn?:(message:string)=>void){
  const vote=majorityVote(policy.sampling?.strategy==='cohort'?policy.sampling.users:2);
  const settled=promotions(),disagreements:{key:string;verdicts:Verdict[]}[]=[];
  return {
    disagreements,majority:policy.compile_majority===true,
    sampled:(vu:number,iteration:number)=>!policy.sampling||isSampled(policy.sampling,vu,iteration),
    known:(key:string)=>settled.get(key),
    wait:settled.wait,clear:settled.clear,
    /** Record a settled decision; with compile_majority only an agreed one is reused. */
    settle(key:string,verdict:Verdict,sampled:boolean){
      if(!policy.compile_majority){settled.set(key,verdict);return;}
      if(!sampled)return;
      const result=vote.record(key,verdict);
      if(result.state==='promoted')settled.set(key,result.verdict);
      else if(result.state==='disagreement'){
        disagreements.push({key,verdicts:result.verdicts});
        warn?.('Sampled runtime AI decisions disagree; no decision is reused for this input.');
        settled.release(key);
      }
    },
  };
}
export type RuntimeGate=ReturnType<typeof runtimeGate>;
