import {csvWindow} from './data-loop.js';
import type {Project} from './project.js';
import {childSlots,controlNode,preparedControl,projectedControl,type ControlNode} from './control.js';
import {localPredicate} from './predicate.js';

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
type DemandPlan=Pick<Project['plans'][number],'steps'|'controls'|'loopFiles'|'concurrency'|'executor'>&Partial<Pick<Project['plans'][number],'scenario'>> &
    {browsers:readonly string[];pacing:{iterations:number|null}};

export function deterministicLoopBound(row:Record<string,unknown>,files:DemandPlan['loopFiles']):Count {
  const items=row['for-each'];
  return Array.isArray(items)?items.length:typeof row.repeat==='number'?safe(row.repeat):csvWindow(items,files)?.count??null;
}

// Before compilation, estimate Auto conservatively unless the lock or the
// local translator supplies a deterministic rule. Never execute a projection.
export function billableControl(row:Record<string,unknown>,control:ControlNode,executor:string){
  const binding=preparedControl(row)??projectedControl(row);
  if(binding)return binding.mode==='runtime';
  if(control.mode==='compiled'||control.mode==='compile-on-run')return false;
  if(control.mode!=='auto')return true;
  return !localPredicate({domain:executor==='http'?'http':'browser',mode:'auto',
    question:control.question,guidance:control.guidance??[],labels:control.labels,signal:new AbortController().signal});
}

type Weight=(row:Record<string,unknown>,cost:number,control?:ControlNode)=>number;
function estimate(plan:DemandPlan,weight:Weight,reviewed=false){
  let hasControls=false;
  function count(steps:unknown[],peak=false):Count {
    let total=0;
    for(const step of steps){
      const row=step as Record<string,unknown>;
      let value:Count=0;
      const control=controlNode(row,'step');
      if(control){
        const costs=childSlots(row).map(slot=>count(slot.steps,peak));
        if(costs.some(n=>n===null)) return null;
        const child=(control.kind==='if'||control.kind==='switch')?Math.max(0,...costs as number[]):costs.reduce<number>((a,n)=>a+(n??0),0);
        const decision=weight(row,1,control);
        if(decision&&plan.controls?.length)hasControls=true;
        value=control.kind==='while'||control.kind==='until'?multiply(control.maxAttempts!,safe(decision+child)):
          control.kind==='waitFor'?multiply(decision,control.maxAttempts!):safe(decision+child);
      }else if(row.if!==undefined){
        const left=count(row.then as unknown[],peak),right=count((row.else??[]) as unknown[],peak);
        value=left===null||right===null?null:Math.max(left,right);
      }else if(row.repeat!==undefined||row['for-each']!==undefined){
        const times=deterministicLoopBound(row,plan.loopFiles);
        value=multiply(count((row.steps??row.do) as unknown[],peak),times);
      }else if(row.transaction!==undefined){
        value=count(row.steps as unknown[],peak);
      }else if(row.ai!==undefined){
        const ai=row.ai as {mode?:string};
        value=reviewed||(ai.mode??row.mode)==='runtime'?weight(row,peak&&plan.executor!=='http'?decisionsPerStep:1):0;
      }
      if(value===null||!Number.isSafeInteger(total+value)) return null;
      total+=value;
    }
    return total;
  }
  const perIteration=count(plan.steps);
  const initialDecisions=multiply(multiply(perIteration,plan.concurrency*plan.browsers.length),plan.pacing.iterations);
  const limit=plan.executor==='http'?1:decisionsPerStep;
  const peakPerIteration=count(plan.steps,true);
  const peakDemand=multiply(multiply(peakPerIteration,plan.concurrency*plan.browsers.length),plan.pacing.iterations);
  const sampling=(plan.scenario?.runtimeAi as {sampling?:{strategy:string;users?:number;iterationsEvery?:number}}|undefined)?.sampling;
  // Only a sampled scenario gains the field, so every other estimate keeps its shape.
  const vus=plan.concurrency*plan.browsers.length,iterations=plan.pacing.iterations;
  const sampled=sampling&&{sampledDecisions:multiply(perIteration,sampling.strategy==='cohort'
    ?multiply(Math.min(sampling.users??1,vus),iterations)
    :multiply(vus,iterations===null?null:Math.ceil(iterations/(sampling.iterationsEvery??1))))};
  return {perIteration,initialDecisions,decisionsPerStep:limit,peakDemand,...(hasControls?{hasControls:true}:{}),...sampled};
}

export function estimateRuntime(plan:DemandPlan){return estimate(plan,(_,cost)=>cost);}

/** Billable demand excludes host-validated deterministic controls; structural admission remains separate. */
export function estimateBillable(plan:DemandPlan){
  return estimate(plan,(row,cost,control)=>control&&!billableControl(row,control,plan.executor)?0:cost);
}

export function estimateRequests(plan:DemandPlan){
  return estimate(plan,(row,cost,control)=>{
    if(control&&!billableControl(row,control,plan.executor))return 0;
    const tools=(row.ai as {tools?:unknown}|undefined)?.tools;
    // Required lookups are supplied with the initial prompt. Only optional
    // tools offered to the model can trigger four more inference turns.
    return Array.isArray(tools)&&tools.some(tool=>typeof tool==='string')?cost*5:cost;
  });
}

/** On an admission failure only, locate the first authored decision that
 * crosses the remaining budget. Use the same branch and loop algebra for
 * each prefix as the normal estimate. */
export function excessDecisionPath(plan:DemandPlan,remaining:number){
  const indices=new Map<object,number>();
  const paths:string[]=[];
  function collect(steps:unknown[],base:string){
    steps.forEach((value,i)=>{
      const row=value as Record<string,unknown>,path=base+'['+i+']';
      if(controlNode(row,path)||row.ai!==undefined){
        indices.set(row,paths.length);
        paths.push(path);
      }
      for(const slot of childSlots(row))collect(slot.steps,path+'.'+slot.key);
    });
  }
  collect(plan.steps,'steps');
  let low=0,high=paths.length-1;
  while(low<high){
    const mid=Math.floor((low+high)/2);
    const {peakDemand}=estimate(plan,(row,cost)=>indices.get(row)!<=mid?cost:0);
    if(peakDemand===null||peakDemand>remaining)high=mid;
    else low=mid+1;
  }
  return paths[low];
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
    const n=estimateBillable(plan).perIteration;
    if(n===null)unknown=true;else steps+=n;
  }
  return runtimeAiMessage(plans.reduce((n,p)=>n+p.concurrency*p.browsers.length,0),steps,unknown);
}

// Apply the same branch, repeat, polling and browser follow-up bounds as
// admission. A live owner is identified by its expanded path, never by prompt.
export function reviewedDemand(plan:DemandPlan & {name:string},live:ReadonlySet<string>){
  const paths=new Map<object,string>();
  function visit(steps:unknown[],base:string){
    steps.forEach((value,i)=>{
      const row=value as Record<string,unknown>,path=base+'['+i+']';
      const owner=plan.name+'.'+path;
      if(live.has(owner))paths.set(row,owner);
      for(const slot of childSlots(row))visit(slot.steps,path+'.'+slot.key);
    });
  }
  visit(plan.steps,'steps');
  if(!paths.size)return {maxDecisions:0,owners:[]};
  const bound=(owner?:string)=>{
    const {peakDemand}=estimate(plan,(row,cost)=>paths.has(row)&&(!owner||paths.get(row)===owner)?cost:0,true);
    if(peakDemand===null||peakDemand<1||peakDemand>decisionsPerRun)
      throw Error('Review requires a finite live decision bound within the run limit');
    return peakDemand;
  };
  return {maxDecisions:bound(),owners:[...paths.values()].map(owner=>({owner,maxDecisions:bound(owner)}))};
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
