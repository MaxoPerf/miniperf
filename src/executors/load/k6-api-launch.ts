import {createReadStream} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline';
import type {NativeApiHost,NativeApiCounts} from './api-host.js';
import {K6Results} from './k6-results.js';

export async function k6ApiLaunch(host:NativeApiHost):Promise<NativeApiCounts>{
  const {signal,summary,cwd}=host;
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
