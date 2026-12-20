// Pure helpers shared by scripts/benchmark-api-engines.mjs and `miniperf bench`.
// No argv parsing, no SLO file, no server and no throw at import time: callers pass `profile` and `origin`.
import {request as httpRequest,Agent} from 'node:http';
import {readFileSync,readdirSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {stringify} from 'yaml';
import {runNativeApi} from '../dist/journey/api-native-run.js';

export const configured={k6:'K6_PATH',jmeter:'JMETER_PATH',locust:'LOCUST_PATH',gatling:'GATLING_PROJECT'};
/** Engines whose MINIPERF_* variable is set in `env`. */
export const configuredEngines=(env=process.env)=>Object.keys(configured).filter(engine=>env['MINIPERF_'+configured[engine]]);

// Processes this one started and that are still alive, from /proc.
export function descendants(){
  const parent=new Map(),rss=new Map();
  for(const id of readdirSync('/proc').filter(name=>/^\d+$/.test(name))){
    try{
      const stat=readFileSync('/proc/'+id+'/stat','utf8');
      const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
      parent.set(Number(id),Number(fields[1]));
      rss.set(Number(id),Number(fields[21])*4096);
    }catch{/* exited */}
  }
  const found=new Set([process.pid]);
  for(let changed=true;changed;){
    changed=false;
    for(const [id,ppid] of parent)if(found.has(ppid)&&!found.has(id)){found.add(id);changed=true;}
  }
  found.delete(process.pid);
  return [...found].map(id=>({id,rss:rss.get(id)??0}));
}

function percentile(sorted,p){
  return sorted.length?sorted[Math.min(sorted.length-1,Math.ceil(sorted.length*p/100)-1)]:0;
}

export function summarize({latencies,stamps,wallMs,expected,peakRss,cpuMs,leaked}){
  const sorted=[...latencies].sort((a,b)=>a-b);
  const span=Math.max(1,Math.max(...stamps)-Math.min(...stamps));
  return {requests:latencies.length,droppedRequests:Math.max(0,expected-latencies.length),wallMs,
    sustainedRps:latencies.length*1000/span,p50Ms:percentile(sorted,50),p95Ms:percentile(sorted,95),
    p99Ms:percentile(sorted,99),peakRssBytes:peakRss,hostCpuMsPer1kRequests:cpuMs*1000/Math.max(1,latencies.length),
    leakedWorkers:leaked};
}

// Samples memory of this process and every child until stopped.
function watchMemory(){
  let peak=process.memoryUsage().rss;
  const timer=setInterval(()=>{peak=Math.max(peak,process.memoryUsage().rss+descendants().reduce((n,p)=>n+p.rss,0));},50);
  return {stop(){clearInterval(timer);return peak;}};
}

export async function leakedAfter(){
  for(let i=0;i<20;i++){
    if(!descendants().length)return 0;
    await sleep(100);
  }
  return descendants().length;
}

export function baseline(origin,iterationCount,{users}){
  const agent=new Agent({keepAlive:true,maxSockets:users});
  const latencies=[],stamps=[];
  const hit=()=>new Promise((resolve,reject)=>{
    const start=performance.now();
    const req=httpRequest(origin+'/',{agent},res=>{res.resume();res.on('end',()=>{
      latencies.push(performance.now()-start);stamps.push(Date.now());resolve();});});
    req.on('error',reject);req.end();
  });
  return (async()=>{
    const cpu=process.cpuUsage(),start=performance.now();
    await Promise.all(Array.from({length:users},async()=>{for(let i=0;i<iterationCount;i++)await hit();}));
    const usage=process.cpuUsage(cpu);
    agent.destroy();
    return {latencies,stamps,wallMs:performance.now()-start,cpuMs:(usage.user+usage.system)/1000};
  })();
}

export const project=(origin,iterationCount,runtime,{users})=>stringify({version:1,
  execution:[{executor:'http',scenario:'bench',concurrency:users,iterations:iterationCount}],
  scenarios:{bench:{steps:[{id:'ping',request:{url:origin+'/',status:200}},
    ...(runtime?[{id:'verdict',ai:{mode:'runtime',action:'assert',instruction:'Is the reply ok?'}}]:[])]}}});

export const pass=({observationId})=>({kind:'assertion',schemaVersion:2,observationId,outcome:'pass'});

export async function measureEngine(engine,origin,iterationCount,profile){
  const latencies=[],stamps=[];
  const watch=watchMemory(),cpu=process.cpuUsage(),start=performance.now();
  const result=await runNativeApi(project(origin,iterationCount,false,profile),engine,{signal:AbortSignal.timeout(110000),allowGenerated:true,
    sample:row=>{latencies.push(row.elapsedMs);stamps.push(row.timestampMs);}});
  const usage=process.cpuUsage(cpu);
  const wallMs=performance.now()-start,peakRss=watch.stop();
  if(!result.ok)throw Error(engine+' benchmark run failed');
  return {latencies,stamps,wallMs,peakRss,cpuMs:(usage.user+usage.system)/1000,leaked:await leakedAfter()};
}

