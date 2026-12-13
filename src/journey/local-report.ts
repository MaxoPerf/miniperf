import {createHash} from 'node:crypto';
import {constants,type BigIntStats} from 'node:fs';
import {lstat,open,opendir,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {transactionHistogramBin,transactionHistogramMedian} from '../hdr.js';
import {combineResponseCodes,validateResponseCodes} from '../kpi-response-codes.js';

const kpis='maxoperf-kpis.ldjson',errors='maxoperf-errors.ldjson';
const maxBytes=16*1024*1024;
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
  for await(const entry of await opendir(root)) {
    if(entry.name==='project.revision')hasRevision=true;
    check(++entries<=4096,'too many directory entries');
    check(!entry.isSymbolicLink(),'symlink in results directory');
    check(!entry.name.endsWith('.ldjson') || [kpis,errors].includes(entry.name) ||
      entry.name.endsWith('.ai.ldjson'),'expected exactly one local run');
  }
  const snapshots=new Map<string,BigIntStats>();
  let left=maxBytes;
  async function read(name:string) {
    const file=join(root,name);
    const stat=await lstat(file,{bigint:true});
    check(stat.isFile() && stat.nlink===1n,'expected a regular file with one link');
    check(stat.size<=left,'evidence exceeds 16 MiB');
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
const duration=z.int().nonnegative().max(2147483647);
const text=z.string().min(1).max(4096);
const kind=z.enum(['transaction','step','request']);
const shared={
  schema_version:z.literal(1),executor:z.literal('journey'),timestamp:z.int().nonnegative().max(8640000000000),
  scenario_id:text,scenario_ref:text,label:text,
};
const number=z.number().nonnegative();
const metrics={
  ...shared,source_kind:z.literal('kpi'),sample_kind:kind,step_label:z.string().max(4096),
  count,elapsed:number,sum_rt_ms:z.int().nonnegative(),sumsq_rt_ms:number,min_rt_ms:duration,max_rt_ms:duration,
  rt_hist:z.record(z.string().regex(/^(0|[1-9]\d{0,9})$/),count),
  response_code_counts:z.record(z.string().regex(/^\d{3}$/),count).optional()
};
const kpi=z.discriminatedUnion('outcome',[
  z.strictObject({...metrics,outcome:z.literal('all'),throughput:count,succ:z.int().nonnegative(),
    fail:z.int().nonnegative(),avg_rt:number,stdev_rt:number}),
  z.strictObject({...metrics,outcome:z.enum(['passed','failed_assertion','failed_error_code'])})
]);
const failure=z.strictObject({
  ...shared,source_kind:z.literal('error'),aggregation:z.literal('1s'),sample_kind:kind.optional(),
  step_label:z.string().max(4096).optional(),errorType:z.enum(['assertion','error']),
  responseCode:text,responseMessage:z.string().max(8192),sample_count:count,success:z.literal(false),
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
    check(++budget.rows<=50000,'too many evidence rows');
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
    check(parsed.success,'unexpected evidence schema at row '+budget.rows);
    yield parsed.data;
  }
}

function same(a:number,b:number) {
  return Math.abs(a-b)<=1e-10*Math.max(1,a,b);
}

function validate(row:Row) {
  const transaction=row.sample_kind==='transaction';
  check(row.scenario_id===row.scenario_ref && (!transaction || row.step_label===''),'inconsistent dimensions');
  validateResponseCodes(row);
  let weight=0,lo=0,hi=0,squares=0,variance=0;
  const mean=row.sum_rt_ms/row.count;
  const bins=Object.entries(row.rt_hist);
  for(const [key,n] of bins) {
    const ms=Number(key);
    check(ms<=2147483647 && (!transaction || transactionHistogramBin(ms)===ms),'invalid timing bin');
    const width=transaction&&ms>=2048?2**(Math.floor(Math.log2(ms))-10):1;
    weight+=n;
    lo+=(ms-width+1)*n;
    hi+=ms*n;
    squares+=ms*ms*n;
    variance+=((transaction?transactionHistogramMedian(ms):ms)-mean)**2*n;
  }
  check(weight===row.count && lo<=row.sum_rt_ms && row.sum_rt_ms<=hi &&
    same(row.elapsed,mean) && same(row.sumsq_rt_ms,squares),'inconsistent timing histogram');
  const first=Number(bins[0][0]),last=Number(bins.at(-1)![0]);
  // The writer uses a zero minimum for transactions entirely inside (1s, 2s].
  const zero=transaction && first>1000 && last<=2000;
  const bin=transaction?transactionHistogramBin:(ms:number)=>ms;
  check((zero?row.min_rt_ms===0:bin(row.min_rt_ms)===first) && bin(row.max_rt_ms)===last &&
    row.min_rt_ms<=mean && mean<=row.max_rt_ms,'inconsistent timing extrema');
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
  check(whole.count===total && whole.sum_rt_ms===sum && isDeepStrictEqual(whole.rt_hist,hist) &&
    isDeepStrictEqual(whole.response_code_counts??null,combineResponseCodes(parts.map(r=>r.response_code_counts))),
    'inconsistent outcome or COMBINED rollup');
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

function build({metrics,failures}:{metrics:Buffer;failures:Buffer}) {
  const budget={rows:0};
  const populations=new Map<string,Map<string,Row>>();
  const rollups=new Map<string,Row[]>();
  const missingErrors=new Map<string,{count:number;codes?:Record<string,number>}>();
  const key=(r:Row|z.infer<typeof failure>,outcome?:string,label:string|null=r.label)=>
    JSON.stringify([r.timestamp,r.scenario_id,r.sample_kind??'transaction',r.step_label??'',label,outcome]);
  let bins=0;
  for(const row of rows(metrics,kpi,budget)) {
    check((bins+=Object.keys(row.rt_hist).length)<=100000,'too many histogram bins');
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
    check(row.scenario_id===row.scenario_ref && (row.sample_kind===undefined)===(row.step_label===undefined) &&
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
  const selected:Segment[]=[];
  for(const group of rollups.values()) {
    const combined=group.find(r=>r.label==='COMBINED');
    check(combined,'missing COMBINED evidence');
    const named=group.filter(r=>r!==combined);
    if(named.length) reconcile(combined,named);
    // A literal transaction named COMBINED has no second copy in the writer.
    for(const row of named.length?named:[combined]) if(row.outcome!=='all') selected.push(row);
  }
  const tier=(kind:Row['sample_kind'])=>summarize(selected.filter(r=>r.sample_kind===kind));
  const transaction=tier('transaction');
  check(transaction.count,'no transactions');
  const buckets=selected.map(r=>({
    timestamp:r.timestamp,kind:r.sample_kind,scenario:hash(r.scenario_id),transaction:hash([r.scenario_id,r.label]),
    ...(r.sample_kind!=='transaction'&&{step:hash([r.scenario_id,r.label,r.step_label])}),
    outcome:r.outcome,count:r.count,sumRtMs:r.sum_rt_ms,rtHist:r.rt_hist
  })).sort((a,b)=>a.timestamp-b.timestamp || compare(a.kind,b.kind) || compare(a.transaction,b.transaction) ||
    compare(a.step??'',b.step??'') || compare(a.outcome,b.outcome));
  // A step can finish in a different second than its parent. Match across the entire run.
  const transactions=new Set(buckets.filter(b=>b.kind==='transaction').map(b=>b.transaction));
  const balance=new Map<string,number>();
  for(const bucket of buckets) {
    check(transactions.has(bucket.transaction),'step without transaction');
    if(bucket.step) balance.set(bucket.step,(balance.get(bucket.step)??0)+
      (bucket.kind==='step'?bucket.count:-bucket.count));
  }
  for(const n of balance.values()) check(n>=0,'request without a matching step');
  const report={schemaVersion:1 as const,provenance:'external' as const,trusted:false as const,
    transaction,step:tier('step'),request:tier('request'),buckets};
  const portable={...report,contentSha256:hash(report)};
  check(Buffer.byteLength(JSON.stringify(portable))<=8*1024*1024,'portable report exceeds 8 MiB');
  return portable;
}

function compare(a:string,b:string) {return a<b?-1:a>b?1:0;}

/** Content identity covers the portable, redacted projection only. It never authenticates the run. */
export async function externalReport(directory:string) {
  return (await localReportSource(directory)).report;
}

// The optional local pin prevents accidental reassignment. It is never authentication evidence.
export async function localReportSource(directory:string) {
  try {
    check(directory.trim(),'expected a results directory');
    const source=await evidence(resolve(directory));
    return {report:build(source),revision:source.revision};
  } catch(error) {
    if(error instanceof InvalidReport) throw error;
    // Filesystem, parser and schema errors may include source paths or arbitrary private text.
    throw new InvalidReport('Cannot read local journey report: missing or invalid evidence');
  }
}
