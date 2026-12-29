import {parseStrictJson} from './strict-json.js';
import {nativeApiExecutors} from '../portable-executors.js';
import {createHash} from 'node:crypto';
import {constants,type BigIntStats} from 'node:fs';
import {lstat,open,opendir,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {latencyCount} from '../kpi-rows.js';
import {z} from 'zod';
import {transactionHistogramBin,transactionHistogramMedian} from '../hdr.js';
import {gaugeReadings,mergeGauges,readGauges} from '../kpi-gauges.js';
import {combineResponseCodes,validateResponseCodes} from '../kpi-response-codes.js';

const kpis='maxoperf-kpis.ldjson',errors='maxoperf-errors.ldjson';
// Local evidence is read whole. The portable report has the tighter receiver limits.
const maxBytes=128*1024*1024,maxRows=250000;
export const receiverLimits={buckets:50000,bytes:8*1024*1024};
export const anonymousLimits={buckets:10000,bytes:2*1024*1024};
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
class InvalidReport extends Error {}
function check(ok:unknown,reason:string):asserts ok {
  if(!ok) throw new InvalidReport('Invalid local journey report: '+reason);
}
function unchanged(a:BigIntStats,b:BigIntStats) {
  check(a.dev===b.dev && a.ino===b.ino && a.size===b.size && a.mtimeNs===b.mtimeNs &&
    a.ctimeNs===b.ctimeNs,'evidence changed during import');
}

// Only consume a single pair from the local writer. Never walk into browser artifacts or AI receipts.
async function evidence(root:string) {
  check(await realpath(root)===root,'symlink in results path');
  const before=await lstat(root,{bigint:true});
  check(before.isDirectory(),'expected a results directory');
  let entries=0,hasRevision=false;
  // Receipts a run writes beside its result pair. They are never read here.
  const receipts=(name:string)=>name.endsWith('.ai.ldjson') || name.endsWith('.tools.ldjson') ||
    name==='wall-times.ldjson' || name==='engine-metrics.ldjson';
  for await(const entry of await opendir(root)) {
    if(entry.name==='project.revision')hasRevision=true;
    check(++entries<=4096,'too many directory entries');
    check(!entry.isSymbolicLink(),'symlink in results directory');
    check(!entry.name.endsWith('.ldjson') || [kpis,errors].includes(entry.name) ||
      receipts(entry.name),'expected exactly one local run');
  }
  const snapshots=new Map<string,BigIntStats>();
  let left=maxBytes;
  async function read(name:string) {
    const file=join(root,name);
    const stat=await lstat(file,{bigint:true});
    check(stat.isFile() && stat.nlink===1n,'expected a regular file with one link');
    check(stat.size<=left,'evidence exceeds 128 MiB');
    left-=Number(stat.size);
    snapshots.set(file,stat);
    const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      unchanged(stat,await handle.stat({bigint:true}));
      const data=Buffer.alloc(Number(stat.size));
      for(let pos=0;pos<data.length;) {
        const {bytesRead}=await handle.read(data,pos,data.length-pos,pos);
        check(bytesRead>0,'truncated evidence');
        pos+=bytesRead;
      }
      return data;
    } finally {await handle.close();}
  }
  const metrics=await read(kpis),failures=await read(errors);
  const revision=hasRevision?(await read('project.revision')).toString('utf8'):undefined;
  check(revision===undefined||/^[0-9a-f]{64}$/.test(revision),'invalid project revision');
  for(const [file,snapshot] of snapshots) unchanged(snapshot,await lstat(file,{bigint:true}));
  unchanged(before,await lstat(root,{bigint:true}));
  check(await realpath(root)===root,'results path changed');
  return {metrics,failures,revision};
}

const count=z.int().positive().max(100000); // LdjsonWriter's maximum buffered samples per bucket.
const duration=z.number().nonnegative().max(2147483647);
const text=z.string().min(1).max(4096);
const kind=z.enum(['transaction','step','request']);
// Engines a receiver accepts in the request-only version 3 report.
const requestOnlyExecutors=[...nativeApiExecutors,
  'ab','apiritif','grinder','junit','molotov','mocha','pbench','playwright','robot','selenium','siege','testng','tsung','vegeta','wdio'] as const;
type RequestOnlyExecutor=typeof requestOnlyExecutors[number];
const shared={
  schema_version:z.literal(1),executor:z.enum(['journey','external-results-loader',...requestOnlyExecutors,
    'newman','nunit','xunit','pytest','external','remote-jmeter','remote-pytest','remote-playwright','remote-junit','remote-selenium']),
  timestamp:z.int().nonnegative().max(8640000000000),
  scenario_id:text,scenario_ref:text,label:text,
};
const number=z.number().nonnegative();
const replayFields={
  bytes:z.int().nonnegative().optional(),avg_lt:number.optional(),Latency:number.optional(),
  latency_count:z.int().positive().optional(),
  avg_ct:number.optional(),Connect:number.optional(),concurrency:z.int().nonnegative().optional(),
  allThreads:z.int().nonnegative().optional(),grpThreads:z.int().nonnegative().optional(),
  concurrency_partitions:z.array(z.strictObject({
    partition_id:text,runner_id:text.optional(),timestamp_ms:z.int().nonnegative(),
    sequence:z.int().nonnegative(),value:z.int().nonnegative(),
  })).optional(),
};
const metrics={
  ...replayFields,
  ...shared,source_kind:z.literal('kpi'),sample_kind:kind,step_label:z.string().max(4096),
  count,elapsed:number,sum_rt_ms:number.max(Number.MAX_SAFE_INTEGER),sumsq_rt_ms:number,min_rt_ms:duration,max_rt_ms:duration,
  rt_hist:z.record(z.string().regex(/^(0|[1-9]\d{0,9})$/),count),
  // Engines report their own codes, for example "0" or "Non HTTP response code: ...". They are never uploaded.
  response_code_counts:z.record(z.string().max(4096),count).optional()
};
const kpi=z.discriminatedUnion('outcome',[
  z.strictObject({...metrics,outcome:z.literal('all'),throughput:count,succ:z.int().nonnegative(),
    fail:z.int().nonnegative(),avg_rt:number,stdev_rt:number}),
  z.strictObject({...metrics,outcome:z.enum(['passed','failed_assertion','failed_error_code'])})
]);
const failure=z.strictObject({
  ...shared,source_kind:z.literal('error'),aggregation:z.literal('1s'),sample_kind:kind.optional(),
  step_label:z.string().max(4096).optional(),errorType:z.enum(['assertion','error']),
  responseCode:z.string().max(4096),responseMessage:z.string().max(8192),sample_count:count,success:z.literal(false),
  throughput:count,fail:count,elapsed:z.literal(0),avg_rt:z.literal(0)
});
type Row=z.infer<typeof kpi>;
type Segment=Exclude<Row,{outcome:'all'}>;
type Histogram=Record<string,number>;

function *rows<T>(data:Buffer,schema:z.ZodType<T>,budget:{rows:number}) {
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  for(let offset=0;offset<data.length;) {
    const end=data.indexOf(10,offset);
    check(end>offset && end-offset<=65536,'empty, truncated or oversized LDJSON row');
    check(++budget.rows<=maxRows,'too many evidence rows');
    const line=decoder.decode(data.subarray(offset,end));
    offset=end+1;
    const value=JSON.parse(line,(key,v)=>{
      // Record validators can silently discard this key, masking malformed histogram input.
      check(key!=='__proto__','invalid JSON key');
      return v;
    });
    // Local JSON.stringify output only. This also detects duplicate keys and rounded numbers.
    check(JSON.stringify(value)===line,'noncanonical or duplicate JSON fields');
    const parsed=schema.safeParse(value);
    if(!parsed.success) {
      // Rows with samples that have no pass or fail outcome miss succ and fail, or carry keys a pass or fail row does not have.
      const unclassified=(issue:z.core.$ZodIssue)=>['succ','fail','avg_rt','stdev_rt'].includes(String(issue.path[0]))||issue.code==='unrecognized_keys'&&!issue.path.length;
      const other=parsed.error.issues.find(issue=>!unclassified(issue));
      check(false,(value as {outcome?:unknown}|null)?.outcome==='all'&&!other
        ?'these results have samples without a pass or fail outcome, which a portable report cannot hold. Keep the results directory instead'
        :'unexpected evidence schema at row '+budget.rows+': '+(other??parsed.error.issues[0]).path.join('.')+' '+(other??parsed.error.issues[0]).code);
    }
    yield parsed.data;
  }
}

function same(a:number,b:number) {
  return Math.abs(a-b)<=1e-10*Math.max(1,a,b);
}

function nativeMetrics(row:Row) {
  check((row.avg_lt===undefined?row.Latency===undefined:row.Latency===row.avg_lt*1000)&&
    (row.avg_ct===undefined?row.Connect===undefined:row.Connect===row.avg_ct*1000),
    'inconsistent native timing units');
  check(row.latency_count===undefined||row.avg_lt!==undefined&&row.latency_count<row.count,'inconsistent latency count');
  check(row.concurrency===row.allThreads && row.concurrency===row.grpThreads &&
    (row.concurrency===undefined)===(row.concurrency_partitions===undefined),'inconsistent concurrency');
  return {...readGauges(row),count:row.count};
}

// The saved writer rounds non-transaction histogram bins to nearest, ties
// to even, while keeping the original fractional moments and extrema.
function requestBin(ms:number) {
  const lower=Math.floor(ms);
  return ms-lower===0.5?lower+lower%2:Math.round(ms);
}

// A native run that fits this shape keeps its engine name in a version 3 report.
function requestOnly(row:Row):boolean {
  return row.sample_kind==='request' && row.outcome!=='failed_assertion' && row.scenario_id===row.scenario_ref &&
    !Object.keys(replayFields).some(key=>Object.hasOwn(row,key)) &&
    !!row.scenario_id.trim() && row.scenario_id.length<=128 && !/[\x00-\x1f\x7f]/.test(row.scenario_id) &&
    !row.scenario_id.includes('${') && (row.label===row.scenario_id||row.label==='COMBINED') &&
    /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(row.step_label);
}

function validate(row:Row) {
  const transaction=row.sample_kind==='transaction';
  const request=row.executor!=='journey'&&row.sample_kind==='request';
  if(row.executor==='journey'){
    // Latency belongs to a request. Users, bytes and connect time are on every tier.
    check(row.scenario_id===row.scenario_ref && (row.sample_kind==='request'||row.avg_lt===undefined&&row.Latency===undefined),
      'inconsistent journey dimensions');
    nativeMetrics(row);
    if(row.sample_kind==='request')
      // The latencies are part of the elapsed time of all requests. With latency_count the mean is over fewer of them than elapsed.
      check(row.Latency===undefined||row.Latency*(row.latency_count??row.count)<=row.elapsed*row.count||
        same(row.Latency*(row.latency_count??row.count),row.elapsed*row.count),'invalid journey latency');
  }else nativeMetrics(row);
  check(!transaction || row.step_label==='','inconsistent dimensions');
  // Engine transaction timings keep fractions: their bins truncate and their extrema round, within 1 ms.
  const measured=transaction && row.executor!=='journey', slack=measured?1:0;
  if(!request)check([row.min_rt_ms,row.max_rt_ms,...(measured?[]:[row.sum_rt_ms])].every(Number.isSafeInteger),'expected integer timings');
  validateResponseCodes(row);
  let weight=0,lo=0,hi=0,squares=0,variance=0,minSquares=0,maxSquares=0;
  const mean=row.sum_rt_ms/row.count;
  const bins=Object.entries(row.rt_hist);
  for(const [key,n] of bins) {
    const ms=Number(key);
    check(ms<=2147483647 && (!transaction || transactionHistogramBin(ms)===ms),'invalid timing bin');
    const width=transaction&&ms>=2048?2**(Math.floor(Math.log2(ms))-10):1;
    weight+=n;
    const lower=request?Math.max(row.min_rt_ms,ms-0.5):ms-width+1;
    const upper=request?Math.min(row.max_rt_ms,ms+0.5):ms;
    lo+=lower*n;
    hi+=upper*n;
    minSquares+=lower**2*n;
    maxSquares+=upper**2*n;
    squares+=ms*ms*n;
    variance+=((transaction?transactionHistogramMedian(ms):ms)-mean)**2*n;
  }
  check(weight===row.count && same(row.elapsed,mean),'inconsistent timing histogram');
  if(request){
    // Both extrema must be observed. Reserve one observation at each end
    // before bounding the remaining moments; never synthesize raw samples.
    const {min_rt_ms:min,max_rt_ms:max,sum_rt_ms:sum,sumsq_rt_ms:observed}=row;
    const remaining=weight-2;
    check(min<=max && (weight!==1 || min===max && min===sum && same(observed,min**2)),
      'inconsistent request extrema');
    if(remaining>=0){
      const rest=sum-min-max;
      const minimum=min**2+max**2+(remaining?rest**2/remaining:0);
      const maximum=(min+max)*sum-weight*min*max;
      check((rest>=remaining*min||same(sum,min+max+remaining*min))&&
        (rest<=remaining*max||same(sum,min+max+remaining*max))&&
        (observed>=minimum||same(observed,minimum))&&(observed<=maximum||same(observed,maximum)),
        'inconsistent request timing moments');
    }
    check((observed>=minSquares||same(observed,minSquares))&&(observed<=maxSquares||same(observed,maxSquares)),
      'inconsistent request timing histogram');
    // For a fixed total, the largest sum of squares fills the highest
    // bins first. Disjoint ordered intervals make this linear in bin count.
    // The global min/max checks alone cannot detect shifts in interior bins.
    let budget=sum-lo,cap=minSquares;
    for(let i=bins.length-1;i>=0&&budget>0;i--){
      const [key,n]=bins[i];
      const lower=Math.max(min,Number(key)-0.5),upper=Math.min(max,Number(key)+0.5);
      const width=upper-lower;
      if(width<=0)continue;
      const used=Math.min(budget,n*width);
      const full=Math.floor(used/width);
      const part=used-full*width;
      cap+=full*width*(upper+lower)+part*(2*lower+part);
      budget-=used;
    }
    check(observed<=cap||same(observed,cap),'inconsistent request timing moments');
    // Half-millisecond bin boundaries have exact binary representations.
    // A tolerance at an endpoint could admit an impossible wire report.
    let floor=0,ceiling=0;
    for(const [key,n] of bins){
      floor+=Math.max(0,Number(key)-0.5)*n;
      ceiling+=(Number(key)+0.5)*n;
    }
    check(sum>=floor&&sum<=ceiling,'inconsistent request timing bounds');
    squares=observed;
  }else check(same(row.sumsq_rt_ms,squares),'inconsistent timing histogram');
  const spread=slack*row.count;
  check((lo-spread<=row.sum_rt_ms||request&&same(lo,row.sum_rt_ms)) &&
    (row.sum_rt_ms<=hi+spread||request&&same(hi,row.sum_rt_ms)),'inconsistent timing histogram');
  const first=Number(bins[0][0]),last=Number(bins.at(-1)![0]);
  // The writer uses a zero minimum for transactions entirely inside (1s, 2s].
  const zero=transaction && first>1000 && last<=2000;
  const bin=transaction?transactionHistogramBin:request?requestBin:(ms:number)=>ms;
  const inBin=(ms:number,target:number)=>bin(ms)===target||bin(Math.max(0,ms-slack))===target;
  check((zero?row.min_rt_ms===0:inBin(row.min_rt_ms,first)) && inBin(row.max_rt_ms,last) &&
    (row.min_rt_ms-slack<=mean||request&&same(row.min_rt_ms,mean)) && (mean<=row.max_rt_ms+slack||request&&same(row.max_rt_ms,mean)),'inconsistent timing extrema');
  if(row.outcome==='all') {
    const stdev=transaction?Math.sqrt(variance/weight):Math.sqrt(Math.max(0,squares/weight-mean**2));
    check(row.throughput===weight && row.succ+row.fail===weight && same(row.avg_rt,mean/1000) &&
      same(row.stdev_rt,stdev/1000),'inconsistent blended counts or timing');
  }
}

function add(target:Histogram,source:Histogram) {
  for(const [ms,n] of Object.entries(source)) target[ms]=(target[ms]??0)+n;
}

function reconcile(whole:Row,parts:Row[]) {
  const hist:Histogram={};
  let total=0,sum=0;
  for(const row of parts) {
    total+=row.count;
    sum+=row.sum_rt_ms;
    add(hist,row.rt_hist);
  }
  const request=whole.executor!=='journey'&&whole.sample_kind==='request';
  if(request)check(same(whole.sumsq_rt_ms,parts.reduce((s,p)=>s+p.sumsq_rt_ms,0))&&
      whole.min_rt_ms===Math.min(...parts.map(p=>p.min_rt_ms))&&whole.max_rt_ms===Math.max(...parts.map(p=>p.max_rt_ms)),
    'inconsistent request timing rollup');
  // Latency weighs the samples that have one.
  const answered=parts.map(latencyCount);
  const latencies=answered.every(n=>n!==undefined)?answered.reduce<number>((s,n)=>s+n!,0):0;
  // Earlier versions left the whole without it as soon as one part had none.
  if(whole.avg_lt===undefined)check(!latencies||parts.some(p=>p.avg_lt===undefined),'inconsistent native metric coverage');
  else check(!!latencies&&latencyCount(whole)===latencies&&
    same(whole.avg_lt*latencies,parts.reduce((s,p,at)=>s+(p.avg_lt??0)*answered[at]!,0)),'inconsistent native metric rollup');
  for(const field of ['avg_ct','bytes'] as const){
    const metric=whole[field];
    const available=parts.every(p=>p[field]!==undefined);
    check(available===(metric!==undefined),'inconsistent native metric coverage');
    if(metric===undefined)continue;
    const expected=parts.reduce((s,p)=>s+p[field]!*(field==='bytes'?1:p.count),0);
    check(field==='bytes'?metric===expected:same(metric*total,expected),'inconsistent native metric rollup');
  }
  const gauges=parts.map(nativeMetrics);
  const highest=mergeGauges(gauges)[gaugeReadings];
  // Earlier versions kept the latest reading of a second in the whole, not the highest.
  const readings=gauges.flatMap(g=>g[gaugeReadings]??[]);
  const latest=highest?.map(h=>readings.filter(r=>r.partition_id===h.partition_id&&r.runner_id===h.runner_id)
    .reduce((a,b)=>(b.timestamp_ms-a.timestamp_ms||b.sequence-a.sequence)>0?b:a));
  const stored=mergeGauges([nativeMetrics(whole)])[gaugeReadings];
  check(isDeepStrictEqual(highest,stored)||isDeepStrictEqual(latest,stored),'inconsistent concurrency rollup');
  check(whole.count===total && (whole.executor==='journey'?whole.sum_rt_ms===sum:same(whole.sum_rt_ms,sum)) && isDeepStrictEqual(whole.rt_hist,hist) &&
    isDeepStrictEqual(whole.response_code_counts??null,combineResponseCodes(parts.map(r=>r.response_code_counts))),
    'inconsistent outcome or COMBINED rollup');
}

// A receiver takes whole milliseconds inside the histogram bounds for transactions and steps.
function wholeSum(row:Segment) {
  if(row.sample_kind==='request')return row.sum_rt_ms;
  let lo=0,hi=0;
  for(const [key,n] of Object.entries(row.rt_hist)) {
    const ms=Number(key);
    lo+=(ms-(ms>=2048?2**(Math.floor(Math.log2(ms))-10):1)+1)*n;
    hi+=ms*n;
  }
  return Math.min(hi,Math.max(lo,Math.floor(row.sum_rt_ms)));
}

function summarize(parts:Segment[]) {
  const rtHist:Histogram={};
  let count=0,passed=0,failedAssertion=0,failedErrorCode=0;
  for(const row of parts) {
    count+=row.count;
    if(row.outcome==='passed') passed+=row.count;
    else if(row.outcome==='failed_assertion') failedAssertion+=row.count;
    else failedErrorCode+=row.count;
    add(rtHist,row.rt_hist);
  }
  function percentile(q:number) {
    let n=0;
    for(const [ms,weight] of Object.entries(rtHist)) {
      n+=weight;
      if(n>=q*count) return Number(ms);
    }
    return null;
  }
  return {count,passed,failedAssertion,failedErrorCode,rtHist,p95Ms:percentile(.95),p99Ms:percentile(.99)};
}

function build({metrics,failures}:{metrics:Buffer;failures:Buffer},limits:typeof receiverLimits) {
  const budget={rows:0};
  const populations=new Map<string,Map<string,Row>>();
  const rollups=new Map<string,Row[]>();
  const missingErrors=new Map<string,{count:number;codes?:Record<string,number>}>();
  const key=(r:Row|z.infer<typeof failure>,outcome?:string,label:string|null=r.label)=>
    JSON.stringify([r.timestamp,r.executor,r.scenario_id,r.sample_kind??'transaction',r.step_label??'',label,outcome]);
  const scenarios=new Map<string,string>();
  const executors=new Set<Row['executor']>();
  let strict=true;
  for(const row of rows(metrics,kpi,budget)) {
    executors.add(row.executor);
    check(executors.size===1||!executors.has('journey'),'mixed executors');
    strict&&=requestOnly(row);
    check(!scenarios.has(row.scenario_id)||scenarios.get(row.scenario_id)===row.scenario_ref,'inconsistent scenario reference');
    scenarios.set(row.scenario_id,row.scenario_ref);
    validate(row);
    const id=key(row);
    const group=populations.get(id)??new Map<string,Row>();
    check(!group.has(row.outcome),'duplicate KPI evidence');
    group.set(row.outcome,row);
    populations.set(id,group);
    const scope=key(row,row.outcome,null);
    const labels=rollups.get(scope)??[];
    labels.push(row);
    rollups.set(scope,labels);
    if(row.outcome==='failed_assertion'||row.outcome==='failed_error_code') {
      missingErrors.set(key(row,row.outcome),{count:row.count,codes:row.response_code_counts && {...row.response_code_counts}});
    }
  }
  for(const group of populations.values()) {
    const all=group.get('all');
    check(all?.outcome==='all' && all.succ===(group.get('passed')?.count??0),'missing or inconsistent blended evidence');
    reconcile(all,[...group.values()].filter(r=>r!==all));
  }
  const seen=new Set<string>();
  for(const row of rows(failures,failure,budget)) {
    check(executors.has(row.executor) && (row.executor!=='journey'||row.responseCode.length>0) &&
      scenarios.get(row.scenario_id)===row.scenario_ref && (row.sample_kind===undefined)===(row.step_label===undefined) &&
      row.sample_kind!=='transaction' && row.sample_count===row.fail && row.fail===row.throughput,'inconsistent error evidence');
    const id=key(row,row.errorType==='assertion'?'failed_assertion':'failed_error_code');
    const identity=JSON.stringify([id,row.responseCode,row.responseMessage]);
    check(!seen.has(identity),'duplicate error evidence');
    seen.add(identity);
    const missing=missingErrors.get(id);
    check(missing && missing.count>=row.sample_count,'unmatched error evidence');
    if(missing.codes) {
      check(Object.hasOwn(missing.codes,row.responseCode) && missing.codes[row.responseCode]>=row.sample_count,
        'error code does not match histogram');
      missing.codes[row.responseCode]-=row.sample_count;
    }
    missing.count-=row.sample_count;
    if(!missing.count) missingErrors.delete(id);
  }
  check(!missingErrors.size,'missing error evidence');
  const [executor]=executors;
  check(executor!==undefined,'no measurements');
  const selected:Segment[]=[];
  for(const group of rollups.values()) {
    const combined=group.find(r=>r.label==='COMBINED');
    check(combined,'missing COMBINED evidence');
    const named=group.filter(r=>r!==combined);
    if(combined.executor!=='journey'&&combined.executor!=='external-results-loader')check(named.length||combined.scenario_id==='COMBINED','missing native scenario label');
    if(named.length) reconcile(combined,named);
    // A literal transaction named COMBINED has no second copy in the writer.
    for(const row of named.length?named:[combined]) if(row.outcome!=='all') selected.push(row);
  }
  // Engines can share a run. A request whose engine reported no transaction or step for its label
  // is itself the unit of work: a receiver only takes unparented requests when a run has nothing else.
  const population=(r:Segment)=>JSON.stringify([r.executor,r.scenario_id,r.label]);
  const grouped=new Set(selected.filter(r=>r.sample_kind!=='request').map(population));
  const measured=selected.map(r=>{
    const promoted=grouped.size>0&&r.executor!=='journey'&&r.sample_kind==='request'&&!grouped.has(population(r));
    if(!promoted)return {row:r,transaction:[r.scenario_id,r.label]};
    const rtHist:Histogram={};
    for(const [ms,n] of Object.entries(r.rt_hist))add(rtHist,{[transactionHistogramBin(Number(ms))]:n});
    return {row:{...r,sample_kind:'transaction' as const,rt_hist:rtHist},
      transaction:r.step_label?[r.scenario_id,r.label,r.step_label]:[r.scenario_id,r.label]};
  });
  const tier=(kind:Row['sample_kind'])=>summarize(measured.map(m=>m.row).filter(r=>r.sample_kind===kind));
  const transaction=tier('transaction'),step=tier('step'),request=tier('request');
  const standalone=executor!=='journey'&&!transaction.count&&!step.count&&request.count>0;
  const engine=strict && executors.size===1 && scenarios.size===1 &&
    (requestOnlyExecutors as readonly string[]).includes(executor) ? executor as RequestOnlyExecutor : undefined;
  if(engine)check(new Set(selected.map(r=>r.step_label)).size<=10000,'too many native request IDs');
  check(transaction.count||standalone,'no transactions or standalone requests');
  // Engines that share a scenario and label share a bucket, so merge equal dimensions.
  const buckets=widen(measured.map(({row:r,transaction})=>({
    timestamp:r.timestamp,kind:r.sample_kind,scenario:hash(r.scenario_id),transaction:hash(transaction),
    ...(r.sample_kind!=='transaction'&&{step:hash([r.scenario_id,r.label,r.step_label])}),
    outcome:r.outcome,count:r.count,sumRtMs:wholeSum(r),rtHist:r.rt_hist
  })),1);
  // A step can finish in a different second than its parent. Match across the entire run.
  if(!standalone){
    const transactions=new Set(buckets.filter(b=>b.kind==='transaction').map(b=>b.transaction));
    const balance=new Map<string,number>();
    for(const bucket of buckets) {
      check(transactions.has(bucket.transaction),'step without transaction');
      if(bucket.step) balance.set(bucket.step,(balance.get(bucket.step)??0)+
        (bucket.kind==='step'?bucket.count:-bucket.count));
    }
    for(const n of balance.values()) check(n>=0,'request without a matching step');
  }
  const source=executor==='journey'
    ?{schemaVersion:1,provenance:'external',trusted:false} as const
    :engine
      ?{schemaVersion:3,provenance:'external',trusted:false,executor:engine} as const
      // Everything else measured outside journeys uses the loaded-results shape, which keeps
      // transactions, assertion failures and several scenarios.
      :{schemaVersion:2,provenance:'external',trusted:false,executor:'external-results-loader' as const} as const;
  // A long run has more seconds than a report holds. Widen the time buckets until it fits.
  for(let width=1;;width*=2) {
    const report={...source,transaction,step,request,buckets:width===1?buckets:widen(buckets,width)};
    const portable={...report,contentSha256:hash(report)};
    if(report.buckets.length<=limits.buckets && report.buckets.every(b=>b.count<=100000) &&
      report.buckets.reduce((n,b)=>n+Object.keys(b.rtHist).length,0)<=100000 &&
      Buffer.byteLength(JSON.stringify(portable))<=limits.bytes) return portable;
    check(width<86400,`portable report exceeds ${limits.bytes/1024/1024} MiB, ${limits.buckets.toLocaleString('en-US')} buckets or 100,000 timing bins`+
      (limits.buckets<receiverLimits.buckets?'. Set MAXOPERF_API_KEY to upload a larger one':''));
  }
}

function widen<T extends {timestamp:number;kind:string;transaction:string;step?:string;outcome:string;count:number;sumRtMs:number;rtHist:Histogram}>(buckets:T[],width:number):T[] {
  const merged=new Map<string,T>();
  for(const bucket of buckets) {
    const timestamp=bucket.timestamp-bucket.timestamp%width;
    const id=JSON.stringify([timestamp,bucket.kind,bucket.transaction,bucket.step,bucket.outcome]);
    const target=merged.get(id);
    if(!target) merged.set(id,{...bucket,timestamp,rtHist:{...bucket.rtHist}});
    else {
      target.count+=bucket.count;
      target.sumRtMs+=bucket.sumRtMs;
      add(target.rtHist,bucket.rtHist);
    }
  }
  return [...merged.values()].sort(bucketOrder);
}

export type ExternalReport=ReturnType<typeof build>;
export type ExternalLoaderReport=Extract<ExternalReport,{schemaVersion:2}>;

function compare(a:string,b:string) {return a<b?-1:a>b?1:0;}
function bucketOrder(a:{timestamp:number;kind:string;transaction:string;step?:string;outcome:string},b:typeof a) {
  return a.timestamp-b.timestamp || compare(a.kind,b.kind) || compare(a.transaction,b.transaction) ||
    compare(a.step??'',b.step??'') || compare(a.outcome,b.outcome);
}

/** Content identity covers the portable, redacted projection only. It never authenticates the run. */
export async function externalReport(directory:string,limits=receiverLimits) {
  return (await localReportSource(directory,limits)).report;
}

// The optional local pin prevents accidental reassignment. It is never authentication evidence.
export async function localReportSource(directory:string,limits=receiverLimits) {
  try {
    check(directory.trim(),'expected a results directory');
    const source=await evidence(resolve(directory));
    return {report:build(source,limits),revision:source.revision};
  } catch(error) {
    if(error instanceof InvalidReport) throw error;
    // Filesystem, parser and schema errors may include source paths or arbitrary private text.
    throw new InvalidReport('Cannot read local journey report: missing or invalid evidence');
  }
}

// A local, opt-in projection. The portable KPI report must never read AI receipts.
const identity=z.string().regex(/^[\w.:-]{1,256}$/);
const slot=z.string().regex(/^(?:then|else|steps|do|cases\.[A-Za-z_][\w-]{0,62})$/);
const controlReceipt=z.object({
  mode:z.literal('decide'),event:z.enum(['decision','terminal']),runId:identity,visitId:identity,
  scenario:text,browser:identity,userId:z.int().positive(),iteration:z.int().positive(),
  loop:z.array(z.int().positive()),attempt:z.int().nonnegative(),
  path:z.string().regex(/^steps\[\d+\](?:\.(?:then|else|steps|do|cases\.[A-Za-z_][\w-]{0,62})\[\d+\])*$/),
  observationId:identity.optional(),outcome:z.enum(['passed','operational_failure']),
  reasonCode:z.string().regex(/^(?:decided|RUNTIME_AI_[A-Z_]{1,80})$/),
  chargeStatus:z.enum(['unknown','unbilled']),decisions:z.int().min(0).max(1),aiMs:z.int().nonnegative(),actionMs:z.literal(0),
  value:z.union([z.boolean(),z.string().regex(/^[A-Za-z_][\w-]{0,62}$/)]).optional(),
  bodyCount:z.int().nonnegative().optional(),skippedSlots:z.array(slot).optional()
});

/** Inspect a single local .ai.ldjson file. Never include step labels, evidence or legacy action payloads. */
export function inspectControlReceipts(source:string){
  check(Buffer.byteLength(source)<=maxBytes&&source.endsWith('\n'),'oversized or incomplete AI receipts');
  const receipts:z.infer<typeof controlReceipt>[]=[];
  const visits=new Map<string,(typeof receipts)[number]>();
  const observations=new Map<string,string>();
  const charged=new Set<string>();
  for(const line of source.trimEnd().split('\n')){
    const raw=parseStrictJson(line);
    check(raw&&typeof raw==='object'&&'mode' in raw,'invalid AI receipt');
    if(raw.mode!=='decide')continue;
    const parsed=controlReceipt.safeParse(raw);
    check(parsed.success,'invalid control receipt');
    const row=parsed.data;
    check(!receipts.length||row.runId===receipts[0].runId,'mixed control runs');
    const prior=visits.get(row.visitId);
    check(!prior||prior.event!=='terminal'&&prior.runId===row.runId&&prior.userId===row.userId&&
      prior.iteration===row.iteration&&prior.path===row.path&&prior.scenario===row.scenario&&
      prior.browser===row.browser&&isDeepStrictEqual(prior.loop,row.loop),'conflicting control visit');
    const passed=row.outcome==='passed';
    const failureReason=row.reasonCode!=='decided'&&row.reasonCode!=='RUNTIME_AI_CONTROL_PASSED';
    if(row.event==='decision'){
      check(row.attempt===(prior?.attempt??0)+1&&row.skippedSlots===undefined&&row.bodyCount===undefined&&
        (row.chargeStatus==='unknown'||row.decisions===0&&row.aiMs===0)&&
        (passed?row.observationId&&(row.chargeStatus==='unknown'?row.decisions===1:row.decisions===0)&&row.reasonCode==='decided':failureReason)&&
        passed===(row.value!==undefined)&&(!prior||prior.outcome==='passed'),'invalid decision');
      if(row.chargeStatus==='unknown')charged.add(row.visitId);
      if(row.observationId)observations.set(row.visitId,row.observationId);
    }else{
      check(row.skippedSlots&&row.bodyCount!==undefined&&row.value===undefined&&!row.decisions&&!row.aiMs&&
        row.attempt>=(prior?.attempt??0)&&row.attempt<=(prior?.attempt??0)+1&&
        row.chargeStatus===(charged.has(row.visitId)?'unknown':'unbilled')&&row.observationId===observations.get(row.visitId)&&
        (passed?row.reasonCode==='RUNTIME_AI_CONTROL_PASSED'&&prior?.outcome==='passed'&&prior.attempt===row.attempt:failureReason),
        'invalid control terminal');
    }
    visits.set(row.visitId,row);
    receipts.push(row);
  }
  check(receipts.length&&[...visits.values()].every(row=>row.event==='terminal'),'missing or incomplete control visits');
  return {schemaVersion:'1.0.0' as const,receipts};
}
