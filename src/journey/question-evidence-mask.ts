import {httpSample} from './api-runtime.js';
import {redactUrl,redactor,secretSegment} from './page-look.js';
import {evidenceLimits,maskText,type TapeEntry} from './question-evidence.js';

// Names of headers that say nothing about a person and do not change from visit to visit. Any other value is never sent.
const shownHeader=/^(?:content-type|content-language|accept|accept-language|allow|retry-after)$/i;
const headersOf=(headers:Record<string,unknown>|undefined,clean:(text:string)=>string)=>{
  if(!headers||typeof headers!=='object')return;
  const out:Record<string,string>={};
  for(const name of Object.keys(headers).map(key=>key.toLowerCase()).sort()){
    const raw=Object.entries(headers).find(([key])=>key.toLowerCase()===name)![1];
    if(shownHeader.test(name)&&raw!==null&&raw!==undefined)out[name]=clean(String(raw));
  }
  return Object.keys(out).length?out:undefined;
};

// A WebSocket or gRPC address has no query, fragment or user name, and the same secret-looking path segments are hidden as in an HTTP one.
const otherAddress=(url:string,secrets:readonly string[],clean:(text:string)=>string)=>{
  const parts=/^([a-z][\w+.-]*:\/\/)(?:[^@/?#]*@)?([^/?#]*)([^?#]*)/i.exec(url);
  if(!parts)return clean(url.replace(/[?#].*$/,'').replace(/\/\/[^@/]*@/,'//'));
  return clean(parts[1]+parts[2]+parts[3].split('/').map(part=>secretSegment(part,secrets)?':redacted':part).join('/'));
};
const address=(url:string,secrets:readonly string[],clean:(text:string)=>string,base?:string)=>
  /^https?:/i.test(url)||base&&!/^[a-z][\w+.-]*:/i.test(url)?redactUrl(url,base??url,secrets):otherAddress(url,secrets,clean);

/** One executed step of the visit. `secrets` are the values of the project that must never appear. */
export function tapeEntry(path:string,protocol:TapeEntry['protocol'],secrets:readonly string[],
  request:{method?:string;url?:unknown;headers?:Record<string,unknown>;body?:unknown},
  response?:{status?:unknown;headers?:Record<string,unknown>;body?:unknown},base?:string):TapeEntry {
  const clean=redactor(secrets),text=(value:unknown)=>typeof value==='string'?value:value===undefined||value===null?undefined:JSON.stringify(value);
  const url=text(request.url)??'',body=text(request.body)?.slice(0,evidenceLimits.marked*2);
  const entry:TapeEntry={path,protocol,request:{...(request.method&&{method:String(request.method).toUpperCase()}),
    url:address(url,secrets,clean,base),
    ...(headersOf(request.headers,clean)&&{headers:headersOf(request.headers,clean)}),
    ...(body!==undefined&&{body:maskText(body,clean,protocol==='browser'?'typed':'structure')})}};
  if(!response)return entry;
  const raw=text(response.body)?.slice(0,evidenceLimits.marked*2),status=typeof response.status==='number'||typeof response.status==='string'?response.status:undefined;
  let shown:string|undefined;
  if(raw!==undefined){
    // A response that is not safe to send, such as a page of markup or a very large one, is not sent at all.
    const sample=typeof status==='number'&&status>=100&&status<=599?httpSample({status,body:raw},secrets):undefined;
    shown=sample?.shown.body??(protocol==='websocket'||protocol==='grpc'||protocol==='plugin'?maskText(raw,clean):undefined);
  }
  entry.response={...(status!==undefined&&{status}),...(headersOf(response.headers,clean)&&{headers:headersOf(response.headers,clean)}),
    ...(shown!==undefined&&{body:shown})};
  if(raw!==undefined&&shown===undefined)entry.cut=true;
  return entry;
}
