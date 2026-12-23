import {decisionsPerStep} from './decision-budget.js';
import {runtimeTools} from './runtime-tools.js';
import {runtimeAction} from './twin.js';
import {createHash} from 'node:crypto';
import {list,type Fields} from './project.js';
import {evaluateRuntime,RuntimeFailure,validateRuntimeOperation,type RuntimeOptions} from './runtime.js';
import type {createProvider,JourneyToolAccess} from './provider.js';
import type {launchBrowser} from './browser.js';

export type Evaluator=Pick<ReturnType<typeof createProvider>,'decide'> & {supportsVision?:boolean;remember?:boolean};
export interface RuntimeOperationBinding {operation:string;argumentsSha256?:string}
export function runtimeOperationBinding(operation:unknown,args?:unknown):RuntimeOperationBinding|undefined{
  if(operation===undefined)return;
  if(typeof operation!=='string')throw Error('Invalid runtime operation');
  // Validated operation arguments are single-key records. Keep their values local.
  const argumentsSha256=args===undefined?undefined:createHash('sha256').update(JSON.stringify(args)).digest('hex');
  return {operation,...(argumentsSha256&&{argumentsSha256})};
}

// Scoped to a reviewed revision. Never derive the broker identifier from a
// prompt, dynamic user input, label or iterator value. Generated operations and
// their validated, locally declared arguments are part of the reviewed identity.
export function runtimeNode(scenario:string,path:string,mode:string,executor='journey',operation?:unknown,args?:unknown){
  const binding=runtimeOperationBinding(operation,args);
  const identity=['miniperf-runtime-v1',scenario,path,mode];
  if(binding)identity.push(binding.operation);
  if(binding?.argumentsSha256)identity.push(binding.argumentsSha256);
  const key=JSON.stringify(identity);
  // Bind the type of evidence to the grant while preserving existing browser hashes.
  const prefix=executor==='http'?'mp-api-':'mp-';
  return {stepId:prefix+createHash('sha256').update(key).digest('hex'),mode,path};
}
export type RuntimeNode=ReturnType<typeof runtimeNode>;
export type LiveReceipt=RuntimeNode & Parameters<NonNullable<RuntimeOptions['onReceipt']>>[0] & {
  scenario:string;userId?:number;iteration?:number;browser?:string;
  event?:'decision'|'terminal';visitId?:string;runId?:string;attempt?:number;loop?:number[];
  bodyCount?:number;skippedSlots?:string[];chargeStatus?:'unknown'|'unbilled'};
export type ReplayReceipt=LiveReceipt & {userId:number;iteration:number;browser:string};

export function checkRuntimeStep(ai:Fields,trustTools?:boolean){
  if(ai.allow!==undefined)throw Error('allow applies only to HTTP runtime act and type steps');
  checkStepTools(ai,trustTools);
}

/** The same rules for browser and HTTP steps. */
export function checkStepTools(ai:Fields,trustTools?:boolean){
  runtimeAction(ai,'AI step');
  validateRuntimeOperation(ai);
  if(ai.tools!==undefined) {
    if(runtimeTools(ai.tools).names.length&&!trustTools) throw Error('Runtime AI tools require --trust-tools');
  }
}

export function runtimeInstruction(ai:Fields){
  return [...list(ai.directives??[],'directives'),ai.instruction].join('\n');
}

// Required lookups run before the decision. Optional names are offered to the model.
export function stepTools(value:unknown,access:JourneyToolAccess|undefined){
  const {required,optional}=runtimeTools(value);
  // Tool calls happen while the decision is pending. Time them apart from inference.
  let toolMs=0;
  // A call still open when the step ends, or one that lost its outcome, may have applied.
  let open=0,lost=false;
  async function call(name:string,args:Record<string,unknown>){
    const start=performance.now();
    open++;
    try {return await access!.call(name,args);}
    catch(error){
      lost||=error instanceof Error&&error.name==='UncertainError';
      throw error;
    }
    finally {open--;toolMs+=performance.now()-start;}
  }
  const uncertain=()=>lost||open>0;
  /** The provider and deadline failures that hide a lost call all read as safe to retry. */
  function settle<T extends {outcome:string;reasonCode:string}>(receipt:T):T{
    return receipt.outcome==='operational_failure'&&uncertain()
      ?{...receipt,reasonCode:'RUNTIME_AI_ACTION_UNCERTAIN'}:receipt;
  }
  const model:JourneyToolAccess|undefined=access&&(!required.length||optional.length)?{
    names:[...required.length?optional:access.names],
    ...(access.describe&&{async describe(){
      const names=required.length?optional:access.names;
      return (await access.describe!()).filter(detail=>names.includes(detail.name as string));
    }}),
    async call(name,args){
      if(required.length&&!optional.includes(name))throw Error('AI tool access denied');
      return call(name,args);
    }
  }:undefined;
  async function lookups(signal:AbortSignal,check?:()=>void){
    if(!required.length)return;
    if(!access)throw Error('AI tool access denied');
    // The step grant caches each attempt, including failures, across wait decisions.
    const results=[];
    for(const item of required){
      signal.throwIfAborted();
      check?.();
      const result=await call(item.call,item.with??{});
      signal.throwIfAborted();
      check?.();
      results.push({name:item.call,result});
    }
    return results;
  }
  return {model,lookups,uncertain,settle,toolMs:()=>toolMs};
}

export async function runRuntimeStep(ai:Fields,input:unknown,active:Awaited<ReturnType<typeof launchBrowser>>,
  provider:Evaluator,signal:AbortSignal,access:JourneyToolAccess|undefined,options:RuntimeOptions){
  const instruction=runtimeInstruction(ai);
  const deadline=performance.now()+20000;
  const screens:string[][]=[];
  let asked=0;
  const tools=stepTools(ai.tools,access);
  let settleMs=0;
  let receipt:Parameters<NonNullable<RuntimeOptions['onReceipt']>>[0]|undefined;
  try {
    const result=await evaluateRuntime({...ai,instruction,input},active.page,async(prompt,evidence,stepSignal)=>{
    const lookups=await tools.lookups(stepSignal,options.checkSource);
    if(lookups)evidence={...evidence as object,lookups};
    // Each question is a new conversation. What the screens before a scroll showed goes along. A managed broker does not take it.
    const {elements=[]}=evidence as {elements?:{name:string}[]};
    if(provider.remember&&screens.length)evidence={...evidence as object,earlier:screens.slice(-2)};
    if(provider.remember&&ai.action==='assert')evidence={...evidence as object,repliesLeft:Math.max(1,decisionsPerStep-asked)};
    asked++;
    const reply=await provider.decide(prompt,evidence,stepSignal,tools.model);
    // Only a scroll makes another screen of the same page. After a change of the page the old one says nothing.
    if((reply as {op?:unknown}|undefined)?.op==='scroll')screens.push([...new Set(elements.map(item=>item.name).filter(Boolean))]);
    else screens.length=0;
    return reply;
  },signal,{...options,onReceipt:value=>{receipt=value}});
    if((ai.action==='act'&&ai.runtimeOperation!=='wait')||ai.action==='type'){
      const start=performance.now();
      try {await active.markChanged(ai.action==='act'?'click':'type',deadline+(options.clock?.offMs??0)-performance.now());}
      finally {settleMs=performance.now()-start;}
    }
    return result;
  } catch(error) {
    if(error instanceof RuntimeFailure&&tools.uncertain())throw new RuntimeFailure('ACTION_UNCERTAIN');
    throw error;
  } finally {
    if(receipt){
      receipt=tools.settle(receipt);
      const toolMs=Math.min(Math.round(tools.toolMs()),receipt.aiMs);
      options.onReceipt?.({...receipt,aiMs:receipt.aiMs-toolMs,toolMs,appMs:(receipt.appMs??0)+Math.round(settleMs)});
    }
  }
}

/** Evaluate one read-only control; caller must confirm its receipt before effects. */
export function runControlStep(instruction:string,labels:string[]|undefined,active:Awaited<ReturnType<typeof launchBrowser>>,provider:{decideControl:(instruction:string,evidence:unknown,signal:AbortSignal)=>Promise<unknown>},signal:AbortSignal,options:RuntimeOptions){
  return evaluateRuntime({action:'decide',instruction},active.page,provider.decideControl,signal,{...options,labels}) as Promise<boolean|string>;
}
