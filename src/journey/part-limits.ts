// Time limits for calls into engine plugins. No imports: src/cli.ts reads the flag at startup.
import type {Awaitable} from '@maxoperf/miniperf-sdk';

/** A run with plugins may leave a timer or socket behind, which would keep the CLI open. */
export let enginePluginsRan=false;
export function markEnginePlugins(){enginePluginsRan=true;}

export const defaultPartLimitMs=60_000;

/** Stop waiting after `ms` or when `signal` aborts. The call itself cannot be stopped. */
export function bounded<T>(call:()=>Awaitable<T>,ms:number|undefined,signal:AbortSignal|undefined,name:string):Promise<T>{
  return new Promise<T>((resolve,reject)=>{
    signal?.throwIfAborted();
    const work=Promise.resolve(call());
    let timer:ReturnType<typeof setTimeout>|undefined;
    const abort=()=>{done();reject(signal!.reason);};
    function done(){clearTimeout(timer);signal?.removeEventListener('abort',abort);}
    if(ms!==undefined)timer=setTimeout(()=>{
      done();
      reject(Object.assign(Error('Plugin '+name+' did not finish within '+ms+' ms'),{name:'PluginTimeoutError'}));
    },ms);
    signal?.addEventListener('abort',abort,{once:true});
    work.then(value=>{done();resolve(value);},error=>{done();reject(error);});
    if(signal?.aborted)abort();
  });
}
