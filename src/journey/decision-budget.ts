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
  return {perIteration,initialDecisions,decisionsPerStep:limit,peakDemand:multiply(initialDecisions,limit)};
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
