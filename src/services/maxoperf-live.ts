/**
 * Live results of a local run. Tails the per-second KPI file and sends it to MaxoPerf.
 * It runs beside the load test and only ever warns: nothing here may fail or delay the run.
 */
import {fetch} from '../fetch.js';
import {createHash,randomUUID} from 'node:crypto';
import {open} from 'node:fs/promises';
import {expandOutcomeRows} from '../outcome-segments.js';

type Row=Record<string,unknown>;
type Call=(path:string,method?:string,body?:unknown)=>Promise<Row>;

// Server limits (POST /v1/batches): 256 KiB a batch, 100 series, timestamps within 4 hours.
const batchBytes=250*1024,maxSeries=100,maxAgeMs=4*60*60*1000,maxQueued=20000,maxLine=65536;
const numbers=['throughput','concurrency','succ','fail','bytes','avg_rt','stdev_rt','avg_lt','avg_ct',
  'elapsed','count','sum_rt_ms','sumsq_rt_ms','min_rt_ms','max_rt_ms'];
const text=(value:unknown,max:number)=>String(value??'').slice(0,max);

/** Copy only the fields the ingest endpoint accepts. Anything else rejects the whole batch. */
function item(row:Row):Row|undefined {
  const {timestamp,source_kind,sample_kind,outcome,rt_hist}=row;
  if(source_kind!=='kpi'||!Number.isInteger(timestamp)) return;
  const age=Date.now()-(timestamp as number)*1000;
  if(age>maxAgeMs||age< -60000) return;
  const id=String(row.scenario_id);
  const out:Row={schema_version:1,source_kind,timestamp,
    scenario_id:/^scn-[a-f0-9]{10}$/.test(id)?id:'scn-'+createHash('sha256').update(id).digest('hex').slice(0,10),
    scenario_ref:text(row.scenario_ref,200)||'default',executor:text(row.executor,40)||'miniperf',
    label:text(row.label,200),step_label:text(row.step_label,200),
    ...(sample_kind!==undefined&&{sample_kind}),...(outcome!==undefined&&{outcome})};
  for(const key of numbers) {
    const value=row[key];
    if(typeof value==='number'&&Number.isFinite(value)&&value>=0) out[key]=value;
  }
  // A mean over the answered requests only. The endpoint takes no latency_count and would weigh it by all of them.
  if(row.latency_count!==undefined) delete out.avg_lt;
  if(rt_hist&&typeof rt_hist==='object') {
    const bins=Object.keys(rt_hist);
    if(bins.length<=2000&&bins.every(bin=>/^\d{1,7}$/.test(bin))) out.rt_hist=rt_hist;
  }
  return out;
}

/** The ingest endpoint takes no packed outcomes. Send each complete population as its own
 * row; it cannot read a partial one. */
function outcomeRows(row:Row):readonly Row[] {
  const [all,...segments]=expandOutcomeRows([row]) as Row[];
  const total=(rows:Row[])=>rows.reduce((n,segment)=>n+Number(segment.count),0);
  const passed=segments.filter(s=>s.outcome==='passed'),failed=segments.filter(s=>s.outcome!=='passed');
  return [all!,...(total(passed)===all!.succ?passed:[]),...(total(failed)===all!.fail?failed:[])];
}

export interface LiveOptions {
  call:Call; projectId:string; name:string; kpiPath:string; timeoutMs:number;
  warn:(message:string)=>void; link:(url:string)=>void; console:string;
  intervalMs?:number; drainMs?:number;
}
interface Run {runId:string; accountId:string; url:string; token:string}

export function liveResults(options:LiveOptions) {
  const interval=options.intervalMs??1000,queue:Row[]=[],series=new Set<string>();
  let offset=0,pending=Buffer.alloc(0),run:Run|undefined,dead=false,wait=0,failures=0,busy=Promise.resolve();
  let batch:{body:string; items:number}|undefined;
  const warned=new Set<string>();
  const warn=(key:string,message:string)=>{if(!warned.has(key)) {warned.add(key);options.warn('MaxoPerf live results: '+message);}};
  const stop=(message:string)=>{dead=true;queue.length=0;batch=undefined;warn('stop',message+' The load test continues.');};

  async function read() {
    const file=await open(options.kpiPath,'r');
    try {
      const chunk=Buffer.alloc(4*1024*1024);
      const {bytesRead}=await file.read(chunk,0,chunk.length,offset);
      offset+=bytesRead;
      pending=Buffer.concat([pending,chunk.subarray(0,bytesRead)]);
    } finally {await file.close();}
    const rows:Row[]=[];
    for(let end;(end=pending.indexOf(10))>=0;pending=pending.subarray(end+1)) {
      if(end>maxLine) continue;
      try {
        for(const wire of outcomeRows(JSON.parse(pending.subarray(0,end).toString()) as Row)) {
          const row=item(wire);if(row) rows.push(row);
        }
      }
      catch {warn('line','an unreadable result row was skipped.');}
    }
    // Totals first, so they survive the label limit.
    rows.sort((a,b)=>Number(b.label==='COMBINED')-Number(a.label==='COMBINED'));
    for(const row of rows) {
      const key=JSON.stringify([row.scenario_id,row.label,row.step_label]);
      if(!series.has(key)) {
        if(series.size>=maxSeries) {warn('series',`only ${maxSeries} distinct labels are shown live; the final report keeps all of them.`);continue;}
        series.add(key);
      }
      queue.push(row);
    }
    if(queue.length>maxQueued) {
      queue.splice(0,queue.length-maxQueued);
      warn('backlog','the connection is too slow; older seconds are dropped.');
    }
  }
  async function create() {
    const created=await options.call(`/v1/projects/${options.projectId}/external-runs`,'POST',{name:options.name});
    const {runId,accountId,ingestUrl,ingestToken}=created as Record<string,string>;
    const target=URL.canParse(String(ingestUrl))?new URL(String(ingestUrl)):undefined;
    if(!/^run-[a-f0-9]{10}$/.test(String(runId))||!ingestToken||!target||
        target.protocol!=='https:'&&!(target.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(target.hostname))) throw Error('invalid response');
    run={runId:runId!,accountId:accountId!,url:target.href,token:ingestToken};
    options.link(`MaxoPerf live results: ${options.console}/runs/${runId}`);
  }
  function next() {
    const envelope={schema_version:2,ingest_kind:'miniperf_ldjson',engine:'miniperf',run_id:run!.runId,test_id:'',
      account_id:run!.accountId,ingest_id:randomUUID(),items:[] as Row[]};
    let size=Buffer.byteLength(JSON.stringify(envelope)),count=0;
    for(const row of queue) {
      const bytes=Buffer.byteLength(JSON.stringify(row))+1;
      if(size+bytes>batchBytes) break;
      size+=bytes;count++;
    }
    // A single row above the limit can never be sent.
    if(!count) {queue.shift();return;}
    envelope.items=queue.splice(0,count);
    batch={body:JSON.stringify(envelope),items:count};
  }
  /** At most one request. A batch keeps its ingest_id until the server has answered it. */
  async function send() {
    if(!batch) next();
    if(!batch) return;
    let response:Response;
    try {
      response=await fetch(run!.url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(options.timeoutMs),
        headers:{Authorization:'Bearer '+run!.token,'Content-Type':'application/json'},body:batch.body});
      await response.body?.cancel();
    } catch {
      wait=Date.now()+Math.min(10,2**failures++)*interval;
      warn('retry','the ingest endpoint is unreachable; retrying.');
      return;
    }
    const {status}=response;
    if(response.ok) {batch=undefined;failures=0;return;}
    // An ended run needs no verdict.
    if(status===410) {run=undefined;return stop('MaxoPerf ended this run.');}
    if(status===401||status===403) return stop(`the ingest token was refused (${status}).`);
    if(status===429||status===408||status>=500) {
      const after=Number(response.headers.get('retry-after'));
      wait=Date.now()+(after>0?Math.min(after,60)*1000:Math.min(10,2**failures++)*interval);
      warn('retry',`the ingest endpoint answered ${status}; retrying.`);
      return;
    }
    batch=undefined;
    warn('refused',`a batch was refused (${status}) and skipped.`);
  }
  async function tick() {
    if(dead) return;
    await read();
    if(!run&&queue.length) {
      try {await create();} catch(error) {return stop(`no live run (${(error as Error).message}).`);}
    }
    if(run&&Date.now()>=wait) await send();
  }
  // Ticks never overlap; a slow request only delays the next one.
  let running=false;
  const timer=setInterval(()=>{
    if(running) return;
    running=true;
    busy=tick().catch(()=>warn('read','the local results could not be read.')).finally(()=>{running=false;});
  },interval);
  timer.unref();

  return {
    /** Send what is left, within a bounded time, then report the verdict. */
    async finish(failed:boolean) {
      clearInterval(timer);
      const deadline=Date.now()+(options.drainMs??10000);
      try {
        await busy;
        do {
          await tick();
          if(dead||!batch&&!queue.length) break;
          await new Promise(resolve=>setTimeout(resolve,interval));
        } while(Date.now()<deadline);
        if(!dead&&(batch||queue.length)) warn('drain','some seconds were not sent; the final report has all of them.');
      } catch {warn('read','the local results could not be read.');}
      if(!run) return;
      try {await options.call(`/v1/projects/${options.projectId}/external-runs/${run.runId}/finish`,'POST',{status:failed?'failed':'passed'});}
      catch(error) {warn('finish',`the run could not be finished (${(error as Error).message}); MaxoPerf ends it after 5 idle minutes.`);}
    },
  };
}
