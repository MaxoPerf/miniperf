import {runtimeTools} from './runtime-tools.js';
import {runtimeAction} from './twin.js';
import {createHash} from 'node:crypto';
import {list,type Fields} from './project.js';
import {evaluateRuntime,type RuntimeOptions} from './runtime.js';
import type {createProvider,JourneyToolAccess} from './provider.js';
import type {launchBrowser} from './browser.js';

export type Evaluator=Pick<ReturnType<typeof createProvider>,'decide'> & {supportsVision?:boolean};
// Scoped to a reviewed revision. Never derive the broker identifier from a
// prompt, user input, label, iterator value or generated action offset.
export function runtimeNode(scenario:string,path:string,mode:string,executor='journey'){
  const key=JSON.stringify(['miniperf-runtime-v1',scenario,path,mode]);
  // Bind the type of evidence to the grant while preserving existing browser hashes.
  const prefix=executor==='http'?'mp-api-':'mp-';
  return {stepId:prefix+createHash('sha256').update(key).digest('hex'),mode,path};
}
export type RuntimeNode=ReturnType<typeof runtimeNode>;
export type LiveReceipt=RuntimeNode & Parameters<NonNullable<RuntimeOptions['onReceipt']>>[0] & {scenario:string};
export type ReplayReceipt=LiveReceipt & {userId:number;iteration:number;browser:string};

export function checkRuntimeStep(ai:Fields,trustTools?:boolean){
  runtimeAction(ai,'AI step');
  if(ai.tools!==undefined) {
    if(runtimeTools(ai.tools).names.length&&!trustTools) throw Error('Runtime AI tools require --trust-tools');
  }
}

export function runtimeInstruction(ai:Fields){
  return [...list(ai.directives??[],'directives'),ai.instruction].join('\n');
}

export async function runRuntimeStep(ai:Fields,input:unknown,active:Awaited<ReturnType<typeof launchBrowser>>,
  provider:Evaluator,signal:AbortSignal,access:JourneyToolAccess|undefined,options:RuntimeOptions){
  const instruction=runtimeInstruction(ai);
  const deadline=performance.now()+20000;
  const {required,optional}=runtimeTools(ai.tools);
  const modelAccess:JourneyToolAccess|undefined=!required.length?access:optional.length?{
    names:[...optional],
    async call(name,args){
      if(!access||!optional.includes(name))throw Error('AI tool access denied');
      return access.call(name,args);
    }
  }:undefined;
  const result=await evaluateRuntime({...ai,instruction,input},active.page,async(prompt,evidence,stepSignal)=>{
    if(required.length){
      if(!access)throw Error('AI tool access denied');
      // The step grant caches each attempt, including failures, across wait decisions.
      const lookups=[];
      for(const item of required){
        stepSignal.throwIfAborted();
        options.checkSource?.();
        const result=await access.call(item.call,item.with??{});
        stepSignal.throwIfAborted();
        options.checkSource?.();
        lookups.push({name:item.call,result});
      }
      evidence={...evidence as object,lookups};
    }
    return provider.decide(prompt,evidence,stepSignal,modelAccess);
  },signal,options);
  if(ai.action==='act'||ai.action==='type')await active.markChanged(ai.action==='act'?'click':'type',deadline-performance.now());
  return result;
}
