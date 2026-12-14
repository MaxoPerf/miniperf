import {parseStrictJson} from '../journey/strict-json.js';

// Large range queries can exceed the default journey limit. The transport
// separately bounds each body. Never silently overwrite a duplicate measurement.
export function monitorJson(raw:string):unknown {
  try {return parseStrictJson(raw, 262144);}
  catch {throw new SyntaxError('Invalid monitoring response');}
}

/** Cancel a stalled response body directly. A fetch can already have fulfilled
 * once headers arrived, while the provider has yet to finish a single sample. */
export async function* monitorChunks(body:ReadableStream<Uint8Array>,signal:AbortSignal){
  const reader=body.getReader();
  let cancellation:Promise<void>|undefined;
  const cancel=()=>{cancellation??=reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try {
    for(;;){
      signal.throwIfAborted();
      const chunk=await reader.read();
      signal.throwIfAborted();
      if(chunk.done)return;
      yield chunk.value;
    }
  }finally{
    signal.removeEventListener('abort',cancel);
    cancel();
    await cancellation;
    reader.releaseLock();
  }
}
