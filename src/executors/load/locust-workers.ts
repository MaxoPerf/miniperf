import {createHash} from 'node:crypto';
import type {GaugeReading} from '../../kpi-gauges.js';
import {mapping} from '../../plan.js';

type Bucket={timestamp:number;label:string;count:number;fail:number;bytes:number;sum:number|null;
  gauges:Map<string,GaugeReading>;errors:Map<string,number>};
function integer(value:unknown){
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)throw Error('Invalid Locust worker count');
  return value;
}
function name(value:unknown){
  if(typeof value!=='string'||!value)throw Error('Invalid Locust worker name');
  return value;
}

// Locust resets worker statistics after each report. A worker can report
// the same second repeatedly, including a final delta during shutdown.
export class LocustWorkers {
  private buckets=new Map<string,Bucket>();
  private sequence=0;
  private size=0;
  constructor(private readonly partition:string){}
  add(report:Record<string,unknown>){
    this.size+=Buffer.byteLength(JSON.stringify(report));
    if(this.size>64*1024*1024)throw Error('Locust worker reports exceed 64 MiB');
    if(report.kind!=='worker'||!Array.isArray(report.stats))throw Error('Expected Locust worker report');
    const partition_id=createHash('sha256').update(JSON.stringify([this.partition,name(report.worker)])).digest('hex');
    const value=integer(report.users),sequence=++this.sequence;
    const errors=Object.values(mapping(report.errors,'Locust worker errors')).map(raw=>{
      const e=mapping(raw,'Locust worker error');
      return {method:e.method,label:name(e.name),message:name(e.error),left:integer(e.occurrences)};
    });
    let requests=0;
    for(const raw of report.stats){
      const stat=mapping(raw,'Locust worker statistics');
      const label=name(stat.name),total=integer(stat.num_requests),bytes=integer(stat.total_content_length);
      const duration=stat.total_response_time;
      if(typeof duration!=='number'||!Number.isFinite(duration)||duration<0)throw Error('Invalid Locust worker duration');
      const failures=mapping(stat.num_fail_per_sec,'Locust worker failures');
      let seen=0,failed=0;
      for(const [second,n] of Object.entries(mapping(stat.num_reqs_per_sec,'Locust worker requests'))){
        const timestamp=integer(Number(second)),count=integer(n),fail=integer(failures[second]??0);
        if(!count||seen+count>total||fail>count||String(timestamp)!==second||!Number.isSafeInteger(timestamp*1000))
          throw Error('Inconsistent Locust worker second');
        const key=JSON.stringify([timestamp,label]);
        const b:Bucket=this.buckets.get(key)??{timestamp,label,count:0,fail:0,bytes:0,sum:0,gauges:new Map(),errors:new Map()};
        this.buckets.set(key,b);
        b.count=integer(b.count+count);
        b.fail+=fail;
        b.gauges.set(partition_id,{partition_id,timestamp_ms:timestamp*1000,sequence,value});
        // Only counts have per-second precision. Apportion report totals
        // cumulatively to conserve every byte without inventing a histogram.
        b.bytes+=Math.round(bytes*((seen+count)/total))-Math.round(bytes*(seen/total));
        b.sum=b.sum===null||stat.num_none_requests?null:b.sum+duration*(count/total);
        let remaining=fail;
        for(const e of errors){
          if(!remaining)break;
          if(!e.left||e.label!==label||e.method!==stat.method)continue;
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
    return requests;
  }
  *finish(scenario_id:string,scenario_ref:string){
    for(const b of [...this.buckets.values()].sort((a,b)=>a.timestamp-b.timestamp)){
      const base={schema_version:1,scenario_id,scenario_ref,executor:'locust',timestamp:b.timestamp,label:b.label,sample_kind:'request'};
      const concurrency_partitions=[...b.gauges.values()];
      const concurrency=concurrency_partitions.reduce((sum,g)=>sum+g.value,0);
      yield {kind:'replay-aggregate',timestamp:b.timestamp*1000,row:{...base,source_kind:'kpi',outcome:'all',
        count:b.count,fail:b.fail,succ:b.count-b.fail,bytes:b.bytes,concurrency,concurrency_partitions,
        ...(b.sum!==null&&{sum_rt_ms:b.sum,elapsed:b.sum/b.count})}};
      for(const [responseMessage,sample_count] of b.errors)
        yield {kind:'replay-error',timestamp:b.timestamp*1000,row:{...base,source_kind:'error',aggregation:'1s',
          responseCode:'',responseMessage,errorType:'error',sample_count}};
    }
    this.buckets.clear();
  }
}
