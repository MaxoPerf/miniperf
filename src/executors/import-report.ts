import {createHash} from 'node:crypto';
import type {SampleEvent} from '@maxoperf/miniperf-sdk';
import {inferVersion,validate} from '../schemas/index.js';

/** Report versions this reader accepts: the portable external-report schemaVersion values 1, 2 and 3. */
export const reportSchemaVersions=Object.freeze([1,2,3]);
type Bucket={timestamp:number;kind:'transaction'|'step'|'request';transaction:string;step?:string;outcome:string;count:number;sumRtMs:number;rtHist:Record<string,number>};
type Row=Record<string,any>;
const failures=['failed_assertion','failed_error_code'];

function fold(into:Row,row:Row){
  into.count+=row.count;into.sum_rt_ms+=row.sum_rt_ms;into.sumsq_rt_ms+=row.sumsq_rt_ms;
  into.min_rt_ms=Math.min(into.min_rt_ms,row.min_rt_ms);into.max_rt_ms=Math.max(into.max_rt_ms,row.max_rt_ms);
  for(const [ms,n] of Object.entries(row.rt_hist as Record<string,number>))into.rt_hist[ms]=(into.rt_hist[ms]??0)+n;
  if(row.response_code_counts)for(const [code,n] of Object.entries(row.response_code_counts as Record<string,number>))
    (into.response_code_counts??={})[code]=(into.response_code_counts[code]??0)+n;
}
const empty=(row:Row,label:string,outcome:string):Row=>({...row,label,outcome,count:0,sum_rt_ms:0,sumsq_rt_ms:0,min_rt_ms:Infinity,max_rt_ms:0,rt_hist:{},response_code_counts:undefined});
const clean=(row:Row)=>Object.fromEntries(Object.entries(row).filter(([,v])=>v!==undefined));

/** The all-outcome row hosts write beside the outcome rows, from which readers take rates. */
function blended(parts:Row[]):Row{
  const all=empty(parts[0]!,parts[0]!.label,'all');
  let passed=0;
  for(const part of parts){fold(all,part);if(part.outcome==='passed')passed+=part.count;}
  const mean=all.sum_rt_ms/all.count;
  return clean({...all,elapsed:mean,throughput:all.count,succ:passed,fail:all.count-passed,avg_rt:mean/1000,
    stdev_rt:Math.sqrt(Math.max(0,all.sumsq_rt_ms/all.count-mean*mean))/1000});
}
function failureRow(row:Row,message:string):Row{
  const step=row.sample_kind!=='transaction';
  return {schema_version:1,source_kind:'error',aggregation:'1s',timestamp:row.timestamp,scenario_id:row.scenario_id,scenario_ref:row.scenario_ref,
    executor:row.executor,label:row.label,...(step&&{sample_kind:row.sample_kind,step_label:row.step_label}),
    responseCode:row.outcome==='failed_error_code'?'imported':'',responseMessage:message,
    errorType:row.outcome==='failed_assertion'?'assertion':'error',sample_count:row.count,success:false,throughput:row.count,fail:row.count,elapsed:0,avg_rt:0};
}

/**
 * Re-import a portable report as aggregate KPI rows. Labels stay the report's own digests, because the
 * report never carried names. The report keeps no sum of squares, minimum or maximum, so those come
 * from the recorded timing bins: counts, outcomes and percentiles are exact, spread is approximate.
 */
export function* importReport(data:Buffer,scenarioId:string,scenarioRef?:string):Iterable<SampleEvent>{
  let report:Record<string,unknown>;
  try{report=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data));}catch{throw Error('Invalid portable report JSON');}
  if(typeof report!=='object'||report===null||!reportSchemaVersions.includes(report.schemaVersion as number))
    throw Error('Unsupported portable report version '+String((report as any)?.schemaVersion)+'; supported: '+reportSchemaVersions.join(', '));
  const problems=validate('external-report','1.0.0',report);
  if(problems.length)throw Error('Invalid portable report: '+problems[0]);
  const {contentSha256,...body}=report;
  if(createHash('sha256').update(JSON.stringify(body)).digest('hex')!==contentSha256)throw Error('Portable report content digest does not match');
  const buckets=report.buckets as Bucket[];
  if(!buckets.length)throw Error('Portable report contains no measurements');
  const named:Row[]=[],combined=new Map<string,Row>();
  for(const bucket of buckets){
    if(!Number.isInteger(bucket.timestamp)||bucket.timestamp<0||!Number.isFinite(bucket.count)||bucket.count<=0||!['passed','failed_error_code','failed_assertion'].includes(bucket.outcome))
      throw Error('Invalid portable report bucket');
    const bins=Object.entries(bucket.rtHist).map(([ms,n])=>[Number(ms),n] as const);
    if(!bins.length||bins.some(([ms,n])=>!Number.isFinite(ms)||ms<0||!Number.isFinite(n)||n<=0)||bins.reduce((sum,[,n])=>sum+n,0)!==bucket.count)
      throw Error('Portable report timing bins disagree with the sample count');
    const row:Row=clean({schema_version:1,scenario_id:scenarioId,scenario_ref:scenarioRef??scenarioId,executor:'external-results-loader',
      timestamp:bucket.timestamp,label:bucket.transaction,source_kind:'kpi',sample_kind:bucket.kind,
      step_label:bucket.kind!=='transaction'&&bucket.step!==undefined?bucket.step:'',outcome:bucket.outcome,count:bucket.count,
      elapsed:bucket.sumRtMs/bucket.count,sum_rt_ms:bucket.sumRtMs,sumsq_rt_ms:bins.reduce((sum,[ms,n])=>sum+n*ms*ms,0),
      min_rt_ms:Math.min(...bins.map(([ms])=>ms)),max_rt_ms:Math.max(...bins.map(([ms])=>ms)),rt_hist:bucket.rtHist,
      response_code_counts:bucket.outcome==='failed_error_code'?{imported:bucket.count}:undefined});
    const errors=validate('scenario-kpi',inferVersion('scenario-kpi',row),row);
    if(errors.length)throw Error('Invalid report row: '+errors[0]);
    named.push(row);
    const key=JSON.stringify([row.timestamp,row.sample_kind,row.step_label,row.outcome]);
    const all=combined.get(key)??empty(row,'COMBINED',row.outcome);
    combined.set(key,all);
    fold(all,row);
  }
  // Group the rows of each label and second to derive their all-outcome rows. The COMBINED roll-up repeats that per second.
  const rolled:Row[]=[...combined.values()].map(row=>({...row,elapsed:row.sum_rt_ms/row.count}));
  const groups=new Map<string,Row[]>(),rollup=new Map<string,Row[]>();
  for(const [list,source] of [[groups,named],[rollup,rolled]] as const)
    for(const row of source){
      const key=JSON.stringify([row.timestamp,row.sample_kind,row.step_label,row.label]);
      list.set(key,[...(list.get(key)??[]),row]);
    }
  const kpis:Row[]=[...named,...rolled,...[...groups.values(),...rollup.values()].map(blended)];
  for(const row of kpis){
    const errors=validate('scenario-kpi',inferVersion('scenario-kpi',row),row);
    if(errors.length)throw Error('Invalid report row: '+errors[0]);
    yield {kind:'replay-aggregate',timestamp:row.timestamp*1000,evidenceAvailability:'unavailable',row:clean(row)};
    if(failures.includes(row.outcome)){
      // A report keeps failure counts but no messages. Say so rather than invent a reason.
      const error=failureRow(row,'Failure recorded in the imported report');
      const issues=validate('scenario-error',inferVersion('scenario-error',error),error);
      if(issues.length)throw Error('Invalid report error row: '+issues[0]);
      yield {kind:'replay-error',timestamp:row.timestamp*1000,evidenceAvailability:'unavailable',row:error};
    }
  }
}
