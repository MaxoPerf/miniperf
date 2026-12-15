import {isUtf8} from 'node:buffer';
import type {SampleEvent} from '@maxoperf/miniperf-sdk';
import {z} from 'zod';
import {redactEvidenceText} from '../evidence.js';

type Row = Record<string,unknown>;
const timestampPattern = z.regexes.datetime({offset:true});
const recordLimit = 64*1024*1024;

// vegeta encode -to=json produces one object per line, including an optional
// lazy-target EOF marker. Decode one record at a time, never logging its text.
export function* vegetaRows(data:Buffer):Iterable<Row> {
  let start=0;
  while(start<data.length) {
    const newline=data.indexOf(10,start);
    const bytes=data.subarray(start,newline<0?data.length:newline);
    start+=bytes.length+1;
    if(bytes.length>recordLimit)throw Error('Invalid vegeta result: record exceeds 64 MiB limit');
    if(!isUtf8(bytes))throw Error('Invalid vegeta result');
    const line=bytes.toString();
    if(!line.trim())continue;
    let row:Row;
    try {row=JSON.parse(line);}
    catch {throw Error('Invalid vegeta result');}
    if(!row||typeof row!=='object'||Array.isArray(row))throw Error('Invalid vegeta result');
    if(row.url===''&&row.method===''&&row.code===0&&row.error==='no targets to attack')continue;
    yield row;
  }
}

export function vegetaObservation(row:Row,scenarioId:string,scenarioRef?:string,labels?:ReadonlyMap<string,string>) {
  const {timestamp:time,latency,code:status,url,error}=row;
  const timestamp=typeof time==='string'&&timestampPattern.test(time)?Date.parse(time):NaN;
  if(!Number.isFinite(timestamp)||typeof latency!=='number'||!Number.isSafeInteger(latency)||latency<0||
    typeof status!=='number'||!Number.isInteger(status)||(status!==0&&(status<100||status>999))||
    typeof error!=='string'||typeof url!=='string'||url.length>8192||!/^https?:\/\/[^/\\?#]/i.test(url)||
    /[\x00-\x1f\x7f]/.test(url)||!URL.canParse(url))throw Error('Invalid vegeta result fields');
  const target=new URL(url);
  target.username=target.password=target.hash='';
  const named=labels?.get(url);
  const label=redactEvidenceText(named && named!==url ? named : target.href);
  const failed=status<200||status>=400||Boolean(error);
  const message=status?`HTTP ${status}`:'Network failure';
  // bytes_in measures the captured prefix, not necessarily response size.
  // Never publish the native error (it can include credentials), headers or body.
  return {kind:'observation',timestamp,timestampMs:timestamp,scenarioId,...(scenarioRef!==undefined&&{scenarioRef}),
    executor:'vegeta',label,sampleKind:'request',outcome:failed?'failed_error_code':'passed',elapsedMs:latency/1e6,
    evidenceAvailability:'unavailable',...(status>0&&{responseCode:String(status)}),
    ...(failed&&{error:{code:String(status),message}})} satisfies SampleEvent;
}

export function* importVegeta(data:Buffer,scenarioId:string,scenarioRef?:string):Iterable<SampleEvent> {
  let seen=false;
  for(const row of vegetaRows(data)) {
    yield vegetaObservation(row,scenarioId,scenarioRef);
    seen=true;
  }
  if(!seen)throw Error('vegeta completed without request observations');
}
