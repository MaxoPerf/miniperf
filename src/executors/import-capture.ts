import {stripVTControlCharacters} from 'node:util';
import type {SampleEvent} from '@maxoperf/miniperf-sdk';
import {redactEvidenceText} from '../evidence.js';
import {redactResultText} from '../ldjson.js';
import {validate} from '../schemas/index.js';

/** Portable capture: one JSON header line, then one observation per line. Stream-only producers write it; any host reads it offline. */
export const captureFormat='miniperf-capture';
export const captureVersions=Object.freeze([1]);
export type CaptureRecord={
  timestamp:number; sampleKind:'transaction'|'step'|'request'; label:string; stepLabel?:string;
  outcome:'passed'|'failed_error_code'|'failed_assertion'; elapsedMs:number;
  responseCode?:string; bytes?:number; connectMs?:number; latencyMs?:number; error?:{code:string;message:string};
};
const kinds=['transaction','step','request'],outcomes=['passed','failed_error_code','failed_assertion'];
const allowed=new Set(['timestamp','sampleKind','label','stepLabel','outcome','elapsedMs','responseCode','bytes','connectMs','latencyMs','error']);
const safe=(text:string)=>redactResultText(redactEvidenceText(stripVTControlCharacters(text))).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g,' ');
const number=(value:unknown,name:string)=>{
  if(typeof value!=='number'||!Number.isFinite(value)||value<0)throw Error('Capture field '+name+' must be a nonnegative number');
  return value;
};
const text=(value:unknown,name:string,max=256)=>{
  if(typeof value!=='string'||!value.trim()||value.length>max)throw Error('Capture field '+name+' must be 1–'+max+' characters');
  return safe(value);
};
/** Validate one record against capture version 1. Unknown fields are rejected, never ignored. */
export function captureRecord(value:unknown):CaptureRecord{
  if(typeof value!=='object'||value===null||Array.isArray(value))throw Error('Capture record must be an object');
  const row=value as Record<string,unknown>;
  for(const key of Object.keys(row))if(!allowed.has(key))throw Error('Unknown capture field '+key);
  if(!kinds.includes(row.sampleKind as string))throw Error('Capture sampleKind must be transaction, step or request');
  if(!outcomes.includes(row.outcome as string))throw Error('Capture outcome must be passed, failed_error_code or failed_assertion');
  const out:CaptureRecord={timestamp:number(row.timestamp,'timestamp'),sampleKind:row.sampleKind as CaptureRecord['sampleKind'],
    label:text(row.label,'label'),outcome:row.outcome as CaptureRecord['outcome'],elapsedMs:number(row.elapsedMs,'elapsedMs')};
  if(out.sampleKind==='step')out.stepLabel=text(row.stepLabel,'stepLabel');
  else if(row.stepLabel!==undefined)throw Error('Capture stepLabel needs sampleKind step');
  if(row.responseCode!==undefined)out.responseCode=text(row.responseCode,'responseCode',32);
  for(const key of ['bytes','connectMs','latencyMs'] as const)if(row[key]!==undefined)out[key]=number(row[key],key);
  if(row.error!==undefined){
    const error=row.error as Record<string,unknown>;
    if(out.outcome==='passed'||typeof error!=='object'||error===null||Object.keys(error).some(k=>k!=='code'&&k!=='message'))
      throw Error('Capture error belongs to a failed sample with a code and message');
    out.error={code:typeof error.code==='string'?safe(error.code).slice(0,64):'',message:text(error.message,'error.message',4096)};
  }
  return out;
}
/** Serialize records as a capture file. */
export function writeCapture(records:Iterable<CaptureRecord>):string{
  const lines=[JSON.stringify({format:captureFormat,version:1})];
  for(const record of records)lines.push(JSON.stringify(captureRecord(record)));
  return lines.join('\n')+'\n';
}
export function* importCapture(data:Buffer,scenarioId:string,scenarioRef?:string):Iterable<SampleEvent>{
  let content:string;
  try{content=new TextDecoder('utf-8',{fatal:true}).decode(data);}catch{throw Error('Invalid capture encoding');}
  if(!content.endsWith('\n'))throw Error('Capture has an incomplete final line');
  const [head,...rest]=content.slice(0,-1).split('\n');
  let header:unknown;
  try{header=JSON.parse(head!);}catch{throw Error('Invalid capture header');}
  const meta=header as Record<string,unknown>;
  if(typeof meta!=='object'||meta===null||meta.format!==captureFormat)throw Error('Not a '+captureFormat+' file');
  if(!captureVersions.includes(meta.version as number))
    throw Error('Unsupported '+captureFormat+' version '+String(meta.version)+'; supported: '+captureVersions.join(', '));
  if(Object.keys(meta).some(key=>key!=='format'&&key!=='version'))throw Error('Unknown capture header field');
  if(!rest.length)throw Error('Capture contains no samples');
  for(const [index,line] of rest.entries()){
    let value:unknown;
    try{value=JSON.parse(line);}catch{throw Error('Invalid capture record on line '+(index+2));}
    // The published schema and the reader's own checks must agree.
    if(validate('portable-capture','1.0.0',value).length)throw Error('Invalid capture record on line '+(index+2));
    const row=captureRecord(value);
    yield {kind:'observation',timestamp:row.timestamp,timestampMs:row.timestamp,scenarioId,...(scenarioRef!==undefined&&{scenarioRef}),
      executor:'external-results-loader',label:row.label,sampleKind:row.sampleKind,...(row.stepLabel!==undefined&&{stepLabel:row.stepLabel}),
      outcome:row.outcome,elapsedMs:row.elapsedMs,...(row.responseCode!==undefined&&{responseCode:row.responseCode}),
      ...(row.bytes!==undefined&&{bytes:row.bytes}),...(row.connectMs!==undefined&&{connectMs:row.connectMs}),
      ...(row.latencyMs!==undefined&&{latencyMs:row.latencyMs}),...(row.error&&{error:row.error}),evidenceAvailability:'unavailable'};
  }
}
