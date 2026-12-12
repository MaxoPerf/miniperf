import {createHash} from 'node:crypto';
import {list,type Fields} from './project.js';
import {evaluateRuntime,type RuntimeOptions} from './runtime.js';
import type {createProvider,JourneyToolAccess} from './provider.js';
import type {launchBrowser} from './browser.js';

export type Evaluator=Pick<ReturnType<typeof createProvider>,'decide'> & {supportsVision?:boolean};
// Scoped to a reviewed revision. Never derive the broker identifier from a
// prompt, user input, label, iterator value or generated action offset.
export function runtimeNode(scenario:string,path:string,mode:string){
  const key=JSON.stringify(['miniperf-runtime-v1',scenario,path,mode]);
  return {stepId:'mp-'+createHash('sha256').update(key).digest('hex'),mode,path};
}
export type RuntimeNode=ReturnType<typeof runtimeNode>;
export type LiveReceipt=RuntimeNode & Parameters<NonNullable<RuntimeOptions['onReceipt']>>[0] & {scenario:string};
export type ReplayReceipt=LiveReceipt & {userId:number;iteration:number;browser:string};

export function checkRuntimeStep(ai:Fields,trustTools?:boolean){
  if(typeof ai.action!=='string'||!['act','assert','type','read'].includes(ai.action)) throw Error('Expected runtime action act, assert, type or read');
  if(ai.tools!==undefined) {
    if(!Array.isArray(ai.tools)||ai.tools.some(n=>typeof n!=='string')) throw Error('Expected a list of AI tools');
    if(ai.tools.length&&!trustTools) throw Error('Runtime AI tools require --trust-tools');
  }
}

export function runtimeInstruction(ai:Fields){
  return [...list(ai.directives??[],'directives'),ai.instruction].join('\n');
}

export async function runRuntimeStep(ai:Fields,input:unknown,active:Awaited<ReturnType<typeof launchBrowser>>,
  provider:Evaluator,signal:AbortSignal,access:JourneyToolAccess|undefined,options:RuntimeOptions){
  const instruction=runtimeInstruction(ai);
  const deadline=performance.now()+20000;
  const result=await evaluateRuntime({...ai,instruction,input},active.page,
    (prompt,evidence,stepSignal)=>provider.decide(prompt,evidence,stepSignal,access),signal,options);
  if(ai.action==='act'||ai.action==='type')await active.markChanged(ai.action==='act'?'click':'type',deadline-performance.now());
  return result;
}
