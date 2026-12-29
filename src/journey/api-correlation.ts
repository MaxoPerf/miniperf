import {bodyFields,bodyFormat,locationKey,locationValues,redirectStatus} from './api-location.js';
import {htmlFields,markupFormat,xmlFields} from './api-markup.js';
import {requestEchoes} from './api-request-echoes.js';
import {parseStrictJson} from './strict-json.js';
import {createHash} from 'node:crypto';
import {types} from 'node:util';
import {redactProviderText} from '../assistant/provider.js';
import {redactEvidenceText} from '../evidence.js';
import {apiCorrelationHeader,apiCorrelationKey,apiNativePlan,type ApiNativePlan} from './api-native-plan.js';
import {miniperf} from '../command.js';

export interface ApiCorrelationCandidate {
  id:string;
  producer:string;
  path:string;
  consumer:string;
  parameter:string;
  ambiguous:boolean;
  /** SHA-256 of the origin and the value seen at each recording. Never the values. */
  evidence:string;
  /** Other earlier producers whose values match the same parameter in every recording: masked counterexamples. */
  alternatives:string[];
}

type Step=ApiNativePlan['steps'][number];
type Values=Map<string,string>;
type Observation={leaves:Values; parameters:Values};
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const credential=/\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_\w{30,}|sk-[\w-]{25,})|-----BEGIN [\w ]*PRIVATE KEY-----/i;
function check(valid:unknown,message='Invalid API correlation recording'):asserts valid {
  if(!valid)throw Error(message);
}

// Treat the SDK input like a JSON file. Never invoke accessors, proxies or toJSON.
function field(value:object,key:string):unknown {
  const prop=Object.getOwnPropertyDescriptor(value,key);
  check(prop?.enumerable && 'value' in prop);
  return prop.value;
}
function array(value:unknown,min:number,max:number):unknown[] {
  check(!types.isProxy(value) && Array.isArray(value) && Object.getPrototypeOf(value)===Array.prototype
    && value.length>=min && value.length<=max && Reflect.ownKeys(value).length===value.length+1);
  return Array.from({length:value.length},(_,i)=>field(value,String(i)));
}
function text(value:unknown,limit:number):string {
  check(typeof value==='string' && value.length<=limit && Buffer.byteLength(value)<=limit);
  return value;
}
export function publicText(value:string){
  return publicValue(value,1024);
}
function publicValue(value:string,limit:number){
  return value.length>0 && value.length<=limit && !/[\x00-\x1f\x7f]|\$\{/.test(value) &&
    !credential.test(value) && redactProviderText(redactEvidenceText(value))===value;
}
function origin(url:string){
  const target=new URL(url);
  const authority=url.split(/[/?]/)[2].toLowerCase();
  const defaultPort=target.protocol==='http:'?'80':'443';
  check(authority===target.host || authority===target.hostname+':'+defaultPort,'Noncanonical API correlation origin');
  return target.origin;
}

function parameters(step:Step,raw:string,privateValues:Set<string>):Values {
  check(raw.split('?',1)[0]===step.url.split('?',1)[0] && !/[\\#\s\x00-\x1f\x7f]/.test(raw));
  // URLSearchParams otherwise decodes malformed UTF-8 with replacement characters.
  try {decodeURIComponent(raw);} catch {throw Error('Invalid API correlation URL');}
  const actual=new URL(raw).searchParams;
  const fixed=new URL(step.url).searchParams;
  const configured=new Set(Object.keys(step.query??{}).map(key=>key.toLowerCase()));
  const seen=new Set<string>(),extra:Values=new Map();
  check(actual.size<=128);
  for(const [key,value] of fixed)check(actual.get(key)===value && fixed.getAll(key).length===1);
  for(const [key,value] of actual){
    const lower=key.toLowerCase();
    check(key && !seen.has(lower),'Duplicate or empty API correlation parameter');
    seen.add(lower);
    if(!apiCorrelationKey(key))privateValues.add(value);
    else if(!fixed.has(key) && !configured.has(lower))extra.set(key,value);
  }
  return extra;
}

export function parseCorrelationJson(raw:string):unknown {
  try{return parseStrictJson(raw);}catch{throw Error('Invalid API correlation JSON or duplicate key');}
}

function leaves(body:string,privateValues:Set<string>,contentType=''):Values {
  const found:Values=new Map();
  if(!/^\s*[\[{]/.test(body)){
    const format=bodyFormat(contentType),markup=markupFormat(contentType);
    if(markup){
      const fields=(markup==='xml'?xmlFields:htmlFields)(body);
      if(fields){
        for(const [key,value] of fields.found)if(publicValue(value,4096))found.set(key,value);else hideValue(privateValues,value);
        for(const value of fields.hidden)hideValue(privateValues,value);
      }else maskMarkup(body,privateValues);
    }else if(format){
      const values=bodyFields(body,format);
      if(values)collectFields(format,values,found,privateValues);
      else maskMalformed(body,format,privateValues);
    }else if(contentType.includes(',')){
      // Conflicting media types can only suppress echoes, never nominate fields.
      for(const hint of new Set(contentType.split(',').map(bodyFormat))){
        if(hint)maskMalformed(body,hint,privateValues);
      }
    }
    return found;
  }
  const data=parseCorrelationJson(body);
  let nodes=4096;
  function scan(item:unknown,path:string,hidden:boolean,depth:number){
    check(depth<=16 && --nodes>=0,'API correlation JSON exceeds inspection limits');
    if(typeof item==='string'){
      if(hidden){
        privateValues.add(item);
        privateValues.add(item.replace(/^(?:bearer|basic)\s+/i,''));
      }else if(path && path.length<=128 && publicText(item))found.set(path,item);
    }else if(hidden && typeof item==='number'){
      // Numeric credentials may also be echoed in a public key or query.
      privateValues.add(String(item));
    }else if(Array.isArray(item)){
      // Preserve exact positions across visits. Hidden ancestors stay hidden,
      // but still scan their contents to suppress echoes in other fields.
      for(const [index,child] of item.entries()){
        check(index<=65535,'API correlation array index exceeds inspection limits');
        scan(child,path ? path+'['+index+']' : '',hidden,depth+1);
      }
    }else if(item && typeof item==='object'){
      for(const [name,value] of Object.entries(item)){
        const safe=apiCorrelationKey(name) && publicText(name);
        scan(value,path && safe ? path+'.'+name : '',hidden || !safe,depth+1);
      }
    }
  }
  scan(data,'$',false,0);
  return found;
}

function hideValue(hidden:Set<string>,value:string){
  hidden.add(value);
  hidden.add(value.trim().replace(/^(?:bearer|basic)\s+/i,''));
}

// Lenient parsing is only for masking. A malformed field disqualifies the
// whole set from discovery, but its siblings can still contain credentials.
function maskMalformed(raw:string,format:'form'|'text',hidden:Set<string>){
  if(format==='form'){
    for(const value of new URLSearchParams(raw).values())hideValue(hidden,value);
  }else{
    for(const line of raw.split(/[\r\n]/)){
      const separator=line.indexOf('=');
      if(separator>=0)hideValue(hidden,line.slice(separator+1));
    }
  }
}

// A body the runtime would refuse still cannot echo its attribute or text values into a later query.
function maskMarkup(raw:string,hidden:Set<string>){
  for(const [,double,single] of raw.matchAll(/=\s*(?:"([^"]*)"|'([^']*)')/g))hideValue(hidden,double??single);
  for(const [,text] of raw.matchAll(/>([^<>]+)</g))if(text.trim())hideValue(hidden,text);
}

function redirectFields(step:Step,raw:string,found:Values,hidden:Set<string>){
  const values=redirectStatus(step.status) ? locationValues(raw,step.url) : undefined;
  if(values)collectFields('location',values,found,hidden);
  else {
    const query=raw.indexOf('?');
    if(query>=0)maskMalformed(raw.slice(query+1).split('#',1)[0],'form',hidden);
  }
}

function collectFields(format:'form'|'text'|'location',values:Values,found:Values,hidden:Set<string>){
  for(const [name,value] of values){
    if(locationKey(name) && publicText(name) && publicValue(value,4096))
      found.set(format+':'+name,value);
    else hideValue(hidden,value);
  }
}

// Canonicalize only header names. Preserve every value (including excluded
// fields) in the review digest without copying any value into the candidates.
function responseHeaders(step:Step,value:unknown,body:string,hidden:Set<string>){
  check(value && typeof value==='object' && !types.isProxy(value) &&
    [Object.prototype,null].includes(Object.getPrototypeOf(value)));
  const keys=Reflect.ownKeys(value);
  check(keys.length<=128);
  const headers:Values=new Map();
  let bytes=0;
  for(const key of keys){
    check(typeof key==='string' && key.length<=128 && /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key));
    const name=key.toLowerCase();
    check(!headers.has(name),'Duplicate API correlation response header');
    const raw=text(field(value,key),32768);
    bytes+=name.length+Buffer.byteLength(raw);
    check(bytes<=32768 && !/[\x00-\x08\x0a-\x1f\x7f]/.test(raw));
    headers.set(name,raw);
  }
  const found=leaves(body,hidden,headers.get('content-type'));
  const sorted=[...headers.keys()].sort().map(name=>{
    const raw=headers.get(name)!;
    const eligible=apiCorrelationHeader(name);
    if(eligible && publicText(name) && /^[\x21-\x2b\x2d-\x7e]{1,4096}$/.test(raw) && publicValue(raw,4096))
      found.set('header:'+eligible,raw);
    else {
      hideValue(hidden,raw);
      if(name==='set-cookie'){
        const cookie=raw.split(';',1)[0];
        hidden.add(cookie.slice(cookie.indexOf('=')+1).trim());
      }
    }
    return [name,raw];
  });
  const location=headers.get('location');
  if(location)redirectFields(step,location,found,hidden);
  return {bytes,sorted,found};
}

/** Pure discovery over ordered, complete recordings. No captured value is
 * included in a candidate, even when several producers match a parameter. */
export function discoverApiCorrelation(yaml:string,recordings:unknown){
  text(yaml,512*1024);
  let steps:Step[];
  try {steps=apiNativePlan(yaml).steps;} catch(error) {throw Error('Invalid API correlation plan: '+(error instanceof Error?error.message.replace(/unsupported option [^.]*\./,'unsupported option.'):String(error))+'. Correlation needs one http execution with explicit request steps, or a compiled lock for sentence steps ('+miniperf+' compile).');}
  check(steps.length<=256,'API correlation supports at most 256 requests');
  const origins=steps.map(s=>origin(s.url));
  const privateValues=requestEchoes(steps,512);
  const hash=createHash('sha256').update(JSON.stringify([1,yaml]));
  let remaining=2*1024*1024;
  const runs=array(recordings,2,16).map(run=>array(run,steps.length,steps.length).map((entry,index)=>{
    const step=steps[index];
    check(entry && typeof entry==='object' && !types.isProxy(entry) &&
      [Object.prototype,null].includes(Object.getPrototypeOf(entry)));
    const hasHeaders=Object.hasOwn(entry,'responseHeaders');
    check(Reflect.ownKeys(entry).length===(hasHeaders?5:4));
    check(field(entry,'id')===step.id && field(entry,'status')===step.status,'API recording order or status differs from plan');
    const url=text(field(entry,'url'),8192),body=text(field(entry,'body'),32768);
    const headers=hasHeaders?responseHeaders(step,field(entry,'responseHeaders'),body,privateValues):undefined;
    const observation={parameters:parameters(step,url,privateValues),leaves:headers?.found??leaves(body,privateValues)};
    remaining-=Buffer.byteLength(url)+Buffer.byteLength(body)+(headers?.bytes??0);
    check(remaining>=0,'API correlation recordings exceed 2 MiB');
    hash.update(JSON.stringify([step.id,url,step.status,body,...(headers?[headers.sorted]:[])]));
    check(privateValues.size<=512,'Too many private API fields');
    return observation;
  }));

  // Index the complete vector of values across recordings, not a Cartesian
  // product of every earlier leaf and later query parameter.
  const earlier=new Map<string,Array<{producer:string;path:string}>>();
  const candidates:ApiCorrelationCandidate[]=[];
  let examined=0;
  // Check metadata, too. A server may echo credentials in a field name,
  // or concatenate one with a public identifier under an innocuous key.
  // Header names are lowercased before appearing in candidate metadata.
  const folded=new Set(Array.from(privateValues,v=>v.toLowerCase()));
  const exposed=(value:string,values=privateValues)=>{
    for(const secret of values)if(secret && value.includes(secret))return true;
    return false;
  };
  for(const [i,step] of steps.entries()){
    if(!publicText(step.id) || exposed(step.id))continue;
    function signature(kind:keyof Observation,key:string){
      const values=runs.map(run=>run[i][kind].get(key));
      if(values.some(v=>!v || privateValues.has(v)) || new Set(values).size<2)return;
      return JSON.stringify([origins[i],values]);
    }
    const first=runs[0][i];
    for(const parameter of first.parameters.keys()){
      if(!publicText(parameter) || exposed(parameter))continue;
      const key=signature('parameters',parameter);
      const matches=key && earlier.get(key);
      if(!matches || runs.some(run=>exposed(run[i].parameters.get(parameter)!)))continue;
      check((examined+=matches.length)<=128,'Too many API correlation candidates');
      const safe=matches.filter(({path})=>{
        if(path.startsWith('header:'))return !exposed(path.slice('header:'.length),folded);
        return !exposed(path.slice(path.indexOf(':')+1));
      });
      for(const {producer,path} of safe){
        const consumer=step.id;
        const id='c-'+digest(JSON.stringify([producer,path,consumer,parameter]));
        candidates.push({id,producer,path,consumer,parameter,ambiguous:safe.length>1,evidence:digest(key),
          alternatives:safe.filter(o=>o.producer!==producer||o.path!==path).map(o=>o.producer+' '+o.path)});
      }
    }
    for(const path of first.leaves.keys()){
      const key=signature('leaves',path);
      if(!key)continue;
      const matches=earlier.get(key)??[];
      matches.push({producer:step.id,path});
      earlier.set(key,matches);
    }
  }
  return {version:1 as const,digest:hash.digest('hex'),candidates};
}
