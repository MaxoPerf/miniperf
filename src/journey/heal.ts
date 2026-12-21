import type {HealConfig} from './flows.js';

export type HealEvent={
  detectedAt:string;
  from:unknown;
  to:unknown;
  confidence:number;
  reason:string;
  /** semantic_locator is deterministic; narrow_llm and full_agent are ai. */
  axis:'deterministic'|'ai';
  /** 1-based rung attempt count for this step invocation. */
  attempt:number;
};
export interface HealPolicy {aiFallback?:boolean;heal?:HealConfig|'forbidden';frozen?:boolean;/** Names the step in a frozen refusal. */step?:string}
/** A rung either names the element to act on, or has already performed the action through the runtime decision loop. */
export type Rung<T>=(attempt:number)=>Promise<{element?:T;performed?:boolean;to:unknown;confidence:number;reason:string}|undefined>;
export interface Ladder<T> {
  /** The authored locators. The first is the intent; the rest are semantic alternatives. */
  targets:unknown[];
  /** Rungs 1-2: the first ready pinned locator and its position, or undefined once all are exhausted. */
  pinned():Promise<{element:T;index:number}|undefined>;
  /** Rungs 3-4. The caller owns the decision budget and the no-replay-after-uncertain rule; a thrown error propagates. */
  narrow?:Rung<T>;
  full?:Rung<T>;
}
export interface FallbackContext {
  isAssert:boolean;
  fail:(message:string)=>Error;
  onHeal?:(event:HealEvent)=>void;
}

/**
 * intent -> semantic_locator -> narrow_llm -> full_agent. Stops at the first rung that resolves
 * and reports every resolution past rung 1 as a HealEvent.
 */
export async function resolveWithFallback<T>(ladder:Ladder<T>,policy:HealPolicy,ctx:FallbackContext):Promise<{element?:T;performed?:boolean;heal?:HealEvent}> {
  if(ctx.isAssert)throw ctx.fail('assert steps never heal or escalate');
  const emit=(event:Omit<HealEvent,'detectedAt'>)=>{
    const heal={detectedAt:new Date().toISOString(),...event};
    ctx.onHeal?.(heal);
    return heal;
  };
  const found=await ladder.pinned();
  if(found&&found.index===0)return {element:found.element};
  if(found){
    if(policy.heal==='forbidden')throw ctx.fail('heal forbidden: first locator no longer resolves');
    return {element:found.element,heal:emit({from:ladder.targets[0],to:ladder.targets[found.index],confidence:1,
      reason:'pinned locator '+(found.index+1)+' replaced the first',axis:'deterministic',attempt:1})};
  }
  const config=policy.heal;
  const allowed=policy.aiFallback!==false&&!policy.frozen&&config!=='forbidden';
  if(allowed&&config!==undefined){
    let attempt=0;
    for(const rung of [ladder.narrow,ladder.full]){
      if(!rung||attempt>=config.maxAttempts)continue;
      attempt++;
      const answer=await rung(attempt);
      if(answer&&answer.confidence>=config.confidence)
        return {element:answer.element,performed:answer.performed,heal:emit({from:ladder.targets[0],to:answer.to,confidence:answer.confidence,
          reason:answer.reason,axis:'ai',attempt})};
    }
  }
  // A frozen step wins over the other reasons: it never spends AI, whatever ai_fallback or heal say.
  if(policy.frozen)throw ctx.fail('missing actionable target (frozen): '+(policy.step?'step "'+policy.step+'"':'this step')+
    ' is frozen (mode: frozen or --frozen), so only its pinned locators were tried and no AI heal ran. Repair the locator and recompile, or remove mode: frozen.');
  throw ctx.fail('missing actionable target'+(policy.aiFallback===false?' (ai_fallback forbidden)':config==='forbidden'?' (heal forbidden)':''));
}
