import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {NativeApiHost,NativeApiCounts} from './api-host.js';

// Python >QdHHB: request end (epoch ms), duration (ms), step index, HTTP code and pass flag.
const recordSize=21;
const maxBytes=64*1024*1024;

async function publishSamples(host:NativeApiHost,file:string,requests:number,
  remaining:Map<string,NativeApiCounts>){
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
        const {bytesRead}=await fd.read(data,offset,bytes-offset,null);
        if(!bytesRead)throw Error();
        offset+=bytesRead;
      }
    }finally{await fd.close();}
    // Reconcile every step before publishing even the first sample.
    for(let i=0;i<data.length;i+=recordSize){
      const timestamp=Number(data.readBigUInt64BE(i)),elapsed=data.readDoubleBE(i+8);
      const counts=remaining.get(requestIds[data.readUInt16BE(i+16)]);
      const status=data.readUInt16BE(i+18),passed=data[i+20];
      if(!Number.isSafeInteger(timestamp)||timestamp<=0||!Number.isFinite(elapsed)||elapsed<0||
         (status<100&&(status!==0||passed!==0))||status>599||passed>1||
         !counts||--counts.requests<0||(!passed&&--counts.failed<0))throw Error();
    }
    for(const counts of remaining.values())if(counts.requests||counts.failed)throw Error();
  }catch{
    signal.throwIfAborted();
    throw Error('Locust did not produce valid request samples');
  }
  for(let i=0;i<data.length;i+=recordSize){
    signal.throwIfAborted();
    const code=data.readUInt16BE(i+18);
    sample({timestampMs:Number(data.readBigUInt64BE(i)),elapsedMs:data.readDoubleBE(i+8),
      label:requestIds[data.readUInt16BE(i+16)],passed:data[i+20]===1,...(code?{responseCode:String(code)}:{})});
  }
}

export async function locustApiLaunch(host:NativeApiHost):Promise<NativeApiCounts> {
  const {cwd,summary,signal}=host;
  signal.throwIfAborted();
  // Locust appends .json and serializes final per-request stats on shutdown.
  // Never reuse a previous result or combine --json-file with --json (which resets stats).
  const prefix='locust-'+randomUUID();
  const file=prefix+'.samples';
  if(host.sample&&(!host.requestIds||summary.requests*recordSize>maxBytes))
    throw Error('Locust requires request IDs and at most 64 MiB of samples');
  const exit=await host.run(process.env.MINIPERF_LOCUST_PATH||'locust',[
    '-f','locustfile.py','--headless','--only-summary','--json-file',prefix,
  ],{grant:summary.runtimeCalls>0,...(host.sample?{env:{MINIPERF_LOCUST_SAMPLES:file}}:{})});
  signal.throwIfAborted();

  const counts=new Map<string,NativeApiCounts>();
  let requests=0,failed=0;
  try {
    const rows:unknown=JSON.parse(await readFile(join(cwd,prefix+'.json'),'utf8'));
    signal.throwIfAborted();
    const perStep=summary.users*summary.iterations;
    if(!Array.isArray(rows)||!rows.length||rows.length>summary.requests/perStep)throw Error();
    for(const {name,method,num_requests:count,num_failures:errors} of rows){
      if(typeof name!=='string'||!name||counts.has(name)||!['GET','POST','PUT','DELETE'].includes(method)||
         !Number.isSafeInteger(count)||count<1||count>perStep||
         !Number.isSafeInteger(errors)||errors<0||errors>count)throw Error();
      counts.set(name,{requests:count,failed:errors});
      requests+=count;
      failed+=errors;
    }
  } catch {
    signal.throwIfAborted();
    throw Error('Locust did not produce valid final request counts');
  }
  // An assertion can skip the rest of an iteration. A clean run cannot be short.
  if(!failed&&(exit!==0||requests!==summary.requests))throw Error('Locust did not complete successfully');
  if(host.sample)await publishSamples(host,file,requests,counts);
  return {requests,failed};
}
