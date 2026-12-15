import {redactResultText} from '../../ldjson.js';
import {privateField} from '../../journey/api-native-payload.js';

/** One mergeable row per second, metric and tag set. HTTP request metrics stay in the KPI stream. */
export interface K6MetricRow {
  schema_version:1; timestamp:number; source_kind:'metric'; metric:string; metric_type:string; contains:string;
  tags:Record<string,string>; count:number; sum:number; min:number; max:number; last:number; nonzero:number;
  hist:Record<string,number>;
}
const skipped=new Set(['http_reqs','http_req_duration','http_req_failed']);
const systemTags=new Set(['check','error','error_code','expected_response','group','method','name','proto','scenario',
  'service','status','subproto','tls_version','url','vu','iter','ip','ocsp_status']);
const maxMetrics=100, maxSeries=200, maxTags=8, maxTag=128, maxBuckets=500;
const limits=`k6 metric limit reached (${maxMetrics} names, ${maxSeries} series, ${maxTags} user tags, ${maxTag} characters per value); extra data is folded into __other__ or dropped`;

// Sketch code: sorts like the value, fits a 32-bit integer and errs by at most 0.5 percent.
function encode(value:number):number {
  if(value===0)return 0;
  const size=Math.abs(value);
  let exponent=Math.min(300,Math.max(-300,Math.floor(Math.log10(size))));
  let mantissa=Math.round(size/10**(exponent-2));
  if(mantissa>=1000){mantissa=100;exponent++;}
  return Math.sign(value)*((exponent+500)*1000+mantissa);
}

export class K6Metrics {
  private types=new Map<string,{type:string;contains:string}>();
  private names=new Set<string>();
  private series=new Set<string>();
  private rows=new Map<string,K6MetricRow>();
  private overflow=false;
  private warned=false;
  /** Whether k6 ran or dropped an iteration, or had a VU. An empty execution segment has none. */
  active=false;

  add(event:{type?:unknown; metric?:unknown; data?:unknown}):void {
    const {metric}=event;
    const data=event.data as {time?:unknown; value?:unknown; type?:unknown; contains?:unknown; tags?:Record<string,string>}|undefined;
    if(typeof metric!=='string'||!data||typeof data!=='object')return;
    if(event.type==='Metric'){
      this.types.set(metric,{type:String(data.type),contains:String(data.contains??'default')});
      return;
    }
    const value=data.value, millis=Date.parse(String(data.time));
    if(event.type==='Point'&&(data.tags?.scenario||metric==='iterations'||metric==='dropped_iterations'||metric==='vus_max'&&Number(value)>0))
      this.active=true;
    if(event.type!=='Point'||skipped.has(metric)||metric.startsWith('miniperf_')||data.tags?.miniperf_internal!==undefined||
        typeof value!=='number'||!Number.isFinite(value)||!Number.isFinite(millis))return;
    if(!this.names.has(metric)){
      if(this.names.size>=maxMetrics||!/^\w{1,128}$/.test(metric)){this.overflow=true;return;}
      this.names.add(metric);
    }
    const tags=this.tags(metric,data.tags??{});
    const timestamp=Math.floor(millis/1000);
    const key=JSON.stringify([timestamp,metric,tags]);
    let row=this.rows.get(key);
    if(!row){
      row={schema_version:1,timestamp,source_kind:'metric',metric,
        metric_type:this.types.get(metric)?.type??'unknown',contains:this.types.get(metric)?.contains??'default',
        tags,count:0,sum:0,min:value,max:value,last:value,nonzero:0,hist:{}};
      this.rows.set(key,row);
    }
    row.count++; row.sum+=value; row.last=value;
    row.min=Math.min(row.min,value); row.max=Math.max(row.max,value);
    if(value!==0)row.nonzero++;
    const code=String(encode(value));
    if(row.hist[code]!==undefined||Object.keys(row.hist).length<maxBuckets)row.hist[code]=(row.hist[code]??0)+1;
    else {
      // Keep the count exact by widening the nearest existing bucket.
      const near=Object.keys(row.hist).reduce((best,next)=>Math.abs(Number(next)-Number(code))<Math.abs(Number(best)-Number(code))?next:best);
      row.hist[near]!++;
    }
  }

  private tags(metric:string, input:Record<string,string>):Record<string,string> {
    const tags:Record<string,string>={};
    let user=0, fold=false;
    for(const [name,value] of Object.entries(input)){
      if(systemTags.has(name)||!value)continue;
      if(name.startsWith('__')||name.length>maxTag||++user>maxTags){fold=true;continue;}
      tags[name]=privateField.test(name) ? '********' : redactResultText(value);
    }
    if(input.check)tags.check=redactResultText(input.check);
    if(input.group)tags.group=redactResultText(input.group);
    if(input.scenario)tags.k6_scenario=input.scenario;
    // The page of a web vital, without credentials, query or fragment.
    if(metric.startsWith('browser_web_vital_')&&input.name)
      tags.name=input.name.split('#')[0]!.split('?')[0]!.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i,'$1');
    if(fold||Object.values(tags).some(value=>value.length>maxTag))return this.fold();
    const sorted=Object.fromEntries(Object.entries(tags).sort(([a],[b])=>a<b?-1:1));
    const key=JSON.stringify([metric,sorted]);
    if(!this.series.has(key)){
      if(this.series.size>=maxSeries)return this.fold();
      this.series.add(key);
    }
    return sorted;
  }

  private fold():Record<string,string> {this.overflow=true;return {__other__:'1'};}

  /** The overflow message, once. */
  warning():string|undefined {
    if(!this.overflow||this.warned)return;
    this.warned=true;
    return limits;
  }

  drain(beforeSecond:number):K6MetricRow[] {
    const ready:K6MetricRow[]=[];
    for(const [key,row] of this.rows)if(row.timestamp<beforeSecond){ready.push(row);this.rows.delete(key);}
    return ready.sort((a,b)=>a.timestamp-b.timestamp||(a.metric<b.metric?-1:a.metric>b.metric?1:0));
  }
}
