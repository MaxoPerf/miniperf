#!/usr/bin/env node
// Compares the CPU cost of one HTTP request between two built checkouts, in alternating rounds on one host.
//   node scripts/benchmark-http-engine.mjs --base DIR --head DIR --workload get|flow [--rounds 5] [--duration 4000]
//   node scripts/benchmark-http-engine.mjs --head DIR --workload get|flow --cores 1,2,4 [--users 64]
// Each user waits for its response, so few users limit the rate before the cores do. Compare cores with 256 users.
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

const delayMs=5;
const workloads={
  get:origin=>[{request:{url:origin+'/items',status:200}}],
  flow:origin=>[
    {request:{url:origin+'/login',method:'POST',json:{user:'${user.id}',password:'demo'},status:200,
      extract:{token:'$.token'}}},
    {request:{url:origin+'/items',headers:{Authorization:'Bearer ${token}'},query:{user:'${user.id}'},status:200,
      extract:{item:'$.items[0].id'}}},
    {request:{url:origin+'/orders',method:'POST',json:{item:'${item}',quantity:1},status:200}},
  ],
};

// The server runs in its own process, so its CPU never counts as the client's.
function serve(){
  let requests=0;
  const server=createServer((req,res)=>{
    requests++;
    req.resume();
    req.on('end',()=>setTimeout(()=>{
      const login=req.url==='/login';
      res.writeHead(200,{'content-type':'application/json',...(login&&{'set-cookie':'session=s1; Path=/'})});
      res.end(login?'{"token":"t-1234"}':'{"items":[{"id":17}]}');
    },delayMs));
  });
  server.listen(0,'127.0.0.1',()=>process.send(server.address().port));
  process.on('message',()=>{process.send(requests);requests=0;});
  process.on('disconnect',()=>process.exit(0));
}

/** One run in a fresh process. CPU is counted from the start of execution, so startup is left out. */
async function measure({checkout,plan,directory,durationMs,cores}){
  const load=file=>import(pathToFileURL(join(checkout,'dist','journey',file)).href);
  let cpu,started,requests=0,failed=0,report,error;
  const options={directory,signal:AbortSignal.timeout(durationMs+20000),
    onExecutionStart(){cpu=process.cpuUsage();started=performance.now();},
    sample(row){
      if(row.sampleKind!=='request')return;
      requests++;
      if(row.outcome!=='passed')failed++;
    }};
  try {
    if(cores){
      const {runJourney}=await load('api.js');
      // runJourney reports no start of execution, and this mode reads only the request rate.
      options.onExecutionStart();
      report=await runJourney(join(directory,'journey.yaml'),{...options,cores});
    }else{
      const [{executeProject},{parseProject}]=await Promise.all([load('engine.js'),load('project.js')]);
      report=await executeProject(parseProject(plan,join(directory,'journey.yaml')),options);
    }
  } catch(caught){error=caught.message;}
  const elapsedMs=performance.now()-started,used=process.cpuUsage(cpu);
  return {requests,failed,error,cores:report?.cores??1,
    cpuUsPerRequest:(used.user+used.system)/requests,requestsPerSecond:requests*1000/elapsedMs};
}

const median=values=>{
  const sorted=[...values].sort((a,b)=>a-b),middle=sorted.length>>1;
  return sorted.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2;
};

async function main(){
  const {values}=parseArgs({options:{base:{type:'string'},head:{type:'string'},workload:{type:'string'},
    rounds:{type:'string',default:'5'},duration:{type:'string',default:'4000'},cores:{type:'string'},users:{type:'string',default:'64'}}});
  const {workload}=values;
  const rounds=Number(values.rounds),durationMs=Number(values.duration),users=Number(values.users);
  const cores=values.cores?.split(',').map(Number);
  if(!values.head||!Object.hasOwn(workloads,workload??'')||!(rounds>=1&&Number.isInteger(rounds))||
    !(durationMs>=100&&Number.isInteger(durationMs))||!(users>=1&&Number.isInteger(users))||cores?.some(n=>!(n>=1&&Number.isInteger(n)))||!cores===!values.base)
    throw Error('Usage: --base DIR --head DIR --workload get|flow [--rounds N] [--duration MS] [--users N], or --head DIR --workload W --cores 1,2,4 [--users N]');
  const builds=Object.fromEntries((cores?['head']:['base','head']).map(name=>[name,resolve(values[name])]));
  for(const checkout of Object.values(builds))
    if(!existsSync(join(checkout,'dist','journey','engine.js')))throw Error(checkout+' is not built. Run npm run build there.');

  const stop=new AbortController();
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>stop.abort());
  const server=fork(import.meta.filename,['--serve'],{signal:stop.signal,env:{}});
  server.on('error',()=>{});
  try {
    const [port]=await once(server,'message',{signal:stop.signal});
    const plan=JSON.stringify({version:1,execution:[{scenario:'load',executor:'http',concurrency:users,duration:durationMs+'ms'}],
      scenarios:{load:{steps:workloads[workload]('http://127.0.0.1:'+port)}}});
    async function run(checkout,cores){
      const directory=await mkdtemp(join(tmpdir(),'http-bench-'));
      try {
        await writeFile(join(directory,'journey.yaml'),plan);
        const child=fork(import.meta.filename,['--run'],{signal:stop.signal,timeout:durationMs+30000,env:{}});
        let row;
        child.once('message',message=>{row=message;});
        child.send({checkout,plan,directory,durationMs,cores});
        const [code,signal]=await once(child,'close');
        stop.signal.throwIfAborted();
        if(code!==0||!row)throw Error('Runner failed ('+(signal??code)+') for '+checkout);
        server.send('count');
        const [served]=await once(server,'message',{signal:stop.signal});
        if(row.failed)throw Error(row.failed+' request(s) failed in '+checkout+(row.error?': '+row.error:''));
        if(row.error)throw Error(checkout+': '+row.error);
        if(served!==row.requests)throw Error('The server saw '+served+' requests but the samples count '+row.requests+' in '+checkout);
        if(!row.requests)throw Error('No requests were sent by '+checkout);
        return row;
      } finally {await rm(directory,{recursive:true,force:true});}
    }
    const head={schemaVersion:1,node:process.version,workload,users};
    if(cores){
      const results=[];
      for(const n of cores){
        const row=await run(builds.head,n);
        if(row.cores!==n)throw Error('This build cannot run on '+n+' cores: it has no cores option yet');
        results.push({cores:n,requestsPerSecond:Math.round(row.requestsPerSecond)});
      }
      console.log(JSON.stringify({...head,head:results,failedRequests:0}));
      return;
    }
    const rows={base:[],head:[]};
    for(let round=0;round<rounds;round++)
      // Swap the order each round, so drifting host load favors neither build.
      for(const name of round%2?['head','base']:['base','head'])rows[name].push(await run(builds[name]));
    const summary=list=>({cpuUsPerRequest:list.map(row=>Math.round(row.cpuUsPerRequest)),
      median:Math.round(median(list.map(row=>row.cpuUsPerRequest))),
      requestsPerSecond:Math.round(median(list.map(row=>row.requestsPerSecond)))});
    console.log(JSON.stringify({...head,rounds,base:summary(rows.base),head:summary(rows.head),
      ratio:Math.round(median(rows.head.map(row=>row.cpuUsPerRequest))/median(rows.base.map(row=>row.cpuUsPerRequest))*100)/100,
      failedRequests:0}));
  } finally {server.kill();}
}

if(process.argv[2]==='--serve')serve();
else if(process.argv[2]==='--run'){
  const [config]=await once(process,'message');
  process.send(await measure(config),()=>process.exit(0));
} else await main().catch(error=>{console.error(error.message);process.exitCode=1;});
