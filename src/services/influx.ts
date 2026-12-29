import {fetch} from '../fetch.js';
import {createHash} from 'node:crypto';
import {defaultPercentiles,histogramPercentiles,percentileKey} from '../consolidator-percentiles.js';
import type {Reporter} from '@maxoperf/miniperf-sdk';
import type {ResultAggregator} from '../results.js';
type Dict=Record<string,unknown>;
const singleLine=(s:string)=>s.replace(/[\r\n]/g,' ');
const escape=(s:string)=>singleLine(s).replace(/\\/g,'\\\\').replace(/([ ,=])/g,'\\$1');
/** Sends completed 1-second points using InfluxDB 1.x line protocol. */
export function createInfluxReporter(spec:Dict,settings:Dict,results:ResultAggregator,fetcher:typeof fetch=fetch,
  levels:readonly number[]=defaultPercentiles,clock:()=>number=Date.now):Reporter {
  const host=settings.host ?? 'localhost',port=settings.port ?? 8086,db=settings.database,measurement=settings.measurement;
  if(typeof host!=='string' || typeof port!=='number' || !Number.isInteger(port) || port<1 || port>65535) throw new Error('Invalid Influx host or port');
  if(settings.username!==undefined && typeof settings.username!=='string' || settings.password!==undefined && typeof settings.password!=='string') throw new TypeError('Invalid Influx credentials');
  const origin=new URL(`${settings.https===true?'https':'http'}://${host}:${port}`);
  if(origin.username || origin.password || origin.pathname!=='/' || origin.search || origin.hash) throw new Error('Invalid Influx host');
  const auth:Record<string,string>=typeof settings.username==='string' ? {Authorization:`Basic ${Buffer.from(`${settings.username}:${settings.password ?? ''}`).toString('base64')}`} : {};
  const app=spec.application ?? settings.application;
  if(app!==undefined && typeof app!=='string') throw new TypeError('Invalid Influx application');
  for(const name of ['send-data','percentiles']) {
    if(spec[name]!==undefined && typeof spec[name]!=='boolean')throw new TypeError('Invalid Influx '+name);
  }
  if(spec['send-data']===false)return {prepare(){},check(){return false;},flush(){}};
  if(typeof db!=='string' || !db || typeof measurement!=='string' || !measurement)
    throw new Error('Influx database and measurement are required');
  // A second that is not sent yet must survive an outage or a tool that reports after it ends,
  // so a run with this reporter folds nothing.
  results.liveWindowMs=0;
  const query=new URLSearchParams({db,precision:'s'});
  const request=async(body?:string)=>{
    const writing=body!==undefined;
    const failure=writing?'Influx write failed':'Influx connection failed';
    let response:Response;
    for(let retried=false;;retried=true) {
      try {
        response=await fetcher(origin.origin+(writing?'/write?'+query:'/ping'),{
          method:writing?'POST':'GET',headers:writing?{...auth,'Content-Type':'text/plain; charset=utf-8'}:auth,
          body,redirect:'error',signal:AbortSignal.timeout(30000)});
        await response.body?.cancel();
        break;
      } catch(error) {
        // Name the transport failure (never the endpoint) so a CI flake can be told from a refused write.
        const reason=(error as {cause?:{code?:unknown}}).cause?.code??(error as Error).name;
        // A kept-alive connection the server closed while we were busy. A point replaces itself
        // by series and timestamp, so sending it once more is safe.
        if(!retried && (reason==='ECONNRESET'||reason==='UND_ERR_SOCKET'))continue;
        throw new Error(failure+(typeof reason==='string'?' ('+reason+')':''));
      }
    }
    if(!response.ok)throw new Error(failure+' ('+response.status+')');
  };
  let ping:Promise<void>|undefined;
  const prepare=()=>ping??=request();
  // Late workers can expand an already published second. Replace that point
  // with its full new values using Influx's series and timestamp identity.
  const sent=new Map<string,string>();
  const drain=async(cutoff:number)=>{
    await prepare();
    const buckets=results.reportingIntervals().filter(b=>b.timestampMs<cutoff);
    if(!buckets.length)return;
    const updates=new Map<string,string>();
    let latest=-Infinity;
    const points:string[]=[];
    const add=(tags:Record<string,string>,fields:Record<string,number>,ts:number)=>{
      const pairs=Object.entries(fields).filter(([,n])=>Number.isFinite(n)).map(([k,n])=>`${escape(k)}=${n}`);if(!pairs.length)throw new Error('Influx point has no measured fields');
      const joined=Object.entries({...{transaction:'all',status:'all'},...(app?{application:app as string}:{}),...tags}).filter(([,v])=>v).map(([k,v])=>`${escape(k)}=${escape(v)}`).join(',');
      points.push(`${escape(measurement)},${joined} ${pairs.join(',')} ${Math.floor(ts/1000)}`);
    };
    for(const b of buckets) {
      latest=Math.max(latest,b.timestampMs);
      if(!b.label)continue;
      const key=JSON.stringify([b.timestampMs,b.label]);
      const digest=createHash('sha256').update(JSON.stringify(b)).digest('base64');
      if(sent.get(key)===digest)continue;
      updates.set(key,digest);
      if(b.avgRtSeconds===null)throw new Error('Influx reporting requires measured response times');
      const fields:Record<string,number>={count:b.count,avg:b.avgRtSeconds};
      if(spec.percentiles!==false && levels.length) {
        const values=histogramPercentiles(b.rtHist,levels);
        for(const level of levels){
          const value=values[level];
          if(value==null)throw new Error('Influx percentiles require a histogram');
          fields['pct'+percentileKey(level)]=value;
        }
      }
      add({transaction:b.label},fields,b.timestampMs);
      if(b.outcomes.passed) add({transaction:b.label,status:'ok'},{count:b.outcomes.passed},b.timestampMs);
      // Influx replaces a field when tag sets and timestamps match. Merge
      // errors that become the same series after line-protocol normalization.
      const failures=new Map<string,{responseCode:string;responseMessage:string;count:number}>();
      let detailed=0;
      for(const error of b.errors) {
        const responseCode=singleLine(error.code),responseMessage=singleLine(error.message);
        const key=JSON.stringify([responseCode,responseMessage]);
        const prior=failures.get(key);
        if(prior)prior.count+=error.count;
        else failures.set(key,{responseCode,responseMessage,count:error.count});
        detailed+=error.count;
      }
      if(detailed<b.knownFailures)throw new Error('Influx reporting requires error details for failed samples');
      for(const {count,...tags} of failures.values())add({transaction:b.label,status:'ko',...tags},{count},b.timestampMs);
    }
    if(!updates.size)return;
    const fromMs=results.cumulativeStartMs, toMs=latest+1000;
    const summary=results.snapshot({fromMs:fromMs===undefined?undefined:Math.min(fromMs,toMs),toMs});
    const concurrency=results.reportConcurrency(summary,'',undefined,fromMs,toMs);
    if(concurrency) add({}, {meanAT:concurrency},latest);
    if(summary.bytes) add({}, {rb:summary.bytes},latest);
    await request(points.join('\n')+'\n');
    for(const [key,digest] of updates)sent.set(key,digest);
  };
  let next=-Infinity;
  let pending=Promise.resolve();
  let final:Promise<void>|undefined;
  return {
    prepare,
    async check(){
      const now=clock();
      if(!final && now>=next){
        next=now+30000;
        pending=pending.then(()=>drain(Math.floor(now/1000)*1000));
      }
      await pending;
      return false;
    },
    flush(){return final??=pending.then(()=>drain(Infinity));}
  };
}
