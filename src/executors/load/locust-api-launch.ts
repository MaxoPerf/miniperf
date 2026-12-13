import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {NativeApiHost,NativeApiCounts} from './api-host.js';

export async function locustApiLaunch(host:NativeApiHost):Promise<NativeApiCounts> {
  const {cwd,summary,signal}=host;
  signal.throwIfAborted();
  // Locust appends .json and serializes final per-request stats on shutdown.
  // Never reuse a previous result or combine --json-file with --json (which resets stats).
  const prefix='locust-'+randomUUID();
  const exit=await host.run(process.env.MINIPERF_LOCUST_PATH||'locust',[
    '-f','locustfile.py','--headless','--only-summary','--json-file',prefix,
  ],{grant:summary.runtimeCalls>0});
  signal.throwIfAborted();

  let requests=0,failed=0;
  try {
    const rows:unknown=JSON.parse(await readFile(join(cwd,prefix+'.json'),'utf8'));
    signal.throwIfAborted();
    const seen=new Set<string>();
    const perStep=summary.users*summary.iterations;
    if(!Array.isArray(rows)||!rows.length||rows.length>summary.requests/perStep)throw Error();
    for(const {name,method,num_requests:count,num_failures:errors} of rows){
      if(typeof name!=='string'||!name||seen.has(name)||!['GET','POST','PUT','DELETE'].includes(method)||
         !Number.isSafeInteger(count)||count<1||count>perStep||
         !Number.isSafeInteger(errors)||errors<0||errors>count)throw Error();
      seen.add(name);
      requests+=count;
      failed+=errors;
    }
  } catch {
    signal.throwIfAborted();
    throw Error('Locust did not produce valid final request counts');
  }
  // An assertion can skip the rest of an iteration. A clean run cannot be short.
  if(!failed&&(exit!==0||requests!==summary.requests))throw Error('Locust did not complete successfully');
  return {requests,failed};
}
