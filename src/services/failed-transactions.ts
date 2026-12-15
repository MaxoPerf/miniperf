import {randomUUID} from 'node:crypto';
import {writeFile,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import type {SampleEvent} from '@maxoperf/miniperf-sdk';
import {redactEvidenceText} from '../evidence.js';
import {shareableText} from '../artifacts.js';
import type {ResultAggregator} from '../results.js';

export interface FailedTransactionOptions {
  artifactsDir?:string; results:ResultAggregator; functionalMode?:boolean;
  output?:(message:string)=>void; warning?:(message:string)=>void;
}

type Resource={url:string;statusCode:string|null};
type Failure={msg:string;cnt:number;rc:string|null;tag:null;type:0;urls:Record<string,number>;responseBodies:never[]};
type Assertion={name:string;failureMessage:string;failures:number};
type Transaction={label:string;timestamp:number|null;duration:number|null;errors:Failure[];assertions:Assertion[];failedEmbeddedResources:Resource[]};
const seconds=(ms:unknown)=>typeof ms==='number' && Number.isFinite(ms)?ms/1000:null;
const transaction=(label:string):Transaction=>({label,timestamp:null,duration:null,errors:[],assertions:[],failedEmbeddedResources:[]});
function failure(msg:string,rc:string|null,cnt:number):Failure {
  return {msg,cnt,rc,tag:null,type:0,urls:{},responseBodies:[]};
}

// Keep the provider's optional diagnostic separate from the run verdict and
// the authoritative error stream. Never include a trace, signature or body.
export function failedTransactions(options:FailedTransactionOptions,credentials:unknown[]){
  const secrets=credentials.filter((key):key is string=>typeof key==='string' && key.length>0);
  function safe(value:unknown){
    if(typeof value!=='string')return '';
    let text=value;
    for(const secret of secrets)text=text.replaceAll(secret,'********');
    return shareableText(redactEvidenceText(text));
  }
  const cases:Transaction[]=[];
  const resources=new Map<string,Map<string,Resource>>();
  const transactionUrls=new Map<string,Map<string,number>>();
  let final:Promise<void>|undefined;
  let bytes=0;
  let overflow=false;
  function reserve(item:unknown){
    bytes+=Buffer.byteLength(JSON.stringify(item));
    if(bytes<=64*1024*1024)return true;
    overflow=true;
    cases.length=0;
    resources.clear();
    transactionUrls.clear();
    return false;
  }
  const warn=()=> (options.warning??options.output??console.warn)('Could not write failed_transactions.json');
  function observe(event:SampleEvent){
    if(overflow)return;
    if(options.functionalMode){
      if(event.kind!=='functional-case'||!['failed','broken'].includes(String(event.status)))return;
      const row=transaction(safe(event.label));
      row.timestamp=seconds(event.timestampMs??event.timestamp);
      row.duration=seconds(event.elapsedMs);
      const message=safe(event.message);
      if([event.message,event.stacktrace].some(text=>typeof text==='string'&&text.includes('AssertionError'))){
        row.assertions.push({name:'assert::'+(row.label||safe(event.scenarioRef)),failureMessage:message,failures:1});
      }else row.errors.push(failure(message,null,1));
      if(reserve(row))cases.push(row);
      return;
    }
    if(event.sampleKind==='transaction' && Array.isArray(event.failedTransactionUrls) &&
        (event.outcome==='failed_error_code' || event.kind==='replay-unclassified') &&
        event.error && typeof event.error==='object' && 'code' in event.error && 'message' in event.error){
      const {code,message}=event.error;
      if(typeof code==='string' && typeof message==='string' && typeof event.label==='string'){
        // Match the exact error identity used by the result aggregator. A repeated
        // URL counts again on the next parent, never twice on this one.
        const key=JSON.stringify([event.label,code,message].map(redactEvidenceText));
        let counts=transactionUrls.get(key);
        const seen=new Set<string>();
        for(const entry of event.failedTransactionUrls){
          if(typeof entry!=='string' || !/^https?:\/\/[^\s"'<>]+$/i.test(entry))continue;
          const url=safe(entry);
          if(seen.has(url))continue;
          seen.add(url);
          if(!counts){
            if(!reserve(key))return;
            counts=new Map();
            transactionUrls.set(key,counts);
          }
          if(!counts.has(url) && !reserve([url,1]))return;
          counts.set(url,(counts.get(url)??0)+1);
        }
      }
    }
    if(!Array.isArray(event.failedEmbeddedResources))return;
    const label=safe(event.label);
    const group=resources.get(label)??new Map<string,Resource>();
    for(const entry of event.failedEmbeddedResources){
      const resource={url:safe(entry?.url),statusCode:safe(entry?.statusCode)||null};
      const key=JSON.stringify(resource);
      if(resource.url && !group.has(key)){
        if(!reserve(resource))return;
        group.set(key,resource);
      }
    }
    resources.set(label,group);
  }
  function loadFailures(){
    const rows:Transaction[]=[];
    for(const {label,errors,assertions} of options.results.failedTransactionGroups()){
      const row=transaction(safe(label));
      row.failedEmbeddedResources=[...(resources.get(row.label)?.values()??[])];
      for(const {message,code,count} of errors){
        const msg=safe(message);
        const asserted=message.includes('AssertionError')?count:assertions.get(JSON.stringify([code,message]))??0;
        if(asserted)row.assertions.push({name:'assert::'+row.label,failureMessage:msg,failures:asserted});
        if(count>asserted){
          const error=failure(msg,safe(code)||null,count-asserted);
          const counts=transactionUrls.get(JSON.stringify([label,code,message]));
          if(counts)error.urls=Object.fromEntries(counts);
          row.errors.push(error);
        }
      }
      rows.push(row);
    }
    return rows;
  }
  async function publish(sessionId:unknown,testId:unknown){
    if(overflow){
      (options.warning??options.output??console.warn)('Skipped failed_transactions.json because collected details exceed 64 MiB');
      return;
    }
    if(!options.artifactsDir){warn();return;}
    const target=join(options.artifactsDir,'failed_transactions.json');
    const temp=target+'.'+randomUUID();
    try {
      const reportInfo={sessionId,testId:testId??null,timestamp:Date.now()/1000,type:'FAILED_TRANSACTIONS'};
      const transactions=options.functionalMode?cases:loadFailures();
      await writeFile(temp,JSON.stringify({reportInfo,transactions})+'\n',{mode:0o600,flag:'wx'});
      await rename(temp,target);
    } catch {
      await rm(temp,{force:true}).catch(()=>{});
      warn();
    }
  }
  return {onSample:observe,write:(sessionId:unknown,testId:unknown)=>final??=publish(sessionId,testId)};
}
