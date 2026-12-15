import {createHash,randomUUID} from 'node:crypto';
import {open,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {mapping} from '../../plan.js';
import {redactResultText} from '../../ldjson.js';
import {boundedEvidenceSide,redactEvidenceText} from '../../evidence.js';
import type {ReplayEvent} from '../replay.js';
import type {FunctionalIdentity} from './readers.js';

type Row=Record<string,unknown>;
const codes={PASSED:'200',FAILED:'400',BROKEN:'500',SKIPPED:'300'};
const fields=['requestBody','responseBody','requestCookiesRaw'] as const;
const safe=(value:string)=>redactResultText(redactEvidenceText(value));

function selectCases(root:Row) {
  // A transaction replaces its wrapper. If multiple branches yield
  // transactions, retain all of them in report order, including repeated names.
  let count=0;
  function select(row:Row,depth:number):Row[] {
    if(depth>64 || ++count>10000)throw new Error('Functional replay tree limit exceeded');
    const children=row.subsamples??[];
    if(!Array.isArray(children))throw new Error('Invalid functional replay subsamples');
    const nested=children.flatMap(child=>select(mapping(child,'functional subsample'),depth+1));
    const transactions=nested.filter(item=>{
      if(item.path==null)return false;
      if(!Array.isArray(item.path))throw new Error('Invalid functional replay path');
      return item.path.at(-1)?.type==='transaction';
    });
    return transactions.length ? transactions : [row];
  }
  return select(root,0);
}

function parse(row:Row,root:boolean) {
  const {test_case:name,test_suite:suite,status,start_time:start,duration,error_msg:message,error_trace:trace}=row;
  if(typeof name!=='string'||!name || typeof suite!=='string'||typeof status!=='string'||!Object.hasOwn(codes,status)||
     typeof start!=='number'||start<0||!Number.isSafeInteger(Math.round(start*1000))||
     typeof duration!=='number'||duration<0||!Number.isFinite(duration*1000)||
     (message!=null&&typeof message!=='string')||(trace!=null&&typeof trace!=='string'))
    throw new Error('Invalid functional replay case');
  const label=safe(root?name.replace(/^test_\d+_/,''):name);
  if(!label)throw new Error('Invalid functional replay label');
  const extras=mapping(row.extras??{},'functional extras');
  for(const key of fields)if(extras[key]!=null && typeof extras[key]!=='string')throw new Error('Invalid functional replay body');
  return {label,caseName:safe(suite)+'.'+label,status:status as keyof typeof codes,start,
    elapsedMs:duration*1000,message:message?safe(message):undefined,trace:trace?safe(trace).slice(0,16384):undefined,extras};
}

export type ReplayCapture={directory:string; files:number; bytes:number};
async function saveExtras(capture:ReplayCapture,extras:Row){
  const paths:Record<string,string>={};
  try {
    for(const key of fields){
      const value=extras[key];
      if(typeof value!=='string'||!value)continue;
      const text=key==='requestCookiesRaw'?'[REDACTED]':boundedEvidenceSide({body:value}).body_text;
      if(!text)continue;
      capture.bytes+=Buffer.byteLength(text);
      if(++capture.files>1500 || capture.bytes>64*1024*1024)
        throw new Error('Functional replay evidence limit exceeded. Set settings.captureErrorBodies to false to replay without bodies.');
      const path=join(capture.directory,'sample-'+key+'-'+randomUUID()+'.bin');
      const file=await open(path,'wx',0o600);
      paths[key]=path;
      try {await file.writeFile(text);} finally {await file.close();}
    }
    return paths;
  }catch(error){
    await Promise.all(Object.values(paths).map(path=>rm(path,{force:true})));
    throw error;
  }
}

export async function* functionalReplay(row:Row,identity:FunctionalIdentity,source:string,
    functional:boolean,capture?:ReplayCapture):AsyncGenerator<ReplayEvent>{
  if(!functional){
    const {label,start,status,elapsedMs,message}=parse(row,true);
    if(status==='SKIPPED')return;
    const worker=row.workerID??'';
    if(typeof worker!=='string' && !Number.isSafeInteger(worker))throw new Error('Invalid functional replay worker');
    const timestamp=Math.trunc(start)*1000;
    const code=codes[status];
    yield {...identity,kind:'observation',sampleKind:'transaction',label,timestamp,timestampMs:timestamp,
      elapsedMs,concurrency:1,connectMs:0,latencyMs:0,responseCode:code,evidenceAvailability:'unavailable',
      partitionId:createHash('sha256').update(source).update(String(worker)).digest('hex'),
      outcome:status==='PASSED'?'passed':status==='FAILED'?'failed_assertion':'failed_error_code',
      ...(status!=='PASSED' && {error:{code,message:message??status}})};
    return;
  }
  const cases=selectCases(row).map(item=>parse(item,item===row));
  for(const item of cases){
    const timestamp=Math.round(item.start*1000);
    const extras=capture?await saveExtras(capture,item.extras):{};
    yield {...identity,kind:'functional-case',status:item.status.toLowerCase(),label:item.label,caseName:item.caseName,
      timestamp,timestampMs:timestamp,elapsedMs:item.elapsedMs,extras,
      evidenceAvailability:Object.keys(extras).length?'available':'unavailable',
      ...(item.message && {message:item.message}),...(item.trace && {stacktrace:item.trace})};
  }
}
