import type {PluginHook} from '@maxoperf/miniperf-sdk';
import {addedProjectEvents,cleanup,projectEvents} from './journey/declarations.js';

/** Host phases only plugin hooks see. Project YAML hooks have no events for them. */
const hostPhases=['Load','Validate','Resolve','Compile','Line','Question','Session','Page','Sample','Aggregate','Report','Export'] as const;
export type HostPhase=typeof hostPhases[number];
export const pluginHookEvents:readonly string[]=[...projectEvents,...addedProjectEvents,
  ...hostPhases.flatMap(phase=>['before'+phase,'after'+phase])];
const draining=(event:string)=>cleanup.includes(event)||event.startsWith('after');

export function validatePluginHook(label:string,hook:Record<string,unknown>,capabilities:readonly string[]):void {
  if(typeof hook.run!=='function') throw new Error(`Hook ${label} requires run()`);
  const events=hook.events;
  if(!Array.isArray(events)||!events.length||events.some(event=>typeof event!=='string'||!pluginHookEvents.includes(event)))
    throw new Error(`Hook ${label} must subscribe to known project events: ${pluginHookEvents.slice(0,3).join(', ')}, ...`);
  if(hook.priority!==undefined&&!Number.isFinite(hook.priority)) throw new Error(`Hook ${label} priority must be a number`);
  if(hook.timeoutMs!==undefined&&!(Number.isInteger(hook.timeoutMs)&&(hook.timeoutMs as number)>0&&(hook.timeoutMs as number)<=2147483647))
    throw new Error(`Hook ${label} timeoutMs must be a positive integer`);
  if(hook.retries!==undefined&&!(Number.isInteger(hook.retries)&&(hook.retries as number)>=0&&(hook.retries as number)<=5))
    throw new Error(`Hook ${label} retries must be an integer from 0 to 5`);
  if(hook.onFailure!==undefined&&hook.onFailure!=='fail'&&hook.onFailure!=='skip') throw new Error(`Hook ${label} onFailure must be fail or skip`);
  if(hook.permissions!==undefined){
    if(!Array.isArray(hook.permissions)||hook.permissions.some(p=>typeof p!=='string'))
      throw new Error(`Hook ${label} permissions must list capability names`);
    const missing=(hook.permissions as string[]).filter(p=>!capabilities.includes(p));
    if(missing.length) throw new Error(`Hook ${label} uses permissions its manifest does not declare: ${missing.join(', ')}`);
  }
}

/** Runs the plugin hooks subscribed to a project event, in priority then id order. */
export class PluginHookRunner {
  readonly skipped:{hook:string;event:string;error:unknown}[]=[];
  readonly #hooks:[string,PluginHook][];
  constructor(registry:ReadonlyMap<string,PluginHook>,private readonly timeoutMs=60_000){
    this.#hooks=[...registry].sort(([ai,a],[bi,b])=>(a.priority??0)-(b.priority??0)||(ai<bi?-1:ai>bi?1:0));
  }
  has(event:string):boolean {return this.#hooks.some(([,hook])=>hook.events.includes(event));}
  /**
   * Runs work between a host phase's before and after events. `keep` marks work that records results:
   * it still runs after cancellation or a failed before hook, so a plugin cannot drop data.
   */
  async around<T>(phase:HostPhase,signal:AbortSignal,work:()=>T|Promise<T>,scope:Readonly<Record<string,unknown>>={},keep=false):Promise<T> {
    if(keep) signal=new AbortController().signal;
    let failure:{error:unknown}|undefined,result:T|undefined;
    try {
      try {await this.emit('before'+phase,signal,scope);}
      catch(error){failure={error};if(!keep) throw error;}
      result=await work();
    } catch(error){failure??={error};}
    try {await this.emit('after'+phase,signal,scope);} catch(error){failure??={error};}
    if(failure) throw failure.error;
    return result as T;
  }
  async emit(event:string,signal:AbortSignal,scope:Readonly<Record<string,unknown>>={}):Promise<void> {
    const cleanupEvent=draining(event);
    const failures:unknown[]=[];
    for(const [id,hook] of this.#hooks){
      if(!hook.events.includes(event)) continue;
      if(!cleanupEvent) signal.throwIfAborted();
      try {await this.#attempt(id,hook,event,signal,scope,cleanupEvent);}
      catch(error){
        if(hook.onFailure==='skip'){this.skipped.push({hook:id,event,error});continue;}
        if(!cleanupEvent) throw error;
        failures.push(error);
      }
    }
    if(failures.length) throw failures[0];
  }
  async #attempt(id:string,hook:PluginHook,event:string,signal:AbortSignal,scope:Readonly<Record<string,unknown>>,cleanupEvent:boolean) {
    const limit=hook.timeoutMs??this.timeoutMs;
    let last:unknown;
    for(let attempt=1;attempt<=(hook.retries??0)+1;attempt++){
      if(!cleanupEvent) signal.throwIfAborted();
      const timer=new AbortController();
      const stop=setTimeout(()=>timer.abort(new Error(`Plugin hook ${id} ${event} did not finish within ${limit} ms`)),limit);
      const attemptSignal=cleanupEvent?timer.signal:AbortSignal.any([signal,timer.signal]);
      try {
        await Promise.race([
          Promise.resolve().then(()=>hook.run({event,attempt,signal:attemptSignal,draining:cleanupEvent,scope:structuredClone(scope),permissions:[...(hook.permissions??[])]})),
          new Promise<never>((_,reject)=>{
            const fail=()=>reject(attemptSignal.reason);
            if(attemptSignal.aborted) fail(); else attemptSignal.addEventListener('abort',fail,{once:true});
          })]);
        return;
      } catch(error){
        last=error;
        // Cancellation ends retries; a cleanup hook still runs once more only through its own attempts.
        if(!cleanupEvent&&signal.aborted) throw error;
      } finally {clearTimeout(stop);}
    }
    throw last;
  }
}
