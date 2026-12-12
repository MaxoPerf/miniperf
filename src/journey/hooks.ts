import {fields,list,only,type Fields} from './project.js';
import {createTools} from './tools.js';
import {assign,interpolate} from './variables.js';

const phases=['Run','User','Iteration','Transaction','Loop','LoopItem','Branch','Step','Request','Tool','Decision','Browser'] as const;
const cleanup=['onFailure','onCancel','teardown'];
const localEvents=['before','after',...cleanup];
const loopEvents=[...localEvents,'beforeEach','afterEach'];
const projectEvents=[...phases.flatMap(phase=>['before'+phase,'after'+phase]),...cleanup];
type Scope='project'|'scenario'|'transaction'|'loop'|'branch'|'step';
export function validateHooks(value:unknown,scope:Scope) {
  if(value===undefined) return;
  const hooks=fields(value,scope+'.hooks');
  only(hooks,scope==='project'?projectEvents:scope==='loop'?loopEvents:localEvents,scope+'.hooks');
  for(const [event,calls] of Object.entries(hooks)){
    for(const entry of list(calls,event)){
      const spec=fields(entry,'hook');
      only(spec,['call','with','save'],event);
      if(typeof spec.call!=='string'||!spec.call.includes('.')) throw Error('Expected tool call for '+event);
      if(spec.with!==undefined) fields(spec.with,'hook arguments');
      if(spec.save!==undefined&&typeof spec.save!=='string') throw Error('Expected hook save path');
    }
  }
}

export function lifecycle(project:Fields,root:string,signal:AbortSignal,tools:ReturnType<typeof createTools>|undefined,
  state:()=>Fields,context:()=>Fields){
  async function emit(source:unknown,scope:Scope,event:string){
    if(source===undefined) return;
    const calls=fields(source,'hooks')[event];
    if(calls===undefined) return;
    if(!tools) throw Error('Hooks require --trust-tools');
    const draining=cleanup.includes(event)||event.startsWith('after');
    const fallback=draining&&signal.aborted?createTools(project,root,AbortSignal.timeout(5000)):undefined;
    const failures:unknown[]=[];
    try {
      for(const entry of list(calls,event)){
        try {
          const spec=fields(entry,'hook');
          const data=state();
          const hook={scope,event};
          const args=fields(interpolate(spec.with??{},{...data,hook}),'hook arguments');
          const result=await (fallback??tools).call(spec.call as string,args,{...context(),hook});
          if(typeof spec.save==='string') assign(data,spec.save,result);
        } catch(error) {
          if(!draining) throw error;
          failures.push(error);
        }
      }
    } finally {await fallback?.close();}
    if(failures.length) throw failures[0];
  }

  async function around<T>(source:unknown,scope:Scope,phase:string,work:()=>Promise<T>,final=false) {
    if(source===undefined) return work();
    let result:T|undefined;
    const failures:unknown[]=[];
    async function drain(event:string){
      try {await emit(source,scope,event);} catch(error) {failures.push(error);}
    }
    try {
      await emit(source,scope,'before'+phase);
      result=await work();
      if(!final) await emit(source,scope,'after'+phase);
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
    phase:<T>(phase:typeof phases[number],work:()=>Promise<T>)=>
      around(project.hooks,'project',phase,work,true),
    item:<T>(source:unknown,work:()=>Promise<T>)=>around(source,'loop','Each',work,true),
    local:<T>(source:unknown,scope:Exclude<Scope,'project'>,work:()=>Promise<T>)=>
      around(source,scope,'',work,scope==='scenario')
  };
}
