import {isDeepStrictEqual,stripVTControlCharacters} from 'node:util';
import type {SampleEvent} from '@maxoperf/miniperf-sdk';
import {z} from 'zod';
import {redactEvidenceText} from '../evidence.js';
import {redactResultText} from '../ldjson.js';
import {caseEvents,type FunctionalCase} from './functional/readers.js';
import {platformResults} from '../result-profile.js';

const count=z.int().nonnegative();
const label=z.string().refine(text=>!!text.trim());
const clock=z.iso.datetime({offset:true});
const statsSchema=z.object({
  start:clock,end:clock.optional(),duration:count.optional(),
  tests:count,passes:count,pending:count,failures:count,
});
const rowSchema=z.object({
  fullTitle:label,title:z.string().optional(),file:z.string().optional(),duration:count.nullish(),currentRetry:count.optional(),
  err:z.object({name:z.string().optional(),code:z.union([z.string(),z.number()]).optional(),
    message:z.string().optional(),stack:z.string().optional()}).optional(),
});
type Row=z.infer<typeof rowSchema>;
type Report={stats?:z.infer<typeof statsSchema>;tests?:Row[];passes?:Row[];pending?:Row[];failures?:Row[]};
const key=(row:Row)=>JSON.stringify([row.file??'',row.fullTitle]);

// The JSON reporter copies each completed test into exactly one verdict array.
// Validate those copies before projecting anything. A failed hook without a
// matching test cannot be silently dropped or attributed to a different case.
function validateReport(report:Report){
  const stats=statsSchema.parse(report.stats);
  const start=Date.parse(stats.start);
  if(!Number.isFinite(start)||start<0||stats.end!==undefined&&Date.parse(stats.end)<start||
     !stats.tests||!Array.isArray(report.tests)||stats.tests!==report.tests.length)throw Error();
  const remaining=new Map<string,Row>();
  for(const item of report.tests){
    rowSchema.parse(item);
    const id=key(item);
    if(remaining.has(id))throw Error();
    remaining.set(id,item);
  }
  for(const bucket of ['passes','pending','failures'] as const){
    const rows=report[bucket];
    if(!Array.isArray(rows)||stats[bucket]!==rows.length)throw Error();
    for(const item of rows){
      const id=key(item);
      if(!remaining.has(id)||!isDeepStrictEqual(remaining.get(id),item)||
          bucket!=='failures'&&Object.keys(item.err??{}).length)throw Error();
      remaining.delete(id);
    }
  }
  if(remaining.size)throw Error();
  return start;
}

// Mocha records a single run start, not a separate clock for every test.
// Only a running executor can supply a fallback for legacy local reporters.
export function readMochaCases(report:Report,external=false):FunctionalCase[]{
  const start=external?validateReport(report):Date.parse(report.stats?.start??'');
  const timestampMs=Number.isFinite(start)?start:Date.now();
  const failed=new Set((report.failures??[]).map(key));
  const pending=new Set((report.pending??[]).map(key));
  return (report.tests??[]).map(item=>{
    const id=key(item);
    const status=failed.has(id)?'failed':pending.has(id)?'skipped':'passed';
    return {label:item.fullTitle,...(platformResults()&&!external&&item.title&&{caseName:item.title}),status,timestampMs,elapsedMs:item.duration??null,
      ...(status==='failed'&&{failureKind:item.err?.name==='AssertionError'||item.err?.code==='ERR_ASSERTION'?'assertion':'unknown'}),
      message:item.err?.message,stacktrace:item.err?.stack};
  });
}

const isolatedSchema=z.strictObject({
  caseId:z.string().regex(/^[a-f0-9]{64}$/),failures:count,
  sample:z.strictObject({
    label,status:z.enum(['passed','failed','skipped']),timestampMs:count.max(8640000000000000),
    elapsedMs:z.number().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
    failureKind:z.enum(['assertion','unknown']).optional(),message:z.string().optional(),stacktrace:z.string().optional(),
  }),
});

function readIsolated(input:unknown):FunctionalCase[]{
  const {sample,failures}=isolatedSchema.parse(input);
  if((sample.status==='failed')!==(failures>0)||
    (failures>0)!==(sample.failureKind!==undefined)||
    (!failures&&(sample.message!==undefined||sample.stacktrace!==undefined)))throw Error();
  return [sample];
}

function safe(text:string){
  return redactResultText(redactEvidenceText(stripVTControlCharacters(text)))
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g,' ');
}

function* replay(data:Buffer,scenarioId:string,scenarioRef:string|undefined,isolated:boolean):Iterable<SampleEvent>{
  if(data.length>16*1024*1024)throw Error('Mocha report exceeds 16 MiB');
  let cases;
  try{
    const text=new TextDecoder('utf-8',{fatal:true}).decode(data);
    // Compare parsed and serialized member counts to reject duplicate keys,
    // including escaped aliases for a receipt status or a suite timestamp.
    let keys=0;
    const report=JSON.parse(text,(_,value)=>{
      if(value&&typeof value==='object'&&!Array.isArray(value))keys+=Object.keys(value).length;
      return value;
    });
    for(const match of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g))if(match[1])keys--;
    if(keys!==0)throw Error();
    cases=isolated?readIsolated(report):readMochaCases(report,true);
    for(const item of cases){
      item.label=safe(item.label);
      if(!item.label.trim())throw Error();
      if(item.message!==undefined)item.message=safe(item.message);
      if(item.stacktrace!==undefined)item.stacktrace=safe(item.stacktrace);
    }
  }catch{throw Error('Invalid or incomplete Mocha '+(isolated?'isolated ':'')+'JSON report');}
  const identity={scenarioId,...(scenarioRef!==undefined&&{scenarioRef}),executor:'mocha'};
  for(const item of cases)for(const event of caseEvents([item],identity))
    yield {...event,timestampSource:isolated?'case':'suite',evidenceAvailability:'unavailable'};
}

export function importMocha(data:Buffer,id:string,ref?:string):Iterable<SampleEvent>{
  return replay(data,id,ref,false);
}

export function importMochaIsolated(data:Buffer,id:string,ref?:string):Iterable<SampleEvent>{
  return replay(data,id,ref,true);
}
