import {createHash} from 'node:crypto';
import {types} from 'node:util';
import {redactProviderText} from '../assistant/provider.js';
import {redactEvidenceText} from '../evidence.js';
import {apiCorrelationKey,apiNativePlan,type ApiNativePlan} from './api-native-plan.js';

export interface ApiCorrelationCandidate {
  id:string;
  producer:string;
  path:string;
  consumer:string;
  parameter:string;
  ambiguous:boolean;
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
  return value.length>0 && value.length<=1024 && !/[\x00-\x1f\x7f]|\$\{/.test(value) &&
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

// JSON.parse retains only the last occurrence of a member. Scan the key
// tokens first, decoding each quoted key so e.g. "id" and "\u0069d" match.
// Leave syntax validation to JSON.parse and never include input in errors.
export function parseCorrelationJson(raw:string):unknown {
  const stack:Array<Set<string>|null>=[];
  // A complete set of 16 visits to 256 requests has 16,384 keys.
  let keys=0,containers=0;
  try {
    for(let i=0;i<raw.length;i++){
      const token=raw[i];
      if(token==='{'||token==='['){
        if(stack.length>=32||++containers>32768)throw Error();
        stack.push(token==='{'?new Set():null);
      }else if(token==='}'||token===']')stack.pop();
      else if(token==='"'){
        const start=i;
        while(++i<raw.length && raw[i]!=='"')if(raw[i]==='\\')i++;
        const end=i+1;
        while(i+1<raw.length && /[ \t\r\n]/.test(raw[i+1]))i++;
        if(raw[i+1]!==':')continue;
        const object=stack.at(-1);
        if(!object||++keys>32768)throw Error();
        const key:string=JSON.parse(raw.slice(start,end));
        if(object.has(key))throw Error();
        object.add(key);
      }
    }
    return JSON.parse(raw);
  } catch {throw Error('Invalid API correlation JSON or duplicate key');}
}

function leaves(body:string,privateValues:Set<string>):Values {
  const found:Values=new Map();
  if(!/^\s*[\[{]/.test(body))return found;
  const data=parseCorrelationJson(body);
  let nodes=4096;
  function scan(item:unknown,path:string,hidden:boolean,depth:number){
    check(depth<=16 && --nodes>=0,'API correlation JSON exceeds inspection limits');
    if(typeof item==='string'){
      if(hidden){
        privateValues.add(item);
        privateValues.add(item.replace(/^(?:bearer|basic)\s+/i,''));
      }else if(path && path.length<=128 && publicText(item))found.set(path,item);
    }else if(Array.isArray(item)){
      for(const child of item)scan(child,'',hidden,depth+1);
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

/** Pure discovery over ordered, complete recordings. No captured value is
 * included in a candidate, even when several producers match a parameter. */
export function discoverApiCorrelation(yaml:string,recordings:unknown){
  text(yaml,512*1024);
  let steps:Step[];
  try {steps=apiNativePlan(yaml).steps;} catch {throw Error('Invalid API correlation plan');}
  check(steps.length<=256,'API correlation supports at most 256 requests');
  const origins=steps.map(s=>origin(s.url));
  const privateValues=new Set<string>();
  const hash=createHash('sha256').update(JSON.stringify([1,yaml]));
  let remaining=2*1024*1024;
  const runs=array(recordings,2,16).map(run=>array(run,steps.length,steps.length).map((entry,index)=>{
    const step=steps[index];
    check(entry && typeof entry==='object' && !types.isProxy(entry) &&
      [Object.prototype,null].includes(Object.getPrototypeOf(entry)) && Reflect.ownKeys(entry).length===4);
    check(field(entry,'id')===step.id && field(entry,'status')===step.status,'API recording order or status differs from plan');
    const url=text(field(entry,'url'),8192),body=text(field(entry,'body'),32768);
    remaining-=Buffer.byteLength(url)+Buffer.byteLength(body);
    check(remaining>=0,'API correlation recordings exceed 2 MiB');
    hash.update(JSON.stringify([step.id,url,step.status,body]));
    const observation={parameters:parameters(step,url,privateValues),leaves:leaves(body,privateValues)};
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
  const exposed=(value:string)=>{
    for(const secret of privateValues)if(secret && value.includes(secret))return true;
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
      const safe=matches.filter(m=>!exposed(m.path));
      for(const {producer,path} of safe){
        const consumer=step.id;
        const id='c-'+digest(JSON.stringify([producer,path,consumer,parameter]));
        candidates.push({id,producer,path,consumer,parameter,ambiguous:safe.length>1});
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
