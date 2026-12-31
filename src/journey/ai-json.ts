import {types} from 'node:util';
import {keyFormat,loginScheme,webToken} from './public-literal.js';

const privateKey=/password|passwd|passcode|secret|token|authorization|cookie|credential|api[-_ ]?key|private[-_ ]?key|session[-_ ]?id|^pwd$/i;
const privateText=/(?:password|passwd|passcode|token|secret|authorization|cookie|api[-_ ]?key)["']?\s*[:=]|\$\{(?:env|secret)\.|https?:\/\/(?:[^\s/]*@|\S*[?#])/i;

// Produce a canonical JSON snapshot, without invoking getters or serialization hooks.
export function aiJson(value:unknown, sensitive:Set<string>,limit:number):string {
  const invalid=()=>Error('Unsafe AI tool data');
  const oversized=()=>new RangeError('Oversized AI tool data');
  let budget=limit, nodes=4096;
  function check(text:string) {
    budget-=Buffer.byteLength(text);
    if(budget<0) throw oversized();
    if(privateText.test(text)||keyFormat.test(text)||webToken.test(text)||loginScheme(text)) throw invalid();
    for(const secret of sensitive) if(secret&&text.includes(secret)) throw invalid();
  }
  function visit(v:unknown,depth:number):unknown {
    if(depth>16||--nodes<0) throw oversized();
    if(typeof v==='string'||typeof v==='number'&&Number.isFinite(v)) {
      check(String(v));
      return v;
    }
    if(v===null||typeof v==='boolean') return v;
    if(typeof v!=='object'||types.isProxy(v)) throw invalid();
    const array=Array.isArray(v);
    const proto=Object.getPrototypeOf(v);
    if(array ? proto!==Array.prototype : proto!==Object.prototype&&proto!==null) throw invalid();
    const keys=Reflect.ownKeys(v);
    if(keys.length>nodes+1) throw oversized();
    function field(key:string) {
      const desc=Object.getOwnPropertyDescriptor(v!,key);
      if(!desc?.enumerable||!('value' in desc)) throw invalid();
      return visit(desc.value,depth+1);
    }
    if(array) {
      if(keys.length!==v.length+1) throw invalid();
      return Array.from({length:v.length},(_,i)=>field(String(i)));
    }
    return Object.fromEntries(keys.map(key=>{
      if(typeof key!=='string'||privateKey.test(key)||['__proto__','prototype','constructor','toJSON'].includes(key)) throw invalid();
      check(key);
      return key;
    }).sort().map(key=>[key,field(key)]));
  }
  const json=JSON.stringify(visit(value,0));
  if(Buffer.byteLength(json)>limit) throw oversized();
  return json;
}

export function collectCredentialValue(secrets:Set<string>,value:string) {
  // Fetch trims header padding. Protect the original, trimmed and scheme-free values.
  const normalized=value.trim();
  if(value)secrets.add(value);
  if(normalized)secrets.add(normalized);
  const credential=normalized.replace(/^(?:bearer|basic)\s+/i,'');
  if(credential)secrets.add(credential);
}

export function collectCredentials(secrets:Set<string>,...sources:unknown[]) {
  for(const source of sources) {
    if(source&&typeof source==='object') for(const [key,value] of Object.entries(source)) {
      if(privateKey.test(key)&&typeof value==='string')collectCredentialValue(secrets,value);
    }
  }
}
