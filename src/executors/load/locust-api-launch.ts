import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {NativeApiHost,NativeApiCounts} from './api-host.js';
import {completeRequests,labelLimit,mostRequests} from './api-host.js';
import {appendedBytes,whileRunning} from './native-tail.js';

// Python >QdHHB: request end (epoch ms), duration (ms), step index, HTTP code and pass flag.
const recordSize=21;
const maxBytes=64*1024*1024;

function decodeRecord(data:Buffer,i:number,requestIds:readonly string[]){
  const timestampMs=Number(data.readBigUInt64BE(i)),elapsedMs=data.readDoubleBE(i+8);
  const label=requestIds[data.readUInt16BE(i+16)],status=data.readUInt16BE(i+18),passed=data[i+20];
  if(!Number.isSafeInteger(timestampMs)||timestampMs<=0||!Number.isFinite(elapsedMs)||elapsedMs<0||
     label===undefined||(status<100&&(status!==0||passed!==0))||status>599||passed>1)throw Error();
  return {timestampMs,elapsedMs,label,passed:passed===1,...(status?{responseCode:String(status)}:{})};
}

// Publish complete records while Locust runs, so an interrupted run keeps them.
function liveSamples(host:NativeApiHost,file:string){
  const {requestIds,sample,summary,signal}=host;
  const read=appendedBytes(join(host.cwd,file),signal);
  const counts={requests:0,failed:0};
  const remaining=new Map(requestIds?.map(id=>[id,labelLimit(host,id)]));
  let rest=Buffer.alloc(0);
  const next=()=>read(chunk=>{
    const data=Buffer.concat([rest,chunk]);
    let i=0;
    for(;i+recordSize<=data.length;i+=recordSize){
      const row=decodeRecord(data,i,requestIds!),left=remaining.get(row.label)!;
      if(!left)throw Error();
      remaining.set(row.label,left-1);
      sample!(row);
      counts.requests++;
      if(!row.passed)counts.failed++;
    }
    rest=Buffer.from(data.subarray(i));
  });
  return {counts,next};
}

// Reconcile the whole file against Locust's own totals before publishing the rest.
async function publishSamples(host:NativeApiHost,file:string,requests:number,
  remaining:Map<string,NativeApiCounts>,published:number){
  const {requestIds,sample,signal}=host;
  if(!requestIds||!sample)throw Error('Missing Locust request IDs for samples');
  let data:Buffer;
  try{
    const fd=await open(join(host.cwd,file),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const stat=await fd.stat();
      const bytes=requests*recordSize;
      if(!stat.isFile()||stat.size!==bytes||bytes>maxBytes)throw Error();
      data=Buffer.alloc(bytes);
      let offset=0;
      while(offset<bytes){
        signal.throwIfAborted();
        const {bytesRead}=await fd.read(data,offset,bytes-offset,offset);
        if(!bytesRead)throw Error();
        offset+=bytesRead;
      }
    }finally{await fd.close();}
    for(let i=0;i<data.length;i+=recordSize){
      const row=decodeRecord(data,i,requestIds),counts=remaining.get(row.label);
      if(!counts||--counts.requests<0||(!row.passed&&--counts.failed<0))throw Error();
    }
    for(const counts of remaining.values())if(counts.requests||counts.failed)throw Error();
  }catch{
    signal.throwIfAborted();
    throw Error('Locust did not produce valid request samples');
  }
  for(let i=published*recordSize;i<data.length;i+=recordSize){
    signal.throwIfAborted();
    sample(decodeRecord(data,i,requestIds));
  }
}

export async function locustApiLaunch(host:NativeApiHost):Promise<NativeApiCounts> {
  const {cwd,summary,signal}=host;
  signal.throwIfAborted();
  // Locust appends .json and serializes final per-request stats on shutdown.
  // Never reuse a previous result or combine --json-file with --json (which resets stats).
  const prefix='locust-'+randomUUID();
  const file=prefix+'.samples';
  if(host.sample&&(!host.requestIds||mostRequests(host)*recordSize>maxBytes))
    throw Error('Locust requires request IDs and at most 64 MiB of samples');
  const live=host.sample?liveSamples(host,file):undefined;
  const run=await whileRunning(host.run(process.env.MINIPERF_LOCUST_PATH||'locust',[
    '-f','locustfile.py','--headless','--only-summary','--json-file',prefix,
  ],{grant:summary.runtimeCalls>0||host.controlBridge===true,...(host.sample?{env:{MINIPERF_LOCUST_SAMPLES:file}}:{})}),async()=>live?.next());
  const exit=run.code;
  const stopped=!!host.stopping?.aborted;
  signal.throwIfAborted();
  // A stopped run has no complete totals. Keep every complete record it wrote.
  if(run.error||stopped){
    try{
      if(run.error)throw run.error;
      await live?.next();
    }catch{
      signal.throwIfAborted();
      throw Error('Locust did not produce valid request samples');
    }
    return live?.counts??{requests:0,failed:0};
  }

  const counts=new Map<string,NativeApiCounts>();
  let requests=0,failed=0;
  try {
    const rows:unknown=JSON.parse(await readFile(join(cwd,prefix+'.json'),'utf8'));
    signal.throwIfAborted();
    const perStep=summary.users*summary.iterations;
    if(!Array.isArray(rows)||!rows.length)throw Error();
    // Locust keeps one row per name and method. A runtime follow-up may vary its method.
    const seen=new Set<string>();
    for(const {name,method,num_requests:count,num_failures:errors} of rows){
      if(typeof name!=='string'||!name||seen.has(method+' '+name)||
         !['GET','HEAD','POST','PUT','PATCH','DELETE'].includes(method)||
         !Number.isSafeInteger(count)||count<1||!Number.isSafeInteger(errors)||errors<0||errors>count)throw Error();
      seen.add(method+' '+name);
      const total=counts.get(name)??{requests:0,failed:0};
      if(total.requests+count>labelLimit(host,name))throw Error();
      counts.set(name,{requests:total.requests+count,failed:total.failed+errors});
      requests+=count;
      failed+=errors;
    }
    // Distinct users can choose different arms, so the union can exceed any one path.
    if(host.variable&&host.requestIds){
      const ids=new Set(host.requestIds);
      for(const name of counts.keys())if(!ids.has(name))throw Error();
      if(requests>mostRequests(host))throw Error();
    }else if(counts.size>summary.requests/perStep)throw Error();
  } catch {
    signal.throwIfAborted();
    throw Error('Locust did not produce valid final request counts');
  }
  // An assertion can skip the rest of an iteration. A clean run cannot be short.
  if(!failed&&(exit!==0||!completeRequests(host,requests)))throw Error('Locust did not complete successfully');
  if(host.sample)await publishSamples(host,file,requests,counts,live!.counts.requests);
  return {requests,failed};
}
