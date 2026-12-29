import {setTimeout as delay} from 'node:timers/promises';
import type {BrowserContext,Frame,Page,Request} from 'playwright-core';

const actions=new Set(['go','click','doubleClick','contextClick','mouseUp','drag','submit','keys','press','select',
  'type','typeSecret','editContent','scriptEval','openWindow','switchWindow','switchFrame','check','uncheck',
  'upload','download','back','forward','reload']);

/** Observe requests in the active frame without injecting code or intercepting traffic.
 * Keep no URLs, bodies or headers. Long-polling pages cannot block the whole test. */
export function watchPageRequests(context:BrowserContext,signal:AbortSignal){
  const frames=new WeakMap<Request,Frame>();
  const pending=new WeakMap<Frame,number>();
  // The page that an action opens: asked for, then arrived. Its own `load` ends the wait.
  const opening=new Map<Frame,{request:Request;arrived:boolean}>();
  const arrive=(frame:Frame)=>{const next=opening.get(frame);if(next)next.arrived=true;};
  const watch=(page:Page)=>{page.on('framenavigated',arrive);page.on('framedetached',frame=>opening.delete(frame));page.on('close',()=>opening.delete(page.mainFrame()));
    // Firefox does not fail the request of a download. Only the download has the `#part` of the address.
    page.on('download',download=>{const url=download.url().split('#')[0];for(const [frame,next] of opening)if(next.request.url()===url)opening.delete(frame);});};
  context.pages().forEach(watch);
  context.on('page',watch);
  let caps=0;
  context.on('request',request=>{
    // A tab that is just opening has no frame yet.
    if(request.isNavigationRequest())try{opening.set(request.frame(),{request,arrived:false});}catch{}
  });
  function start(request:Request){
    if(request.resourceType()!=='fetch'&&request.resourceType()!=='xhr')return;
    let frame:Frame;
    try{frame=request.frame();}catch{return;} // Service workers have no frame.
    frames.set(request,frame);
    pending.set(frame,(pending.get(frame)??0)+1);
  }
  // A download or an answer without a page leaves the old page where it is.
  context.on('requestfailed',request=>{for(const [frame,next] of opening)if(next.request===request)opening.delete(frame);});
  async function opened(frame:Frame,end:number){
    for(;;){
      signal.throwIfAborted();
      const next=opening.get(frame),left=end-performance.now();
      if(!next||left<=0||frame.isDetached()||frame.page().isClosed())break;
      if(next.arrived){
        // Slower than a step may be: the next step looks for itself.
        await frame.waitForLoadState('load',{timeout:left}).catch(()=>{});
        if(opening.get(frame)===next)opening.delete(frame);
        continue;
      }
      const answer=await Promise.race([next.request.response().catch(()=>null),delay(Math.min(50,left),undefined,{signal})]);
      if(answer&&(answer.status()===204||answer.status()===205))opening.delete(frame);
      else await delay(Math.min(10,left),undefined,{signal});
    }
    opening.delete(frame);
  }
  function finish(request:Request){
    const frame=frames.get(request);
    if(!frame)return;
    frames.delete(request);
    pending.set(frame,(pending.get(frame)??1)-1);
  }
  context.on('request',start);
  context.on('requestfinished',finish);
  context.on('requestfailed',finish);
  async function waitForEffects(frame:Frame,action:string,budget=5000,limit=budget){
    if(!actions.has(action)||budget<=0)return;
    const until=performance.now()+limit;
    if(caps>=2){
      // Playwright tells of a request a moment after the action that caused it.
      await delay(20,undefined,{signal});
      return opened(frame,until);
    }
    let end=performance.now()+Math.min(5000,budget);
    let idle=false;
    while(!frame.isDetached()&&!frame.page().isClosed()){
      signal.throwIfAborted();
      if(opening.has(frame)&&performance.now()<until){
        // The page that opens has its own time. The requests it makes then count as those of the action.
        const from=performance.now();
        await opened(frame,until);
        end+=performance.now()-from;
        idle=false;
        continue;
      }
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
        context.off('requestfinished',finish);
        context.off('requestfailed',finish);
      }
    }
  }
  /** Wait for the page that is already on its way. False when none is. */
  return Object.assign(waitForEffects,{async opened(frame:Frame,until:number){
    if(!opening.has(frame))return false;
    await opened(frame,until);
    return true;
  }});
}
