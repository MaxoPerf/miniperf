// node scripts/benchmark-api-engines.mjs [--engines k6,jmeter] [--gate] [--output FILE]
// Runs each configured native API engine and a handwritten Node baseline against the same loopback
// server at the same users and iterations, then injects provider and worker faults.
// Engines are found through MINIPERF_K6_PATH, _JMETER_PATH, _LOCUST_PATH and _GATLING_PROJECT.
import {createServer,request as httpRequest,Agent} from 'node:http';
import {once} from 'node:events';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {stringify} from 'yaml';
import {runNativeApi} from '../dist/journey/api-native-run.js';
import {evaluateSlo} from './api-engine-slo.mjs';

const configured={k6:'K6_PATH',jmeter:'JMETER_PATH',locust:'LOCUST_PATH',gatling:'GATLING_PROJECT'};
const args=process.argv.slice(2);
const flag=name=>args.includes('--'+name);
const option=name=>{const i=args.indexOf('--'+name);return i<0?undefined:args[i+1];};
const slo=JSON.parse(readFileSync(new URL('../docs/api-engine-slo.json',import.meta.url),'utf8'));
const {users,iterations,sustainedIterations,serverDelayMs,providerSlowMs}=slo.profile;
const requested=option('engines')?.split(',')??Object.keys(configured);
const engines=requested.filter(engine=>{
  if(!Object.hasOwn(configured,engine))throw Error('Unknown engine '+engine);
  return process.env['MINIPERF_'+configured[engine]];
});
if(!engines.length)throw Error('No engine is configured. Set MINIPERF_K6_PATH, MINIPERF_JMETER_PATH, MINIPERF_LOCUST_PATH or MINIPERF_GATLING_PROJECT');

// Processes this one started and that are still alive, from /proc.
function descendants(){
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

function summarize({latencies,stamps,wallMs,expected,peakRss,cpuMs,leaked}){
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

async function leakedAfter(){
  for(let i=0;i<20;i++){
    if(!descendants().length)return 0;
    await sleep(100);
  }
  return descendants().length;
}

function baseline(origin,iterationCount){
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

const project=(origin,iterationCount,runtime)=>stringify({version:1,
  execution:[{executor:'http',scenario:'bench',concurrency:users,iterations:iterationCount}],
  scenarios:{bench:{steps:[{id:'ping',request:{url:origin+'/',status:200}},
    ...(runtime?[{id:'verdict',ai:{mode:'runtime',action:'assert',instruction:'Is the reply ok?'}}]:[])]}}});

const pass=({observationId})=>({kind:'assertion',schemaVersion:2,observationId,outcome:'pass'});

async function measureEngine(engine,origin,iterationCount){
  const latencies=[],stamps=[];
  const watch=watchMemory(),cpu=process.cpuUsage(),start=performance.now();
  const result=await runNativeApi(project(origin,iterationCount),engine,{signal:AbortSignal.timeout(110000),allowGenerated:true,
    sample:row=>{latencies.push(row.elapsedMs);stamps.push(row.timestampMs);}});
  const usage=process.cpuUsage(cpu);
  const wallMs=performance.now()-start,peakRss=watch.stop();
  if(!result.ok)throw Error(engine+' benchmark run failed');
  return {latencies,stamps,wallMs,peakRss,cpuMs:(usage.user+usage.system)/1000,leaked:await leakedAfter()};
}

async function fault(engine,origin,kind){
  const calls=users*8;
  const provider={async decideApi(_,evidence){
    if(kind==='provider-outage')throw Error('provider unavailable');
    // Loss and cancellation need a run still in flight when the fault lands.
    if(kind!=='provider-outage')await sleep(kind==='provider-slow'?providerSlowMs:400);
    return pass(evidence);
  }};
  const controller=new AbortController();
  // One evaluator and a one-deep queue under four users: the overflow must fail the run, never pass.
  const pressure=kind==='queue-saturation'?{concurrency:1,queueLimit:1}:{};
  const options={signal:controller.signal,allowGenerated:true,
    runtime:{allowRuntime:true,maxCalls:calls,provider,timeoutMs:5000,...pressure}};
  const run=runNativeApi(project(origin,8,true),engine,options).then(result=>result,error=>({error}));
  if(kind==='worker-loss'){
    await sleep(1000);
    for(const {id} of descendants())try{process.kill(id,'SIGKILL');}catch{/* gone */}
  }
  if(kind==='cancel'){
    await sleep(1000);
    controller.abort();
  }
  const outcome=await run;
  const completed=!outcome.error&&outcome.ok===true;
  // Only the slow provider may finish successfully. Anything else that reports ok is a false pass.
  return {engine,kind:'fault',fault:kind,completed,falsePass:completed&&kind!=='provider-slow',
    ...(kind==='provider-slow'&&!completed&&{notCompleted:true}),leakedWorkers:await leakedAfter()};
}

const server=createServer((req,res)=>setTimeout(()=>res.end('ok'),serverDelayMs));
server.listen(0,'127.0.0.1');await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
const runs=[];
try{
  for(const engine of engines){
    for(const [kind,count] of [['cold',iterations],['warm',iterations],['sustained',sustainedIterations]]){
      const base=await baseline(origin,count);
      const peak=process.memoryUsage().rss;
      const measured=await measureEngine(engine,origin,count);
      runs.push({engine,kind,...summarize({...measured,expected:users*count,peakRss:Math.max(measured.peakRss,peak)}),
        baseline:summarize({...base,expected:users*count,peakRss:peak,leaked:0})});
    }
    for(const kind of ['provider-slow','provider-outage','queue-saturation','worker-loss','cancel'])runs.push(await fault(engine,origin,kind));
  }
}finally{
  server.closeAllConnections();server.close();
}
const results={schemaVersion:1,node:process.version,profile:slo.profile,runs};
if(option('output'))writeFileSync(option('output'),JSON.stringify(results,null,2));
else console.log(JSON.stringify(results,null,2));
if(flag('gate')){
  const violations=evaluateSlo(results,slo);
  for(const text of violations)console.error('SLO violation: '+text);
  if(violations.length)process.exit(1);
  console.error('API engine SLOs met');
}
