/**
 * The fetch of Node, except that it refuses redirects by itself.
 *
 * On Node 22, `redirect: 'error'` makes fetch lose its signal as soon as memory is cleaned up while the answer still
 * streams. A server that stalls then holds the caller forever, whatever its deadline.
 * ponytail: delete this file when Node 24 is the oldest version we support.
 */
export const fetch:typeof globalThis.fetch=async(input,init)=>{
  if(init?.redirect!=='error')return globalThis.fetch(input,init);
  const response=await globalThis.fetch(input,{...init,redirect:'manual'});
  if(![301,302,303,307,308].includes(response.status))return response;
  await response.body?.cancel();
  throw new TypeError('fetch failed',{cause:new Error('unexpected redirect')});
};
