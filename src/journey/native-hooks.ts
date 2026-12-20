import {childSlots,type ControlNode} from './control.js';
import {lifecycle,validateHooks} from './hooks.js';
import {fields,list,only,type Fields} from './project.js';
import {createTools,toolSchema} from './tools.js';
import {interpolate} from './variables.js';

type Scope='project'|'branch'|'loop'|'step';
type Local={scope:Exclude<Scope,'project'>;events:Fields};
export type NativeHooks={project?:Fields;visits:Map<string,Local>};

export const nativeHookFields={
  project:['beforeRun','afterRun','beforeWorker','afterWorker','onFailure','onCancel','teardown'],
  control:['before','after','onFailure','onCancel','teardown'],
  call:['call','with'],
} as const;

/** Only admit events for which the native host has an actual lifecycle boundary.
 * Engine frames identify a reviewed visit. They never name a tool or supply arguments.
 */
export function reviewNativeHooks(project:Fields,controls:ReadonlyMap<string,ControlNode>,steps:unknown[]){
  const visits=new Map<string,Local>();
  const used=new Set<string>();
  const tools=fields(project.tools??{},'tools');
  function review(source:unknown,scope:Scope,path:string){
    validateHooks(source,scope);
    const events=fields(source,path+'.hooks');
    only(events,[...nativeHookFields[scope==='project'?'project':'control']],path+'.hooks');
    if(!controls.size||!Object.keys(events).length)throw Error(path+': expected native decision lifecycle hooks');
    for(const [event,calls] of Object.entries(events))for(const entry of list(calls,event)){
      const call=fields(entry,'hook');
      only(call,[...nativeHookFields.call],'native hook');
      const [namespace,method,...more]=String(call.call).split('.');
      if(more.length||!method||[namespace,method].some(k=>['__proto__','prototype','constructor'].includes(k))||
         !Object.hasOwn(tools,namespace))throw Error(path+': undeclared native hook');
      const raw=tools[namespace];
      const spec=toolSchema.parse(typeof raw==='string'?{module:raw}:raw);
      if(!(spec.module||spec.command==='node'&&spec.args?.length===2&&spec.args[0]==='-e')||
         spec.class||spec.inject||spec.functions&&!Object.hasOwn(spec.functions,method))
        throw Error(path+': native hook requires a reviewed local module or inline node command');
      const identity=scope==='project'?{}:{user:{id:1},iteration:{id:1}};
      interpolate(call.with??{},{...identity,run:{id:'run'},hook:{scope,event}});
      used.add(namespace);
    }
    return events;
  }
  const global=project.hooks===undefined?undefined:review(project.hooks,'project','project');
  function walk(items:unknown[],base:string){
    items.forEach((value,i)=>{
      const step=fields(value,'step'),path=base+'['+i+']';
      if(step.hooks!==undefined){
        const node=controls.get(path);
        if(!node)throw Error(path+': native local hooks require a live decision');
        const scope=node.kind==='while'||node.kind==='until'?'loop':node.kind==='if'||node.kind==='switch'?'branch':'step';
        visits.set(path,{scope,events:review(step.hooks,scope,path)});
      }
      for(const slot of childSlots(step))walk(slot.steps,path+'.'+slot.key);
    });
  }
  if(controls.size)walk(steps,'steps');
  if(!global&&!visits.size)return;
  if(!used.size||project.mcp||Object.keys(tools).some(name=>!used.has(name)))
    throw Error('Native decision hooks require only the local tools used by the reviewed events');
  return {project:global,visits};
}

export function nativeHookLifecycle(hooks:NativeHooks,tools:Fields,root:string,run:{id:string},signal:AbortSignal){
  const registry=(active:AbortSignal)=>createTools(tools,root,active);
  const projectTools=registry(signal);
  const project=lifecycle({hooks:hooks.project},signal,projectTools,()=>registry(AbortSignal.timeout(5000)),
    ()=>({run}),()=>({run}));
  return {
    run:<T>(work:()=>Promise<T>)=>project.phase('Run',()=>project.phase('Worker',work)),
    close:()=>projectTools.close(),
    async open(start:{user:number;iteration:number;path:string},active:AbortSignal){
      const local=hooks.visits.get(start.path);
      if(!local)return;
      const identity={run,user:{id:start.user},iteration:{id:start.iteration}};
      async function emit(event:string,wait:AbortSignal){
        const tools=registry(wait);
        try{
          const ctx=lifecycle({},wait,tools,()=>registry(AbortSignal.timeout(5000)),()=>identity,()=>identity);
          await ctx.emit(local!.events,local!.scope,event);
        }finally{await tools.close();}
      }
      async function finish(outcome:'passed'|'operational_failure'|'cancelled',wait:AbortSignal){
        try{
          if(outcome==='passed'){
            try{await emit('after',wait);}
            catch(error){await emit(wait.aborted?'onCancel':'onFailure',wait);throw error;}
          }else await emit(outcome==='cancelled'?'onCancel':'onFailure',wait);
        }finally{await emit('teardown',wait);}
      }
      try{await emit('before',active);}
      catch(error){
        await finish(active.aborted?'cancelled':'operational_failure',AbortSignal.timeout(5000));
        throw error;
      }
      return finish;
    }
  };
}
