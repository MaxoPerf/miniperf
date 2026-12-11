import type {Reporter} from '@maxoperf/miniperf-sdk';
import type {ResultAggregator} from '../results.js';
type Dict=Record<string,unknown>;
const escape=(s:string)=>s.replace(/\\/g,'\\\\').replace(/([ ,=])/g,'\\$1');
/** Sends completed 1-second points using InfluxDB 1.x line protocol. */
export function createInfluxReporter(spec:Dict,settings:Dict,results:ResultAggregator,fetcher:typeof fetch=fetch):Reporter {
  const host=settings.host ?? 'localhost',port=settings.port ?? 8086,db=settings.database,measurement=settings.measurement;
  if(typeof host!=='string' || typeof port!=='number' || !Number.isInteger(port) || port<1 || port>65535 || typeof db!=='string' || !db || typeof measurement!=='string' || !measurement) throw new Error('Influx host, port, database and measurement are required');
  if(settings.username!==undefined && typeof settings.username!=='string' || settings.password!==undefined && typeof settings.password!=='string') throw new TypeError('Invalid Influx credentials');
  const origin=new URL(`${settings.https===true?'https':'http'}://${host}:${port}`);
  if(origin.username || origin.password || origin.pathname!=='/' || origin.search || origin.hash) throw new Error('Invalid Influx host');
  const auth:Record<string,string>=typeof settings.username==='string' ? {Authorization:`Basic ${Buffer.from(`${settings.username}:${settings.password ?? ''}`).toString('base64')}`} : {};
  const app=spec.application ?? settings.application;
  if(app!==undefined && typeof app!=='string') throw new TypeError('Invalid Influx application');
  let done:Promise<void>|undefined;
  return {flush(){return done ??= (async()=>{
    if(spec['send-data']===false)return;
    const buckets=results.buckets({outcome:'all'}).filter(b=>b.sampleKind==='transaction' && b.label!=='COMBINED');
    if(!buckets.length)throw new Error('No samples available for Influx reporting');
    const points:string[]=[];
    const add=(tags:Record<string,string>,fields:Record<string,number>,ts:number)=>{
      const pairs=Object.entries(fields).filter(([,n])=>Number.isFinite(n)).map(([k,n])=>`${escape(k)}=${n}`);if(!pairs.length)throw new Error('Influx point has no measured fields');
      const joined=Object.entries({...{transaction:'all',status:'all'},...(app?{application:app as string}:{}),...tags}).map(([k,v])=>`${escape(k)}=${escape(v)}`).join(',');
      points.push(`${escape(measurement)},${joined} ${pairs.join(',')} ${Math.floor(ts/1000)}`);
    };
    for(const b of buckets) {
      if(b.avgRtSeconds===null)throw new Error('Influx reporting requires measured response times');
      const fields:Record<string,number>={count:b.count,avg:b.avgRtSeconds};
      if(spec.percentiles!==false) {
        if(!b.rtHist) throw new Error('Influx percentiles require a histogram');
        const bins=Object.entries(b.rtHist).map(([v,n])=>[Number(v),n] as const).sort((a,b)=>a[0]-b[0]);
        for(const level of [0,50,90,95,99,100]) {let seen=0; const target=b.count*level/100;const selected=bins.find(([,count])=>{seen+=count;return seen>=target;});if(!selected) throw new Error('Influx histogram is incomplete');fields[`pct${level}.0`]=selected[0]/1000;}
      }
      add({transaction:b.label},fields,b.timestampMs);
      if(b.outcomes.passed) add({transaction:b.label,status:'ok'},{count:b.outcomes.passed},b.timestampMs);
      for(const error of b.errors) add({transaction:b.label,status:'ko',responseCode:error.code,responseMessage:error.message},{count:error.count},b.timestampMs);
      if(b.outcomes.failed_assertion+b.outcomes.failed_error_code && !b.errors.length) throw new Error('Influx reporting requires error details for failed samples');
    }
    const summary=results.snapshot(), latest=Math.max(...buckets.map(b=>b.timestampMs));
    if(summary.concurrency!==null) add({}, {meanAT:summary.concurrency},latest);
    if(summary.bytes!==null) add({}, {rb:summary.bytes},latest);
    let ping:Response, response:Response;
    try {ping=await fetcher(`${origin.origin}/ping`,{headers:auth,redirect:'error'});} catch {throw new Error('Influx connection failed');}
    if(!ping.ok)throw new Error(`Influx connection failed (${ping.status})`);
    const query=new URLSearchParams({db,precision:'s'});
    try {response=await fetcher(`${origin.origin}/write?${query}`,{method:'POST',headers:{...auth,'Content-Type':'text/plain; charset=utf-8'},body:points.join('\n')+'\n',redirect:'error'});} catch {throw new Error('Influx write failed');}
    if(!response.ok)throw new Error(`Influx write failed (${response.status})`);
  })();}};
}
