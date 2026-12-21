import {fields,list,only,type Fields} from './project.js';
import type {createTools} from './tools.js';
import {assign,interpolate} from './variables.js';
import type {PluginHookRunner} from '../plugin-hooks.js';

import {phases,addedPhases,addedProjectEvents,cleanup,localEvents,loopEvents,projectEvents} from './declarations.js';
type Scope='project'|'scenario'|'transaction'|'loop'|'branch'|'step';
export function validateHooks(value:unknown,scope:Scope) {
  if(value===undefined) return;
  const hooks=fields(value,scope+'.hooks');
  only(hooks,scope==='project'?[...projectEvents,...addedProjectEvents]:scope==='loop'?loopEvents:localEvents,scope+'.hooks');
  for(const [event,calls] of Object.entries(hooks)){
    for(const entry of list(calls,event)){
      const spec=fields(entry,'hook');
      only(spec,['call','with','save','sensitive'],event);
      if(typeof spec.call!=='string'||!spec.call.includes('.')) throw Error('Expected tool call for '+event);
      if(spec.with!==undefined) fields(spec.with,'hook arguments');
      if(spec.save!==undefined&&typeof spec.save!=='string') throw Error('Expected hook save path');
      if(spec.sensitive!==undefined&&(typeof spec.sensitive!=='boolean'||spec.save===undefined))
        throw Error('sensitive: true or false marks a saved hook result');
    }
  }
}

export function lifecycle(project:Fields,signal:AbortSignal,tools:ReturnType<typeof createTools>|undefined,
  cleanupTools:()=>ReturnType<typeof createTools>,state:()=>Fields,context:()=>Fields,onSensitive?:(value:unknown)=>void,plugins?:PluginHookRunner){
  async function emit(source:unknown,scope:Scope,event:string){
    let failure:unknown,failed=false;
    try {await emitProject(source,scope,event);} catch(error) {failed=true;failure=error;if(!cleanup.includes(event)&&!event.startsWith('after')) throw error;}
    if(scope==='project'&&plugins?.has(event)){
      // Plugins see only the run and user, never the secret and environment bindings in the scope.
      const {run,user}=context();
      try {await plugins.emit(event,signal,{run,user});} catch(error) {if(!failed){failed=true;failure=error;}}
    }
    if(failed) throw failure;
  }
  async function emitProject(source:unknown,scope:Scope,event:string){
    if(source===undefined) return;
    const calls=fields(source,'hooks')[event];
    if(calls===undefined) return;
    if(!tools) throw Error('Hooks require --trust-tools');
    const draining=cleanup.includes(event)||event.startsWith('after');
    let fallback:ReturnType<typeof createTools>|undefined;
    const failures:unknown[]=[];
    try {
      for(const entry of list(calls,event)){
        try {
          const spec=fields(entry,'hook');
          const data=state();
          const hook={scope,event};
          const args=fields(interpolate(spec.with??{},{...data,hook}),'hook arguments');
          // The signal can abort between entries, so each one decides whether the drain registry is needed.
          if(draining&&signal.aborted)fallback??=cleanupTools();
          const result=await (fallback??tools).call(spec.call as string,args,{...context(),hook});
          if(typeof spec.save==='string'){
            if(spec.sensitive===true)onSensitive?.(result);
            assign(data,spec.save,result);
          }
        } catch(error) {
          if(!draining) throw error;
          failures.push(error);
        }
      }
    } finally {await fallback?.close();}
    if(failures.length) throw failures[0];
  }

  async function around<T>(source:unknown,scope:Scope,phase:string,work:()=>Promise<T>,final=false,
    off:(hook:()=>Promise<void>)=>Promise<void>=hook=>hook()) {
    if(source===undefined&&!(plugins&&scope==='project')) return work();
    let result:T|undefined;
    const failures:unknown[]=[];
    async function drain(event:string){
      try {await off(()=>emit(source,scope,event));} catch(error) {failures.push(error);}
    }
    try {
      await off(()=>emit(source,scope,'before'+phase));
      result=await work();
      if(!final) await off(()=>emit(source,scope,'after'+phase));
    } catch(error) {
      failures.push(error);
      if(!phase||phase==='Run') await drain(signal.aborted?'onCancel':'onFailure');
    } finally {
      if(final) await drain('after'+phase);
      if(!phase||phase==='Run') await drain('teardown');
    }
    if(failures.length>1){
      const message=failures[0] instanceof Error?failures[0].message:'Execution failed';
      throw new AggregateError(failures,message+' ('+(failures.length-1)+' additional cleanup failures)');
    }
    if(failures.length) throw failures[0];
    return result as T;
  }
  return {
    emit,
    phase:<T>(phase:typeof phases[number]|typeof addedPhases[number],work:()=>Promise<T>,
      off?:(hook:()=>Promise<void>)=>Promise<void>)=>around(project.hooks,'project',phase,work,true,off),
    event:(name:'onSkip'|'onRetry')=>emit(project.hooks,'project',name),
    item:<T>(source:unknown,work:()=>Promise<T>)=>around(source,'loop','Each',work,true),
    local:<T>(source:unknown,scope:Exclude<Scope,'project'>,work:()=>Promise<T>)=>
      around(source,scope,'',work,scope==='scenario')
  };
}
