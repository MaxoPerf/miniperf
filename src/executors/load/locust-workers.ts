import {createHash} from 'node:crypto';
import type {GaugeReading} from '../../kpi-gauges.js';
import {stripVTControlCharacters} from 'node:util';
import {isObject} from '../../plan.js';
import {redactEvidenceText} from '../../evidence.js';
import {redactResultText} from '../../ldjson.js';
import {platformResults} from '../../result-profile.js';

type Bucket={timestamp:number;label:string;count:number;fail:number;bytes:number;sum:number|null;
  concurrency:number;gauges:Map<string,GaugeReading>;errors:Map<string,number>};
function integer(value:unknown){
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)throw Error('Invalid Locust worker count');
  return value;
}
function mapping(value:unknown,field:string){
  if(!isObject(value))throw Error(field+' must be a mapping');
  return value;
}
function name(value:unknown){
  if(typeof value!=='string'||!value)throw Error('Invalid Locust worker name');
  return value;
}

function safeText(value:string){
  return redactResultText(redactEvidenceText(stripVTControlCharacters(value))).replace(/[\x00-\x1f\x7f-\x9f]/g,' ');
}

// Locust resets worker statistics after each report. A worker can report
// the same second repeatedly, including a final delta during shutdown.
export class LocustWorkers {
  private buckets=new Map<string,Bucket>();
  private labels=new Map<string,string>();
  private combined=new Map<number,boolean>();
  private invalid=false;
  private sequence=0;
  private size=0;
  constructor(private readonly partition:string){}
  add(report:Record<string,unknown>){
    // postProcess can drain again after a failed check. Never expose
    // partially updated buckets from a rejected worker delta.
    if(this.invalid)throw Error('Invalid Locust worker stream');
    this.invalid=true;
    this.size+=Buffer.byteLength(JSON.stringify(report));
    if(this.size>64*1024*1024)throw Error('Locust worker reports exceed 64 MiB');
    if(report.kind!=='worker'||!Array.isArray(report.stats))throw Error('Expected Locust worker report');
    const partition_id=createHash('sha256').update(JSON.stringify([this.partition,name(report.worker)])).digest('hex');
    const value=integer(report.users),sequence=++this.sequence;
    const errors=Object.values(mapping(report.errors,'Locust worker errors')).map(raw=>{
      const e=mapping(raw,'Locust worker error');
      return {method:name(e.method),label:name(e.name),message:safeText(name(e.error)),left:integer(e.occurrences)};
    });
    let requests=0;
    for(const raw of report.stats){
      const stat=mapping(raw,'Locust worker statistics');
      const rawLabel=name(stat.name),method=name(stat.method),label=safeText(rawLabel);
      // A sanitized label is the persistent identity. Never conflate two
      // source names, even if workers reported them in different seconds.
      const digest=createHash('sha256').update(JSON.stringify(rawLabel)).digest('hex');
      if(!label.trim()||(this.labels.has(label)&&this.labels.get(label)!==digest))
        throw Error('Invalid or conflicting Locust worker label');
      this.labels.set(label,digest);
      const total=integer(stat.num_requests),bytes=integer(stat.total_content_length);
      const missing=stat.num_none_requests===undefined?0:integer(stat.num_none_requests);
      if(missing>total)throw Error('Invalid Locust worker missing duration count');
      const duration=stat.total_response_time;
      if(typeof duration!=='number'||!Number.isFinite(duration)||duration<0)throw Error('Invalid Locust worker duration');
      const failures=mapping(stat.num_fail_per_sec,'Locust worker failures');
      const counts=mapping(stat.num_reqs_per_sec,'Locust worker requests');
      if(Object.keys(failures).some(second=>!Object.hasOwn(counts,second)))
        throw Error('Unmatched Locust worker failure second');
      let seen=0,failed=0;
      for(const [second,n] of Object.entries(counts)){
        const timestamp=integer(Number(second)),count=integer(n),fail=Object.hasOwn(failures,second)?integer(failures[second]):0;
        if(!count||seen+count>total||fail>count||String(timestamp)!==second||timestamp>8640000000000)
          throw Error('Inconsistent Locust worker second');
        const combined=label==='COMBINED';
        if(this.combined.has(timestamp)&&this.combined.get(timestamp)!==combined)
          throw Error('Overlapping COMBINED and named Locust worker samples');
        this.combined.set(timestamp,combined);
        const key=JSON.stringify([timestamp,label]);
        const b:Bucket=this.buckets.get(key)??{timestamp,label,count:0,fail:0,bytes:0,sum:0,concurrency:0,gauges:new Map(),errors:new Map()};
        this.buckets.set(key,b);
        b.count=integer(b.count+count);
        b.fail+=fail;
        b.concurrency=integer(b.concurrency-(b.gauges.get(partition_id)?.value??0)+value);
        b.gauges.set(partition_id,{partition_id,timestamp_ms:timestamp*1000,sequence,value});
        // Only counts have per-second precision. Apportion report totals
        // cumulatively to conserve every byte without inventing a histogram.
        const part=Math.round(bytes*((seen+count)/total))-Math.round(bytes*(seen/total));
        b.bytes=integer(b.bytes+part);
        b.sum=b.sum===null||missing?null:b.sum+duration*(count/total);
        if(b.sum!==null&&!Number.isFinite(b.sum))throw Error('Invalid cumulative Locust worker duration');
        let remaining=fail;
        for(const e of errors){
          if(!remaining)break;
          if(!e.left||e.label!==rawLabel||e.method!==method)continue;
          const used=Math.min(e.left,remaining);
          b.errors.set(e.message,(b.errors.get(e.message)??0)+used);
          e.left-=used;remaining-=used;
        }
        if(remaining)throw Error('Missing Locust worker failure detail');
        seen+=count;failed+=fail;
      }
      if(seen!==total||failed!==integer(stat.num_failures))throw Error('Inconsistent Locust worker totals');
      requests=integer(requests+seen);
    }
    if(errors.some(e=>e.left))throw Error('Unmatched Locust worker failures');
    this.invalid=false;
    return requests;
  }
  *finish(scenario_id:string,scenario_ref:string){
    if(this.invalid)throw Error('Invalid Locust worker stream');
    for(const b of [...this.buckets.values()].sort((a,b)=>a.timestamp-b.timestamp)){
      const base={schema_version:1,scenario_id,scenario_ref,executor:'locust',timestamp:b.timestamp,label:b.label,sample_kind:platformResults()?'transaction':'request'};
      const concurrency_partitions=[...b.gauges.values()];
      const concurrency=b.concurrency;
      yield {kind:'replay-aggregate',timestamp:b.timestamp*1000,row:{...base,source_kind:'kpi',outcome:'all',
        count:b.count,fail:b.fail,succ:b.count-b.fail,bytes:b.bytes,concurrency,concurrency_partitions,
        ...(b.sum!==null&&{sum_rt_ms:b.sum,elapsed:b.sum/b.count})}};
      for(const [responseMessage,sample_count] of b.errors)
        yield {kind:'replay-error',timestamp:b.timestamp*1000,row:{...base,source_kind:'error',aggregation:'1s',
          responseCode:'',responseMessage,errorType:'error',sample_count}};
    }
    this.buckets.clear();
    this.labels.clear();
    this.combined.clear();
  }
}
