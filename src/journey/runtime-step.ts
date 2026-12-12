import {list,type Fields} from './project.js';
import {evaluateRuntime,type RuntimeOptions} from './runtime.js';
import type {createProvider,JourneyToolAccess} from './provider.js';
import type {launchBrowser} from './browser.js';

export type Evaluator=Pick<ReturnType<typeof createProvider>,'decide'> & {supportsVision?:boolean};
export type LiveReceipt=Parameters<NonNullable<RuntimeOptions['onReceipt']>>[0] & {scenario:string;path:string};

export function checkRuntimeStep(ai:Fields,trustTools?:boolean){
  if(!['act','assert','type','read'].includes(String(ai.action))) throw Error('Expected runtime action act, assert, type or read');
  if(ai.tools!==undefined) {
    if(!Array.isArray(ai.tools)||ai.tools.some(n=>typeof n!=='string')) throw Error('Expected a list of AI tools');
    if(ai.tools.length&&!trustTools) throw Error('Runtime AI tools require --trust-tools');
  }
}

export async function runRuntimeStep(ai:Fields,input:unknown,active:Awaited<ReturnType<typeof launchBrowser>>,
  provider:Evaluator,signal:AbortSignal,access:JourneyToolAccess|undefined,options:RuntimeOptions){
  const instruction=[...list(ai.directives??[],'directives'),ai.instruction].join('\n');
  const deadline=performance.now()+20000;
  const result=await evaluateRuntime({...ai,instruction,input},active.page,
    (prompt,evidence,stepSignal)=>provider.decide(prompt,evidence,stepSignal,access),signal,options);
  if(ai.action==='act'||ai.action==='type')await active.markChanged(ai.action==='act'?'click':'type',deadline-performance.now());
  return result;
}
