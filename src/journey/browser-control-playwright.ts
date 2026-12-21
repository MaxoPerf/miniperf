import type {Page} from 'playwright-core';

/**
 * Evaluate read-only control snapshots in a single Chromium isolated world.
 * Page scripts can replace built-ins such as String.prototype.replace. Passing
 * redaction values to the main world would disclose those values to the page.
 * Keep the same CDP session through confirmation so node identity survives.
 */
export async function isolatedControlPage(page:Page){
  const cdp=await page.context().newCDPSession(page);
  try{
    const {frameTree}=await cdp.send('Page.getFrameTree');
    if(frameTree.frame.url.split('#')[0]!==page.url().split('#')[0])throw Error('Control document changed');
    const {executionContextId}=await cdp.send('Page.createIsolatedWorld',{frameId:frameTree.frame.id});
    const ids=new WeakMap<object,string>();
    async function snapshot(fn:Function,input:unknown){
      const {result,exceptionDetails}=await cdp.send('Runtime.callFunctionOn',{
        executionContextId,functionDeclaration:fn.toString(),arguments:[{value:input}],
      });
      const objectId=result.objectId;
      if(exceptionDetails||!objectId)throw Error('Control snapshot unavailable');
      const handle={
        async evaluate(read:Function,other?:object){
          const peer=other&&ids.get(other);
          if(other&&!peer)throw Error('Control document changed');
          const response=await cdp.send('Runtime.callFunctionOn',{
            objectId,functionDeclaration:'function(other){return ('+read.toString()+')(this,other)}',
            arguments:peer?[{objectId:peer}]:[],returnByValue:true,
          });
          if(response.exceptionDetails)throw Error('Control snapshot changed');
          return response.result.value;
        },
        dispose:()=>cdp.send('Runtime.releaseObject',{objectId}),
      };
      ids.set(handle,objectId);
      return handle;
    }
    const isolated=new Proxy(page,{get(target,key){
      if(key==='evaluateHandle')return snapshot;
      const value=Reflect.get(target,key);
      return typeof value==='function'?value.bind(target):value;
    }});
    return {page:isolated,dispose:()=>cdp.detach()};
  }catch(error){
    await cdp.detach().catch(()=>{});
    throw error;
  }
}
