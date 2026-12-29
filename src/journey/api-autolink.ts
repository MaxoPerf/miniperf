import {lookup} from 'node:dns/promises';
import {fetch} from '../fetch.js';
import {isIP} from 'node:net';
import {parse,stringify} from 'yaml';
import {redactEvidenceText} from '../evidence.js';
import {discoverApiCorrelation} from './api-correlation.js';
import {approveApiCorrelation} from './api-correlation-lock.js';
import {apiCorrelationPath,apiCorrelationVariable} from './api-native-plan.js';
import {locationKey} from './api-location.js';

type Request={id:string;s:number;i:number;request:{method:string;url:string;status?:number;form?:unknown}};
type Proposal={parameter:string;producer:string;path:string};
export interface LinkProvider {
  selectCorrelation?(candidates:readonly {id:string;producer:string;path:string;consumer:string;parameter:string;ambiguous:boolean}[],signal:AbortSignal):Promise<string[]>;
  proposeLink?(evidence:{consumer:Record<string,unknown>;got:Record<string,unknown>;earlier:{id:string}[]},signal:AbortSignal):Promise<Proposal|null>;
}
class Unreachable extends Error {}
const bodyCap=32768;

const metadataHost=/^(?:metadata\.google\.internal|metadata\.goog|instance-data)\.?$/i;
/** Link-local and cloud metadata addresses: 169.254.0.0/16, fe80::/10, fd00:ec2::254, with IPv4-mapped forms. */
export function isMetadataAddress(address:string){
  const a=address.toLowerCase().replace(/^\[|\]$/g,'').replace(/^::ffff:/,'');
  return /^169\.254\./.test(a)||/^fe[89ab][0-9a-f]:/.test(a)||/^fd00:0?ec2:(?:0:)*(?:0*:)?0*254$/.test(a)||a==='fd00:ec2::254';
}
async function refusesOrigin(url:string){
  const host=new URL(url).hostname;
  if(metadataHost.test(host))return true;
  if(isIP(host.replace(/^\[|\]$/g,'')))return isMetadataAddress(host);
  try{return (await lookup(host,{all:true})).some(({address})=>isMetadataAddress(address));}catch{return false;}
}
/** Read at most the cap; a longer body is dropped, not truncated. */
async function readCapped(res:Response){
  if(!res.body)return '';
  const reader=res.body.getReader(),chunks:Uint8Array[]=[];
  let size=0;
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    size+=value.byteLength;
    if(size>bodyCap){await reader.cancel().catch(()=>{});return '';}
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const secretKey=/token|secret|password|authorization|cookie|session|api[-_]?key/i;
/** For saved recordings only: values under credential-looking JSON keys become [redacted]. Bodies used as evidence are untouched. */
export function redactRecordings(recordings:unknown):unknown{
  const walk=(node:unknown):unknown=>Array.isArray(node)?node.map(walk):node&&typeof node==='object'?
    Object.fromEntries(Object.entries(node).map(([k,x])=>[k,secretKey.test(k)&&x!==null&&typeof x!=='object'?'[redacted]':walk(x)])):node;
  const body=(text:unknown)=>{if(typeof text!=='string')return text;try{return JSON.stringify(walk(JSON.parse(text)));}catch{return text;}};
  return Array.isArray(recordings)?recordings.map(run=>Array.isArray(run)?run.map(e=>e&&typeof e==='object'?{...e,body:body(e.body)}:e):run):recordings;
}
type Seen={id:string;method:string;url:string;status:number;body:string;cookies:Map<string,string[]>};

// A proposal may name a cookie, never its value. The probe reads the value locally, like the k6 runtime does:
// exactly one Set-Cookie of that name, one printable token without separators.
const cookiePath=/^setCookie:(.+)$/;
function cookieValue(cookies:Map<string,string[]>,path:string){
  const name=cookiePath.exec(path)?.[1];
  const found=name&&locationKey(name)?cookies.get(name):undefined;
  return found?.length===1&&/^[\x21-\x7e]{1,4096}$/.test(found[0])&&!/[;,]/.test(found[0])?found[0]:undefined;
}
function setCookies(res:Response){
  const cookies=new Map<string,string[]>();
  for(const line of res.headers.getSetCookie?.()??[]){
    const pair=line.split(';',1)[0],at=pair.indexOf('=');
    if(at>0)cookies.set(pair.slice(0,at).trim(),[...cookies.get(pair.slice(0,at).trim())??[],pair.slice(at+1).trim()]);
  }
  return cookies;
}
function proposedValue(seen:Seen,path:string){
  return cookiePath.test(path)?cookieValue(seen.cookies,path):valueAt(seen.body,path);
}

function valueAt(body:string,path:string){
  const parts=apiCorrelationPath(path);
  if(!parts)return;
  let node:unknown;
  try {node=JSON.parse(body);} catch {return;}
  for(const part of parts){
    if(!node||typeof node!=='object'||!Object.hasOwn(node,part))return;
    node=(node as Record<string|number,unknown>)[part];
  }
  return typeof node==='string'&&node||typeof node==='number'?String(node):undefined;
}

/**
 * Probe the compiled requests twice against the target. Where a request fails because it lacks a value an
 * earlier response holds, ask the compile provider which field fills which parameter, then keep the link only
 * when the rule-based detector confirms the value changes between the two passes. Never throws for a
 * target that misbehaves or cannot be reached (refused, DNS failure, 10 s timeout): it returns no link and warns once.
 */
export async function linkResponses(requests:Request[],provider:LinkProvider,signal:AbortSignal,
  {send=fetch,recordings:supplied}:{send?:typeof fetch;recordings?:unknown}={}){
  const warnings:string[]=[];
  const none={recordings:undefined as unknown,links:[] as {s:number;i:number;extract:Record<string,unknown>;query:Record<string,string>}[],summary:[] as string[],warnings,probes:0};
  if(supplied!==undefined&&!Array.isArray(supplied))throw Error('Expected correlation recordings as an array of recorded visits');
  if(requests.length<2)return none;
  if(requests.some(({request:r})=>!['GET','POST'].includes(r.method)||r.form!==undefined||r.status===undefined)){
    warnings.push('Not linking responses: probing needs GET or POST requests with a stated status and no form data.');
    return none;
  }
  if(!supplied){
    const targets=[...new Set(requests.map(({request:r})=>r.method+' '+new URL(r.url).origin+new URL(r.url).pathname))];
    for(const {request:r} of requests)if(await refusesOrigin(r.url)){
      warnings.push('Not linking responses: '+new URL(r.url).origin+' is a link-local or metadata address and is never probed.');
      return none;
    }
    process.stderr.write('Probing '+targets.join(' and ')+' to link responses. Omit --correlate to skip.\n');
  }
  const temp=requests.map((_,n)=>'step-'+(n+1));
  const proposals=new Map<number,{parameter:string;producer:number;path:string}>();
  let probes=0;
  async function call(r:Request['request'],url:string):Promise<Omit<Seen,'id'|'method'>>{
    probes++;
    let res:Response,body:string;
    try {
      res=await send(url,{method:r.method,redirect:'manual',signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
      body=await readCapped(res);
    } catch(error) {
      signal.throwIfAborted();
      throw new Unreachable(new URL(url).origin+' did not answer ('+(error instanceof Error?error.message:String(error))+')');
    }
    return {url,status:res.status,body,cookies:setCookies(res)};
  }
  async function pass():Promise<Seen[]|undefined>{
    const seen:Seen[]=[];
    for(const [k,{id,request}] of requests.entries()){
      signal.throwIfAborted();
      const build=()=>{
        const url=new URL(request.url);
        const link=proposals.get(k);
        if(link)url.searchParams.set(link.parameter,proposedValue(seen[link.producer],link.path)??'');
        return url.href;
      };
      let res=await call(request,build());
      if(res.status!==request.status&&!proposals.has(k)&&provider.proposeLink){
        let found:Proposal|null=null;
        try {
          found=await provider.proposeLink({
            consumer:{id:temp[k],method:request.method,url:request.url,expectedStatus:request.status},
            got:{status:res.status,body:redactEvidenceText(res.body).slice(0,2000)},
            earlier:seen.map((s,n)=>({id:temp[n],method:s.method,url:s.url,status:s.status,body:redactEvidenceText(s.body).slice(0,4000),
              jarNames:[...s.cookies.keys()].filter(locationKey)})),
          },signal);
        } catch {signal.throwIfAborted();}
        const producer=temp.indexOf(found?.producer??'');
        if(found&&producer>=0&&producer<k&&proposedValue(seen[producer],found.path)!==undefined){
          proposals.set(k,{parameter:found.parameter,producer,path:found.path});
          res=await call(request,build());
        }
      }
      if(res.status!==request.status){
        warnings.push(id+': answered '+res.status+', expected '+request.status+'. Responses were not linked.');
        return;
      }
      seen.push({id:temp[k],method:request.method,...res});
    }
    return seen;
  }
  let first:Seen[]|undefined,second:Seen[]|undefined;
  try {
    first=supplied?undefined:await pass();
    second=first&&proposals.size?await pass():undefined;
  } catch(error) {
    if(!(error instanceof Unreachable))throw error;
    warnings.push('Responses were not linked: '+error.message+'.');
    none.probes=probes;
    return none;
  }
  none.probes=probes;
  if(!supplied&&(!first||!proposals.size||!second))return none;
  const yaml=stringify({version:1,execution:[{executor:'http',scenario:'s',concurrency:1,iterations:1}],
    scenarios:{s:{steps:requests.map(({request:r},n)=>({id:temp[n],request:{method:r.method,url:r.url,status:r.status}}))}}});
  const byLockId=new Map(requests.map((r,n)=>[r.id,temp[n]]));
  const recordings=supplied?(Array.isArray(supplied)?supplied:[]).map(run=>Array.isArray(run)?run.map(entry=>
      entry&&typeof entry==='object'&&typeof entry.id==='string'?{...entry,id:byLockId.get(entry.id)??entry.id}:entry):run)
    :[first!,second!].map(run=>run.map(({id,url,status,body})=>({id,url,status,body})));
  // Saved recordings name each step by its compiled step id, so they can be supplied again later.
  if(!supplied)none.recordings=[first!,second!].map(run=>run.map(({url,status,body},n)=>({id:requests[n].id,url,status,body})));
  let plan;
  try {plan=discoverApiCorrelation(yaml,recordings);}
  catch(error) {warnings.push('Responses were not linked: '+(error instanceof Error?error.message:String(error)));return none;}
  const chosen=[];
  if(supplied){
    const picked=new Set(plan.candidates.filter(c=>!c.ambiguous).map(c=>c.id));
    const unclear=plan.candidates.filter(c=>c.ambiguous);
    if(unclear.length&&provider.selectCorrelation)
      for(const id of await provider.selectCorrelation(unclear,signal))picked.add(id);
    chosen.push(...plan.candidates.filter(c=>picked.has(c.id)));
  }
  const byCookie:{k:number;name:string;variable:string;link:{parameter:string;producer:number;path:string}}[]=[];
  for(const [k,link] of supplied?[]:proposals){
    if(cookiePath.test(link.path)){
      // The value must be fresh on every run and the producer and consumer must share an origin; no value reaches the lock.
      const [a,b]=[cookieValue(first![link.producer].cookies,link.path),cookieValue(second![link.producer].cookies,link.path)];
      const name=cookiePath.exec(link.path)![1],sameOrigin=new URL(requests[link.producer].request.url).origin===new URL(requests[k].request.url).origin;
      const variable=('jar_'+name.replace(/[^A-Za-z0-9_]/g,'_')).slice(0,64);
      if(a&&b&&a!==b&&sameOrigin&&locationKey(link.parameter)&&apiCorrelationVariable(variable))byCookie.push({k,name,variable,link});
      else warnings.push(requests[k].id+': cookie '+name+' did not change between the two runs, is not a single public value, or cannot feed '+link.parameter+'. Not linked.');
      continue;
    }
    const hit=plan.candidates.find(c=>c.consumer===temp[k]&&c.parameter.toLowerCase()===link.parameter.toLowerCase()&&
      (!c.ambiguous||c.producer===temp[link.producer]&&c.path===link.path));
    if(hit)chosen.push(hit);
    else warnings.push(requests[k].id+': '+link.parameter+' did not change between the two runs or could not be traced to one earlier response. Not linked.');
  }
  // A compiled lock has no XML or HTML selector. Those links are approved on a native API plan (miniperf correlation), not here.
  for(let n=chosen.length-1;n>=0;n--)if(/^(?:xml|html):/.test(chosen[n].path)){
    warnings.push(chosen[n].consumer+': '+chosen[n].path+' links only in a native API plan. Not linked into the compiled lock.');
    chosen.splice(n,1);
  }
  if(!chosen.length&&!byCookie.length)return none;
  if(chosen.length){
    const approved=approveApiCorrelation(yaml,recordings,plan.digest,chosen.map(c=>c.id),{acceptAmbiguous:true});
    const steps=(parse(approved.yaml) as {scenarios:{s:{steps:{request:{extract?:Record<string,unknown>;query?:Record<string,string>}}[]}}}).scenarios.s.steps;
    for(const [n,{s,i}] of requests.entries()){
      const {extract,query}=steps[n].request;
      if(extract||query)none.links.push({s,i,extract:extract??{},query:query??{}});
    }
  }
  for(const {k,name,variable,link} of byCookie){
    const into=(n:number)=>{
      const {s,i}=requests[n];
      let found=none.links.find(l=>l.s===s&&l.i===i);
      if(!found)none.links.push(found={s,i,extract:{},query:{}});
      return found;
    };
    into(link.producer).extract[variable]={cookie:name};
    into(k).query[link.parameter]='${'+variable+'}';
    none.summary.push('Linked '+requests[link.producer].id+' → '+requests[k].id+': cookie '+name+' → query '+link.parameter+' (by name; the value is never shown to the compile provider)');
  }
  for(const c of chosen){
    const from=requests[temp.indexOf(c.producer)],to=requests[temp.indexOf(c.consumer)];
    none.summary.push('Linked '+from.id+' → '+to.id+': '+c.path+' → query '+c.parameter+(c.ambiguous?' (ambiguous, confirmed by the compile provider)':''));
  }
  return none;
}
