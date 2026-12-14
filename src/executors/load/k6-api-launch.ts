import {createReadStream} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline';
import type {NativeApiHost,NativeApiCounts} from './api-host.js';
import {K6Results} from './k6-results.js';

export async function k6ApiLaunch(host:NativeApiHost):Promise<NativeApiCounts>{
  const {signal,summary,cwd,sample}=host;
  // Each exported application request emits a named HTTP check, even on failure.
  // Compare by step so a shortened iteration cannot hide a missing duration.
  const balance=sample?new Map(host.requestIds?.map(id=>[id,0])):undefined;
  if(balance&&!balance.size)throw Error('Missing k6 request IDs');
  signal.throwIfAborted();
  const configured=process.env.MINIPERF_K6_PATH;
  if(configured!==undefined&&!isAbsolute(configured))throw Error('Configured k6 path must be absolute');
  const output='k6-results.json';
  const path=join(cwd,output);
  await (await open(path,'wx',0o600)).close();
  signal.throwIfAborted();
  const code=await host.run(configured??'k6',[
    'run','--quiet','--no-summary','--address','','--no-usage-report','--out','json='+output,'main.js',
  ],{grant:summary.runtimeCalls>0});
  signal.throwIfAborted();
  if(code!==0&&code!==99)throw Error('k6 exited '+code);

  const expected=code===99&&summary.runtimeCalls?host.runtimeThreshold?.():undefined;
  let iterations=0,statusChecks=0,runtimeFailures=0,verified=true;
  const reader=new K6Results();
  const counts={requests:0,failed:0};
  const flush=(final=false)=>reader.flush(async row=>{
    if(!('outcome' in row))throw Error('Unclassified k6 request');
    if(sample&&balance){
      const {timestampMs,elapsedMs,label,responseCode}=row;
      if(!balance.has(label)||timestampMs<=0||elapsedMs===null||
         (responseCode!==undefined&&!/^(?:0|[1-5][0-9]{2})$/.test(responseCode)))
        throw Error('Invalid k6 request sample');
      balance.set(label,balance.get(label)!-1);
      sample({timestampMs,elapsedMs,label,passed:row.outcome==='passed',...(responseCode&&{responseCode})});
    }
    if(row.outcome!=='passed')counts.failed++;
    counts.requests++;
  },final);
  const input=createReadStream(path,{encoding:'utf8',signal});
  const lines=createInterface({input,crlfDelay:Infinity});
  try {
    let n=0;
    for await(const line of lines){
      const point=JSON.parse(line);
      reader.json(point,Buffer.byteLength(line));
      if(balance&&point.type==='Point'){
        const tags=point.data.tags;
        // The general replay reader can fall back to a URL. Never allow that
        // fallback in native runs, even if the URL happens to equal a step ID.
        if(point.metric==='http_req_duration'&&!tags?.name)throw Error('Missing k6 request name');
        if(point.metric==='checks'&&tags?.miniperf_internal!=='runtime'){
          if(tags?.check==='MiniPerf correlation'&&point.data.value===0&&code===99){
            reader.expectExtractionFailure(point.data.metadata?.miniperf_portable_v1);
          }else{
            const id=/^(.+) HTTP [0-9]{3}$/.exec(tags?.check)?.[1];
            if(!id||!balance.has(id))throw Error('Unmatched k6 status check');
            balance.set(id,balance.get(id)!+1);
          }
        }
      }
      if(expected&&point.type==='Point'){
        const {value,tags}=point.data;
        if(point.metric==='iterations'){
          if(value!==1)verified=false;
          iterations++;
        }
        if(point.metric==='checks'){
          if(tags?.miniperf_internal==='runtime'){
            const id=/^MiniPerf runtime (.+)$/.exec(tags.check)?.[1];
            const check=id&&expected.checks.get(id);
            if(!check||(value!==0&&value!==1))verified=false;
            else {
              if(value===0)runtimeFailures++;
              const outcome=value?'passed':'failed';
              if(--check[outcome]<0)verified=false;
            }
          }else if(value===1)statusChecks++;
          else verified=false;
        }
      }
      // Counts need no concurrency gauge correlation. Bound memory even for a burst within one second.
      if(++n%4096===0)await flush();
    }
    await flush(true);
    if(balance&&Array.from(balance.values()).some(n=>n!==0))throw Error('Incomplete k6 timing evidence');
  } catch {
    signal.throwIfAborted();
    // JSON parser diagnostics can reproduce private portions of the native output.
    throw Error('Invalid k6 result stream');
  } finally {
    lines.close();
    input.destroy();
  }
  signal.throwIfAborted();
  // A threshold exit alone cannot distinguish an assertion from an unrelated
  // check failure, an interrupted schedule or a truncated native result stream.
  if(code===99&&!counts.failed){
    if(!expected||!verified||!runtimeFailures||iterations!==summary.users*summary.iterations||
       expected.requests!==counts.requests||statusChecks!==counts.requests||
       Array.from(expected.checks.values()).some(check=>check.passed||check.failed))
      throw Error('k6 exited 99');
  }
  if(!counts.requests||counts.requests>summary.requests||(code===0&&!counts.failed&&counts.requests!==summary.requests))
    throw Error('Unexpected k6 request count');
  return counts;
}
