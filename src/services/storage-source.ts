import {withRetryAfter,cancelMonitorBody,monitorChunks,monitorIssue,monitorJson} from './monitor-response.js';
import {z} from 'zod';
import {parseCsvRows} from '../csv.js';
import {durationMs, isObject} from '../plan.js';

const maxBytes=1024*1024, maxSeries=1000;
const env=z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,255}$/);
const text=z.string().min(1).max(256).regex(/\S/).regex(/^[^\x00-\x1f\x7f]+$/);
const common={
  endpoint:z.string().max(2048),
  window:z.union([z.number(),z.string().max(64)]).default('1m'),
  reducer:z.enum(['min','max','mean','sum']).optional()
};
const elastic=z.strictObject({
  ...common, index:z.string().regex(/^[a-z0-9.*][a-z0-9._*-]{0,254}$/).refine(s=>s!=='.'&&s!=='..'),
  'time-field':text.default('@timestamp'),'group-by':text.optional(),'api-key-env':env.optional(),
  query:z.record(z.string().regex(/^[a-z_]+$/),z.record(z.string(),z.unknown())).refine(q=>{
    try {return Object.keys(q).length===1 && Buffer.byteLength(JSON.stringify(q))<=65536;}
    catch {return false;}
  }).optional(),
  aggregation:z.enum(['count','min','max','avg','sum','percentile']).default('count'),
  field:text.optional(),percentile:z.number().min(0).max(100).optional()
}).refine(c=>(c.aggregation==='count')===(c.field===undefined)
  && (c.aggregation==='percentile')===(c.percentile!==undefined));
const literal=text.refine(s=>!s.includes('${'));
const query=z.strictObject({
  measurement:literal,field:literal,
  tags:z.record(literal,literal).refine(tags=>Object.keys(tags).length<=32).default({})
});
const influx=z.union([
  z.strictObject({...common,query,version:z.literal(1),dialect:z.literal('influxql'),database:text,
    'username-env':env.optional(),'password-env':env.optional()})
    .refine(c=>!!c['username-env']===!!c['password-env']),
  z.strictObject({...common,query,version:z.literal(2),dialect:z.literal('flux'),org:text,
    bucket:literal,'token-env':env.optional()})
]);

// Only fixed diagnostics may cross into the monitoring timeline. Never forward a
// provider's response, parser error, URL, or user-supplied abort reason.
class StorageError extends Error {}
function check(ok:unknown,message='Malformed storage sample'):asserts ok {
  if(!ok)throw new StorageError(message);
}
function credential(name:string){
  const value=process.env[name];
  check(value && /^[\x21-\x7e]{1,8192}$/.test(value),'Missing or invalid storage credential');
  return value;
}
function baseURL(raw:string){
  let url:URL;
  try {url=new URL(raw);} catch {throw new StorageError('Invalid storage endpoint');}
  const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  check((url.protocol==='https:' || (local && url.protocol==='http:')) && !url.username && !url.password
    && !/[?#\\\s]/.test(raw) && /^https?:\/\/[^/]/.test(raw),'Storage endpoint requires HTTPS or loopback HTTP without credentials, query or fragment');
  return url.href.replace(/\/+$/,'');
}

async function request(url:string,signal:AbortSignal,authorization?:string,body?:unknown,accept='application/json'){
  const headers:Record<string,string>={accept,'cache-control':'no-cache'};
  if(authorization)headers.authorization=authorization;
  if(body)headers['content-type']='application/json';
  const response=await fetch(url,{headers,signal,redirect:'error',credentials:'omit',cache:'no-store',method:body?'POST':'GET',
    body:body ? JSON.stringify(body) : undefined});
  if(response.status!==200){
    cancelMonitorBody(response.body);
    throw withRetryAfter(new StorageError('Storage HTTP '+response.status),response);
  }
  check(response.body,'Empty storage response');
  const parts:Uint8Array[]=[];
  let size=0;
  for await(const value of monitorChunks(response.body,signal)){
    size+=value.length;
    check(size<=maxBytes,'Storage response too large');
    parts.push(value);
  }
  return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts,size));
}

function sample(value:unknown){
  check(typeof value==='number' && Number.isFinite(value),'Missing or invalid numeric storage sample');
  return value;
}
function fresh(timestamp:unknown,window:number){
  const age=Date.now()-sample(timestamp);
  // A document timestamp from a store whose clock runs a little ahead of ours is not from the future.
  check(age>=-5000 && age<=window,'Stale or future storage sample');
}
function unique(seen:Set<string>,key:string){
  check(!seen.has(key),'Duplicate storage series');
  seen.add(key);
  check(seen.size<=maxSeries,'Storage series limit exceeded');
}
function reduce(values:number[],reducer?:string){
  check(values.length,'Empty storage series');
  check(values.length<=maxSeries,'Storage series limit exceeded');
  if(values.length===1)return values[0]!;
  check(reducer,'Multiple storage series require a reducer');
  if(reducer==='min')return Math.min(...values);
  if(reducer==='max')return Math.max(...values);
  const sum=values.reduce((a,b)=>a+b,0);
  return sample(reducer==='mean'?sum/values.length:sum);
}

function elasticPoll(c:z.infer<typeof elastic>,base:string,window:number){
  // Elasticsearch date math has no millisecond unit: a real server rejects `now-300000ms`.
  const filter:unknown[]=[{range:{[c['time-field']]:{gte:`now-${window/1000}s`,lte:'now'}}}];
  if(c.query)filter.push(c.query);
  // A sum with no matching values would otherwise be indistinguishable from zero.
  if(c.field)filter.push({exists:{field:c.field}});
  const aggs:Record<string,unknown>={latest:{max:{field:c['time-field']}}};
  if(c.field)aggs.sample=c.aggregation==='percentile'
    ? {percentiles:{field:c.field,percents:[c.percentile]}} : {[c.aggregation]:{field:c.field}};
  const grouped=c['group-by'];
  const body={size:0,track_total_hits:true,query:{bool:{filter}},
    aggs:grouped ? {groups:{terms:{field:grouped,size:maxSeries},aggs}} : aggs};
  const url=base+'/'+c.index+'/_search?allow_partial_search_results=false';
  function measure(row:Record<string,unknown>,count:number){
    check(Number.isSafeInteger(count) && count>0,'Empty Elasticsearch sample');
    check(isObject(row.latest));
    fresh(row.latest.value,window);
    if(c.aggregation==='count')return count;
    check(isObject(row.sample));
    if(c.aggregation!=='percentile')return sample(row.sample.value);
    const values=row.sample.values;
    check(isObject(values));
    const [key,...other]=Object.keys(values);
    // Small percentile keys can use Java's scientific notation (e.g. 1.0E-4).
    const numeric=c.percentile===0 ? /^0(?:\.0+)?$/ : /^\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?$/;
    check(!other.length && numeric.test(key) && Number(key)===c.percentile);
    return sample(Object.values(values)[0]);
  }
  return async(signal:AbortSignal)=>{
    const auth=c['api-key-env'] && 'ApiKey '+credential(c['api-key-env']);
    const result=monitorJson(await request(url,signal,auth,body));
    check(isObject(result) && isObject(result.hits));
    const shards=result._shards, clusters=result._clusters, total=result.hits.total;
    if(clusters!==undefined){
      check(isObject(clusters) && typeof clusters.total==='number' && Number.isSafeInteger(clusters.total)
        && clusters.total>0 && clusters.successful===clusters.total
        && ['failed','skipped','running','partial'].every(key=>clusters[key]===undefined || clusters[key]===0),
        'Incomplete or partial Elasticsearch cluster results');
    }
    check(result.timed_out===false && !result.terminated_early && !monitorIssue(result)
      && isObject(shards) && shards.failed===0
      && (shards.failures===undefined || Array.isArray(shards.failures) && !shards.failures.length)
      && typeof shards.total==='number'
      && Number.isSafeInteger(shards.total) && shards.total>0 && shards.successful===shards.total
      && isObject(total) && total.relation==='eq' && typeof total.value==='number'
      && Number.isSafeInteger(total.value) && total.value>=0,'Incomplete or partial Elasticsearch response');
    if(!grouped && !total.value && c.aggregation==='count')return 0;
    const rows=result.aggregations;
    check(isObject(rows));
    if(!grouped)return measure(rows,total.value);
    const groups=rows.groups;
    check(isObject(groups) && groups.sum_other_doc_count===0 && groups.doc_count_error_upper_bound===0
      && Array.isArray(groups.buckets),'Incomplete or partial Elasticsearch buckets');
    const seen=new Set<string>();
    let memberships=0;
    const values=groups.buckets.map(bucket=>{
      check(typeof bucket.key==='string' || Number.isFinite(bucket.key));
      unique(seen,String(bucket.key));
      const value=measure(bucket,bucket.doc_count);
      memberships+=bucket.doc_count;
      return value;
    });
    // Multi-valued fields can contribute more than one term per hit. Fewer
    // memberships than hits proves some documents disappeared from the rollup.
    check(total.value>0 && memberships>=total.value,'Incomplete or partial Elasticsearch buckets');
    return reduce(values,c.reducer);
  };
}

function influxPoll(c:z.infer<typeof influx>,base:string,window:number){
  const {measurement,field,tags}=c.query;
  if(c.version===1){
    const ident=(s:string)=>'"'+s.replace(/["\\]/g,'\\$&')+'"';
    const where=[`time >= now() - ${window}ms`,'time <= now()'];
    for(const [key,value] of Object.entries(tags))
      where.push(`${ident(key)} = '${value.replace(/['\\]/g,'\\$&')}'`);
    const q=`SELECT ${ident(field)} AS "sample" FROM ${ident(measurement)} WHERE ${where.join(' AND ')} GROUP BY * ORDER BY time DESC LIMIT 1 SLIMIT ${maxSeries+1}`;
    const url=base+'/query?'+new URLSearchParams({db:c.database,epoch:'ms',q});
    return async(signal:AbortSignal)=>{
      const auth=c['username-env'] && 'Basic '+Buffer.from(credential(c['username-env'])+':'+credential(c['password-env']!)).toString('base64');
      const data=monitorJson(await request(url,signal,auth));
      check(isObject(data) && Array.isArray(data.results),'Empty or partial InfluxDB result');
      const [result]=data.results;
      check(!monitorIssue(data) && data.results.length===1 && isObject(result) && !monitorIssue(result)
        && (result.messages===undefined || Array.isArray(result.messages) && !result.messages.length) && Array.isArray(result.series),'Empty or partial InfluxDB result');
      const seen=new Set<string>();
      return reduce(result.series.map((series:Record<string,unknown>)=>{
        const labels=series.tags===undefined ? {} : series.tags;
        check(isObject(labels) && Object.values(labels).every(v=>typeof v==='string')
          && Object.entries(tags).every(([key,v])=>labels[key]===v),'Invalid InfluxDB tags');
        unique(seen,JSON.stringify(Object.keys(labels).sort().map(k=>[k,labels[k]])));
        const {columns,values}=series;
        check(!monitorIssue(series) && series.name===measurement && Array.isArray(columns) && columns.length===2
          && columns[0]==='time' && columns[1]==='sample' && Array.isArray(values) && values.length===1
          && Array.isArray(values[0]) && values[0].length===2,'Malformed or partial InfluxDB series');
        fresh(values[0][0],window);
        return sample(values[0][1]);
      }),c.reducer);
    };
  }
  const filters=[['_measurement',measurement],['_field',field],...Object.entries(tags)]
    .map(([key,value])=>`r[${JSON.stringify(key)}] == ${JSON.stringify(value)}`);
  const body={type:'flux',query:`from(bucket: ${JSON.stringify(c.bucket)}) |> range(start: -${window}ms) |> filter(fn: (r) => ${filters.join(' and ')}) |> last()`,
    dialect:{annotations:['datatype'],header:true}};
  const url=base+'/api/v2/query?'+new URLSearchParams({org:c.org});
  return async(signal:AbortSignal)=>{
    const auth=c['token-env'] && 'Token '+credential(c['token-env']);
    const csv=await request(url,signal,auth,body,'application/csv');
    const rows=parseCsvRows(csv,true,'Flux CSV',{skipBlankLines:true});
    const values:number[]=[];
    const seen=new Set<string>();
    let types:string[]=[],header:string[]=[],pending=false;
    for(const row of rows){
      if(row.length===1 && row[0]==='')continue;
      if(row[0]==='#datatype'){
        check(!pending,'Incomplete Flux table');
        pending=true;
        types=row;
        header=[];
        continue;
      }
      check(row[0]==='' && row.length===types.length,'Malformed or partial Flux result');
      if(!header.length){
        header=row;
        check(new Set(header).size===header.length && types[header.indexOf('_time')]?.startsWith('dateTime:')
          && ['double','long','unsignedLong'].includes(types[header.indexOf('_value')]!),'Invalid Flux column type');
        continue;
      }
      const cell=(key:string)=>row[header.indexOf(key)]!;
      check(cell('_measurement')===measurement && cell('_field')===field
        && Object.entries(tags).every(([k,v])=>cell(k)===v),'Unexpected Flux series');
      check(/^\d+$/.test(cell('table')));
      unique(seen,cell('table'));
      pending=false;
      check(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(cell('_time')));
      fresh(Date.parse(cell('_time')),window);
      const raw=cell('_value');
      check(/^-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?$/.test(raw),'Invalid Flux numeric sample');
      const type=types[header.indexOf('_value')];
      if(type!=='double')check(/^-?\d+$/.test(raw) && Number.isSafeInteger(Number(raw))
        && (type==='long' || Number(raw)>=0),'Invalid Flux integer sample');
      values.push(sample(Number(raw)));
    }
    check(!pending,'Incomplete Flux table');
    return reduce(values,c.reducer);
  };
}

export function storageSource(kind:string,config:Record<string,unknown>):(signal:AbortSignal)=>Promise<number>{
  check(kind==='elasticsearch' || kind==='influxdb','Unsupported storage source');
  const parsed=(kind==='elasticsearch'?elastic:influx).safeParse(config);
  check(parsed.success,`Invalid ${kind} monitoring settings`);
  const c=parsed.data;
  const base=baseURL(c.endpoint);
  let window:number;
  try {window=durationMs(c.window);} catch {throw new StorageError('Invalid storage window');}
  check(Number.isInteger(window) && window>=1 && window<=86400000,'Storage window must be 1ms to 24h');
  check(!('index' in c) || window%1000===0,'Elasticsearch window requires whole seconds');
  const poll='index' in c ? elasticPoll(c,base,window) : influxPoll(c,base,window);
  return async signal=>{
    try {
      signal.throwIfAborted();
      const value=await poll(signal);
      signal.throwIfAborted();
      return value;
    } catch(error) {
      if(signal.aborted)throw new StorageError('Storage request cancelled');
      if(error instanceof StorageError)throw error;
      throw new StorageError('Storage request failed or response malformed');
    }
  };
}
