// The life of the `outputs` of a journey: create, prepare, startup, every sample in order, shutdown, postProcess.
import type {LifecycleContext,PluginRef,SampleConsumerInstance,SampleConsumerModule} from '@maxoperf/miniperf-sdk';
import {boundPlugin} from '../plugin-register.js';
import type {SampleObservation} from '../results.js';
import {whereIs,type EngineParts} from './engine-parts.js';
import {bounded} from './part-limits.js';
import type {Project} from './project.js';

/** Samples waiting for one output. Past this, users wait, so a slow output never grows memory. */
const backlog=256;

export function journeyOutputs(refs:{ref:PluginRef;path:string}[],parts:EngineParts,bundle:Project,
  {signal,limit,warn,fail}:{signal:AbortSignal;limit:number;warn:(message:string)=>void;fail:(error:Error)=>void}) {
  let failure:Error|undefined;
  const live:ReturnType<typeof output>[]=[];
  const named=(plugin:string,call:string,error:unknown)=>error instanceof Error&&error.name==='PluginTimeoutError'?error:
    Error('Output '+plugin+' '+call+'() failed: '+parts.mask(error instanceof Error?error.message:String(error)));
  function output(plugin:string,instance:SampleConsumerInstance,context:LifecycleContext){
    const limited=boundPlugin(instance,plugin,limit);
    let chain=Promise.resolve(),pending=0,dead=false;
    const waiting:(()=>void)[]=[];
    async function deliver(event:{kind:string;timestamp:number}){
      try {if(!dead)await limited.onSample!(event,context);}
      catch(error){
        // This output gets no more samples. The run goes on and fails at the end.
        dead=true;
        failure??=named(plugin,'onSample',error);
      }
      pending--;
      if(dead)for(const wake of waiting.splice(0))wake();
      else waiting.shift()?.();
    }
    return {
      plugin,instance,context,
      /** Queues at once, so every output sees one order. The result waits while the output is behind. */
      add(sample:SampleObservation){
        if(dead)return;
        pending++;
        // A copy each, so no output can change the saved sample or what another output gets.
        const event={kind:'observation',timestamp:sample.timestampMs,...structuredClone(sample)};
        chain=chain.then(()=>deliver(event));
        if(pending>backlog)return new Promise<void>(wake=>waiting.push(wake));
      },
      async close(){
        await chain;
        for(const phase of ['shutdown','postProcess'] as const){
          try {await limited[phase]?.(context);}
          catch(error){warn(named(plugin,phase,error).message);}
        }
      },
    };
  }
  return {
    get failure(){return failure;},
    async start(){
      for(const {ref,path} of refs){
        const module=parts.get('listeners',ref,path) as SampleConsumerModule;
        const options=parts.options('listeners',ref,path);
        const context:LifecycleContext={signal,provenance:{source:bundle.file,path},
          reportFailure:error=>fail(named(ref.plugin,'reportFailure',error)),
          emit:()=>Promise.reject(Error('Journey outputs cannot emit samples'))};
        let instance:SampleConsumerInstance;
        try {
          instance=await bounded(()=>module.create(options,context),limit,signal,ref.plugin+' create()');
          if(typeof instance?.onSample!=='function')throw Error('the output has no onSample()');
        } catch(error){
          if(signal.aborted)throw signal.reason;
          if(error instanceof Error&&error.name==='PluginTimeoutError')throw error;
          throw Error('Output '+ref.plugin+' create() failed at '+path+' ('+whereIs(bundle,path)+'): '+
            parts.mask((error as Error).message));
        }
        live.push(output(ref.plugin,instance,context));
      }
      for(const phase of ['prepare','startup'] as const)for(const {plugin,instance,context} of live){
        try {await bounded(()=>instance[phase]?.(context),limit,signal,plugin+' '+phase+'()');}
        catch(error){if(signal.aborted)throw signal.reason;throw named(plugin,phase,error);}
      }
    },
    async add(sample:SampleObservation){await Promise.all(live.map(each=>each.add(sample)));},
    async close(){await Promise.all(live.splice(0).map(each=>each.close()));},
  };
}
