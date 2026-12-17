import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

// Same loopback target, user counts and arrival rates as scripts/benchmark-journeys.mjs, driven by k6 and Vegeta.
const durationMs=2000;
const responseDelayMs=5;
const exec=promisify(execFile);

/** Pure comparison of one point: requests the target served per second of the load window, as a share of the target and of MiniPerf.
 *  Wall time includes each tool's startup, so the served rate divides by the configured window instead. */
export function compare(row){
  const target=row.targetPerSecond;
  const out={users:row.users,targetPerSecond:target,tools:{}};
  for(const [name,value] of Object.entries(row.tools)){
    assert.ok(Number.isFinite(value.servedPerSecond)&&value.servedPerSecond>=0,name+' has no rate');
    out.tools[name]={...value,shareOfTarget:value.servedPerSecond/target,
      shareOfMiniperf:value.servedPerSecond/row.tools.miniperf.servedPerSecond};
  }
  return out;
}

async function countedRun(run){
  let requests=0;
  const server=createServer((req,res)=>{requests++;setTimeout(()=>res.writeHead(200).end('ok'),responseDelayMs);});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const started=performance.now();
    const result=await run(server.address().port);
    const elapsedMs=performance.now()-started;
    return {...result,serverRequests:requests,elapsedMs,servedPerSecond:requests*1000/durationMs};
  } finally { server.close();server.closeAllConnections(); }
}

async function k6Point(binary,users,rate){
  const directory=await mkdtemp(join(tmpdir(),'miniperf-bench-k6-'));
  try {
    return await countedRun(async port=>{
      await writeFile(join(directory,'s.js'),`import http from 'k6/http';
export const options={summaryTrendStats:['p(99)'],scenarios:{s:{executor:'constant-arrival-rate',rate:${rate},timeUnit:'1s',duration:'${durationMs}ms',preAllocatedVUs:${users},maxVUs:${users}}}};
export default function(){http.get('http://127.0.0.1:${port}/');}
`);
      await exec(binary,['run','--quiet','--no-usage-report','--summary-export',join(directory,'out.json'),join(directory,'s.js')],
        {cwd:directory,timeout:30000,env:{PATH:process.env.PATH}});
      const metrics=JSON.parse(await readFile(join(directory,'out.json'),'utf8')).metrics;
      return {p99Ms:metrics.http_req_duration['p(99)'],reportedRequests:metrics.http_reqs.count,
        dropped:metrics.dropped_iterations?.count??0};
    });
  } finally { await rm(directory,{recursive:true,force:true}); }
}

function pipeThrough(binary,args,input){
  return new Promise((resolve,reject)=>{
    const child=spawn(binary,args,{stdio:['pipe','pipe','inherit'],env:{PATH:process.env.PATH}});
    const chunks=[];
    child.stdout.on('data',chunk=>chunks.push(chunk));
    child.once('error',reject);
    child.once('close',code=>code===0?resolve(Buffer.concat(chunks)):reject(Error(binary+' exited '+code)));
    child.stdin.end(input);
  });
}

async function vegetaPoint(binary,users,rate){
  return countedRun(async port=>{
    const attack=await pipeThrough(binary,['attack','-rate='+rate+'/s','-duration='+durationMs+'ms','-workers='+users,'-max-workers='+users],
      'GET http://127.0.0.1:'+port+'/\n');
    const result=JSON.parse(await pipeThrough(binary,['report','-type=json'],attack));
    assert.equal(result.status_codes?.['200'],result.requests,'Vegeta saw a non-200 response');
    return {p99Ms:result.latencies['99th']/1e6,reportedRequests:result.requests,dropped:0};
  });
}

async function main(){
  const k6=process.env.MINIPERF_K6_PATH,vegeta=process.env.MINIPERF_VEGETA_PATH;
  if(!k6&&!vegeta)throw Error('Set MINIPERF_K6_PATH and/or MINIPERF_VEGETA_PATH');
  const {stdout}=await exec(process.execPath,[join(import.meta.dirname,'benchmark-journeys.mjs')],{timeout:60000});
  const mini=JSON.parse(stdout);
  const versions={};
  if(k6)versions.k6=(await exec(k6,['version'])).stdout.trim().split('\n')[0];
  if(vegeta)versions.vegeta=(await exec(vegeta,['-version'])).stdout.trim().split('\n')[0];
  const points=[];
  for(const row of mini.points){
    const tools={miniperf:{servedPerSecond:row.requests*1000/durationMs,completedPerSecond:row.completedPerSecond,admittedPerSecond:row.admittedPerSecond,
      serverRequests:row.requests,peakRssBytes:row.peakRssBytes,loopDelayP99Ms:row.loopDelayP99Ms}};
    if(k6)tools.k6=await k6Point(k6,row.users,row.targetPerSecond);
    if(vegeta)tools.vegeta=await vegetaPoint(vegeta,row.users,row.targetPerSecond);
    points.push(compare({users:row.users,targetPerSecond:row.targetPerSecond,tools}));
  }
  console.log(JSON.stringify({schemaVersion:1,node:process.version,responseDelayMs,durationMs,versions,points},null,2));
}

if(import.meta.filename===process.argv[1])await main();
