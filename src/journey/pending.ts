import {setTimeout as delay} from 'node:timers/promises';
import type {BrowserContext,Frame,Request,Response} from 'playwright-core';

const actions=new Set(['go','click','doubleClick','contextClick','mouseUp','drag','submit','keys','press','select',
  'type','typeSecret','editContent','scriptEval','openWindow','switchWindow','switchFrame','check','uncheck',
  'upload','download','back','forward','reload']);

/** Observe requests in the active frame without injecting code or intercepting traffic.
 * Keep no URLs, bodies or headers. Long-polling pages cannot block the whole test. */
export function watchPageRequests(context:BrowserContext,signal:AbortSignal){
  const frames=new WeakMap<Request,Frame>();
  const pending=new WeakMap<Frame,number>();
  let caps=0;
  function start(request:Request){
    if(request.resourceType()!=='fetch'&&request.resourceType()!=='xhr')return;
    let frame:Frame;
    try{frame=request.frame();}catch{return;} // Service workers have no frame.
    frames.set(request,frame);
    pending.set(frame,(pending.get(frame)??0)+1);
  }
  function finish(request:Request){
    const frame=frames.get(request);
    if(!frame)return;
    frames.delete(request);
    pending.set(frame,(pending.get(frame)??1)-1);
  }
  // A page that never reads the answer of a fetch never gets its end. Its effects start with the answer anyway.
  const answered=(response:Response)=>{setTimeout(()=>finish(response.request()),500).unref();};
  context.on('request',start);
  context.on('response',answered);
  context.on('requestfinished',finish);
  context.on('requestfailed',finish);
  return async function waitForEffects(frame:Frame,action:string,budget=5000){
    if(caps>=2||!actions.has(action)||budget<=0)return;
    const end=performance.now()+Math.min(5000,budget);
    let idle=false;
    while(!frame.isDetached()&&!frame.page().isClosed()){
      signal.throwIfAborted();
      const quiet=!pending.get(frame);
      if(quiet&&idle)return;
      idle=quiet;
      const remaining=end-performance.now();
      if(remaining<=0)break;
      await delay(Math.min(50,remaining),undefined,{signal});
    }
    if(!frame.isDetached()&&!frame.page().isClosed()&&budget>=5000){
      caps++;
      process.emitWarning('Page requests still pending after '+action+(caps===2?'. Further automatic request waits disabled for this session.':'.'),{code:'MINIPERF_SETTLE_CAPPED'});
      if(caps===2){
        context.off('request',start);
        context.off('response',answered);
        context.off('requestfinished',finish);
        context.off('requestfailed',finish);
      }
    }
  };
}
