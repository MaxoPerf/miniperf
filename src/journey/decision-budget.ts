import {csvWindow} from './data-loop.js';
import type {Project} from './project.js';

/** One observation can lead to another after a wait or scroll. */
export const decisionsPerStep=3;
export const decisionsPerRun=30;

type Count=number|null;
function safe(value:number):Count {
  return Number.isSafeInteger(value)&&value>=0?value:null;
}
function multiply(value:Count,n:Count):Count {
  if(value===0||n===0) return 0;
  return value===null||n===null?null:safe(value*n);
}

/** Work from expanded flow steps, so every call has its own effective mode. */
export function estimateRuntime(plan:Project['plans'][number]){
  function count(steps:unknown[]):Count {
    let total=0;
    for(const step of steps){
      const row=step as Record<string,unknown>;
      let value:Count=0;
      if(row.if!==undefined){
        const left=count(row.then as unknown[]),right=count((row.else??[]) as unknown[]);
        value=left===null||right===null?null:Math.max(left,right);
      }else if(row.repeat!==undefined||row['for-each']!==undefined){
        const items=row['for-each'];
        const times=Array.isArray(items)?items.length:typeof row.repeat==='number'?safe(row.repeat):csvWindow(items,plan.loopFiles)?.count??null;
        value=multiply(count((row.steps??row.do) as unknown[]),times);
      }else if(row.transaction!==undefined){
        value=count(row.steps as unknown[]);
      }else if(row.ai!==undefined){
        const ai=row.ai as {mode?:string};
        value=(ai.mode??row.mode)==='runtime'?1:0;
      }
      if(value===null||!Number.isSafeInteger(total+value)) return null;
      total+=value;
    }
    return total;
  }
  const perIteration=count(plan.steps);
  const initialDecisions=multiply(multiply(perIteration,plan.concurrency*plan.browsers.length),plan.pacing.iterations);
  const limit=plan.executor==='http'?1:decisionsPerStep;
  const sampling=(plan.scenario.runtimeAi as {sampling?:{strategy:string;users?:number;iterationsEvery?:number}}|undefined)?.sampling;
  // Only a sampled scenario gains the field, so every other estimate keeps its shape.
  const vus=plan.concurrency*plan.browsers.length,iterations=plan.pacing.iterations;
  const sampled=sampling&&{sampledDecisions:multiply(perIteration,sampling.strategy==='cohort'
    ?multiply(Math.min(sampling.users??1,vus),iterations)
    :multiply(vus,iterations===null?null:Math.ceil(iterations/(sampling.iterationsEvery??1))))};
  return {perIteration,initialDecisions,decisionsPerStep:limit,peakDemand:multiply(initialDecisions,limit),...sampled};
}

/** One run's decision accounting from the receipts, for the result envelope. Cost is not reported by receipts. */
export function aiAccount(budget:{remaining:number},limit=budget.remaining,counter?:ReturnType<typeof budgetCounter>){
  let count=0,sampled=0,sampledOut=0,latency=0;
  const outcomes:Record<string,number>={};
  return {
    add(r:{outcome:string;reasonCode?:string;decisions:number;aiMs:number;costUsd?:number}){
      count++;counter?.addCost(r.costUsd);
      if(r.reasonCode==='RUNTIME_AI_SAMPLED_OUT')sampledOut++;else sampled++;
      latency+=r.aiMs;
      outcomes[r.outcome]=(outcomes[r.outcome]??0)+1;
    },
    summary(){
      return {aiDecisions:{count,sampled,sampledOut,latency,cost:counter?.cost??0,outcomes},
        budget:{limit,spent:limit-budget.remaining,exhausted:(counter?.exhausted.exhausted)??budget.remaining<1,
          ...(counter?.exhausted.reason&&{reason:counter.exhausted.reason})}};
    }
  };
}

export function runtimeDemand(estimates:ReturnType<typeof estimateRuntime>[]){
  function total(field:'initialDecisions'|'peakDemand'){
    let sum=0;
    for(const entry of estimates){
      const value=entry[field];
      if(value===null||!Number.isSafeInteger(sum+value)) return null;
      sum+=value;
    }
    return sum;
  }
  return {initialDecisions:total('initialDecisions'),peakDemand:total('peakDemand')};
}

export function sharedBudget(estimates:ReturnType<typeof estimateRuntime>[]){
  const {initialDecisions:initial,peakDemand:peak}=runtimeDemand(estimates);
  const status=initial!==null&&initial>decisionsPerRun?'initial-demand-over-limit'
    :peak===null?'unknown':peak>decisionsPerRun?'follow-ups-may-exceed-limit':'within-limit';
  return {decisionsPerRun,status,maxDecisions:Math.min(peak??decisionsPerRun,decisionsPerRun)};
}

/** The time limit of one decision. Caller hooks run off the clock: their time
 * counts neither toward the limit nor as inference, and their errors are kept
 * so they aren't reported as provider failures. */
export function decisionClock(){
  const limit=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined,end=Infinity,offMs=0,failure:{error:unknown}|undefined;
  function arm(ms:number){
    end=performance.now()+ms;
    timer=setTimeout(()=>limit.abort(new DOMException('Decision time limit exceeded','TimeoutError')),ms);
  }
  return {
    start(ms:number){arm(ms);return limit.signal;},
    stop(){clearTimeout(timer);timer=undefined;},
    remaining:()=>end-performance.now(),
    get offMs(){return offMs;},
    get failure(){return failure;},
    async off<T>(work:()=>Promise<T>|T):Promise<T>{
      const began=performance.now(),running=timer!==undefined&&!limit.signal.aborted;
      clearTimeout(timer);
      try {return await work();}
      catch(error){failure={error};throw error;}
      finally {
        const spent=performance.now()-began;
        offMs+=spent;
        if(running)arm(end-began);
      }
    }
  };
}
export type DecisionClock=ReturnType<typeof decisionClock>;

/** One warning when a load run executes runtime AI steps for more than the threshold of users. */
export function runtimeAiMessage(users:number,steps:number,unknown=false,env:NodeJS.ProcessEnv=process.env){
  const raw=Number(env.MINIPERF_RUNTIME_AI_WARN_USERS);
  const limit=env.MINIPERF_RUNTIME_AI_WARN_USERS?.trim()&&Number.isSafeInteger(raw)&&raw>=0?raw:10;
  if(users<=limit||!steps&&!unknown)return;
  const one=steps===1&&!unknown;
  return 'Warning: '+(unknown?'runtime AI steps (some in loops of unknown size) run':steps+' runtime AI step'+(one?' runs':'s run'))+
    ' for each of '+users+' users and will slow the test and add provider load. Move '+(one?'it':'them')+
    ' to a compiled step: write the check as a normal sentence (ai: "...") or an explicit assert/request, run miniperf compile, then replay with --frozen.';
}

export function runtimeAiWarning(plans:Parameters<typeof estimateRuntime>[0][]){
  let steps=0,unknown=false;
  for(const plan of plans){
    const n=estimateRuntime(plan).perIteration;
    if(n===null)unknown=true;else steps+=n;
  }
  return runtimeAiMessage(plans.reduce((n,p)=>n+p.concurrency*p.browsers.length,0),steps,unknown);
}

/** Hard run budget over the bridge's own call counter (so `max_decisions` is never a second counter),
 * plus an optional cost cap. A provider that reports no cost leaves the cap unset, said once. */
export function budgetCounter(calls:{remaining:number},maxCostUsd?:number,warn?:(message:string)=>void){
  let cost=0,costOver=false,warned=false;
  return {
    addCost(usd:number|undefined){
      if(maxCostUsd===undefined)return;
      if(usd===undefined||!Number.isFinite(usd)){
        if(!warned)warn?.('Runtime AI provider reports no cost; max_cost_usd is not enforced.');
        warned=true;return;
      }
      cost+=usd;
      if(cost>=maxCostUsd)costOver=true;
    },
    get cost(){return cost;},
    /** Why the run must stop, if it must. */
    get exhausted():{exhausted:boolean;reason?:'max_cost_usd'|'max_decisions'}{
      return costOver?{exhausted:true,reason:'max_cost_usd'}:calls.remaining<1?{exhausted:true,reason:'max_decisions'}:{exhausted:false};
    },
  };
}
