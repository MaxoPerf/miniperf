/**
 * The fetch of Node, except that it refuses redirects by itself and uses the connections of `connections.ts`.
 *
 * On Node 22 and the first releases of Node 24, `redirect: 'error'` makes fetch lose its signal as soon as memory is cleaned up while the
 * answer still streams. A server that stalls then holds the caller forever, whatever its deadline.
 * ponytail: delete this file and `connections.ts` when Node 24.24 is the oldest version we support.
 */
export const fetch:typeof globalThis.fetch=async(input,init)=>{
  // Loaded with the first request, because it takes a tenth of a second.
  const dispatcher=(await import('./connections.js')).connections();
  if(dispatcher)init={dispatcher,...init} as RequestInit;
  if(init?.redirect!=='error')return globalThis.fetch(input,init);
  const response=await globalThis.fetch(input,{...init,redirect:'manual'});
  if(![301,302,303,307,308].includes(response.status))return response;
  await response.body?.cancel();
  throw new TypeError('fetch failed',{cause:new Error('unexpected redirect')});
};
