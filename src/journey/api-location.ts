import {privateField} from './api-native-payload.js';

export const privateName=/password|passwd|passcode|secret|token|authorization|cookie|credential|(?:api|private|access)_?key|session|signature|email|phone|^(?:auth|pwd|key|code)$/i;

export function apiCorrelationKey(value:string):boolean {
  return typeof value==='string'&&/^[A-Za-z_]\w{0,63}$/.test(value)&&!Object.hasOwn(Object.prototype,value)&&
    value!=='prototype'&&value!=='toJSON'&&!privateName.test(value);
}

export function locationKey(key:unknown):key is string {
  return typeof key==='string' && apiCorrelationKey(key) && !privateField.test(key);
}

export function redirectStatus(status:number) {
  return [301,302,303,307,308].includes(status);
}

// Extract data only. Never fetch the URL or turn its path into a destination.
// Keep every decoded value for discovery's private-echo filter.
export function locationValues(raw:string,producerUrl:string):Map<string,string>|undefined {
  if(!/^[\x21-\x7e]{1,4096}$/.test(raw)||/[,#\\]/.test(raw)||raw.startsWith('//'))return;
  const query=raw.indexOf('?');
  if(query<0)return;
  try {
    const source=new URL(producerUrl);
    const target=new URL(raw,source);
    if(!/^https?:$/.test(source.protocol)||target.origin!==source.origin||target.username||target.password)return;
    const prefix=raw.slice(0,query);
    if(/^[a-z][a-z0-9+.-]*:/i.test(prefix)){
      const authority=/^https?:\/\/([^/]+)/i.exec(prefix)?.[1]?.toLowerCase();
      const port=source.protocol==='https:'?'443':'80';
      if(authority!==source.host && authority!==source.hostname+':'+port)return;
    }
    const pairs=raw.slice(query+1).split('&');
    if(pairs.length>128)return;
    const result=new Map<string,string>(),seen=new Set<string>();
    for(const pair of pairs){
      const idx=pair.indexOf('=');
      if(idx<=0)return;
      const name=pair.slice(0,idx);
      if(!/^[A-Za-z_]\w{0,63}$/.test(name)||seen.has(name.toLowerCase()))return;
      const value=decodeURIComponent(pair.slice(idx+1).replace(/\+/g,' '));
      if(!/^[\x20-\x7e]{1,4096}$/.test(value))return;
      seen.add(name.toLowerCase());
      result.set(name,value);
    }
    return result;
  } catch {
    return;
  }
}
