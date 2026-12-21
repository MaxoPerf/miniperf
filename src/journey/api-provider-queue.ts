/** FIFO admission shared by all runtime observations using a provider bridge. */
export function providerQueue(concurrency:number,queueLimit:number){
  const waiting:(()=>void)[]=[];
  let active=0;
  // Resolve with a refusal reason, or take one of the provider slots.
  function acquire(lifetime:AbortSignal,timeoutMs:number):Promise<string|undefined>|string|undefined {
    if(lifetime.aborted)return 'RUNTIME_AI_CANCELLED';
    if(active<concurrency){active++;return;}
    if(waiting.length>=queueLimit)return 'RUNTIME_AI_OVERLOADED';
    return new Promise(resolve=>{
      const grant=()=>done();
      const cancel=()=>done('RUNTIME_AI_CANCELLED');
      const timer=setTimeout(()=>done('RUNTIME_AI_QUEUE_TIMEOUT'),timeoutMs);
      function done(refusal?:string){
        clearTimeout(timer);
        lifetime.removeEventListener('abort',cancel);
        waiting.splice(waiting.indexOf(grant),1);
        if(!refusal)active++;
        resolve(refusal);
      }
      waiting.push(grant);
      lifetime.addEventListener('abort',cancel,{once:true});
    });
  }
  return {acquire,release(){active--;waiting[0]?.();}};
}
