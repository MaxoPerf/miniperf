import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {monitorEventLoopDelay} from 'node:perf_hooks';

const durationMs=2000;
const responseDelayMs=5;
const concurrency=[1,4,16,64];

async function measure({port,directory,users,control}){
  const {executeProject}=await import('../dist/journey/engine.js');
  const {parseProject}=await import('../dist/journey/project.js');
  assert.ok(Number.isInteger(port)&&port>0&&port<=65535&&concurrency.includes(users));
  const targetPerSecond=users*50;
  const execution={scenario:'read',executor:'http',concurrency:users,...(control?{iterations:1}:
    {duration:durationMs+'ms',arrivalRate:targetPerSecond})};
  const request={url:'http://127.0.0.1:'+port+'/',headers:{'X-User':'${user.id}'},status:200,timeout:'2s',followRedirects:false};
  const plan=parseProject(JSON.stringify({version:1,execution:[execution],scenarios:{read:{steps:[{request}]}}}),
    join(directory,'project.yaml'));

  let peakRssBytes=0,peakHeapUsedBytes=0;
  function sampleMemory(){
    const {rss,heapUsed}=process.memoryUsage();
    peakRssBytes=Math.max(peakRssBytes,rss);
    peakHeapUsedBytes=Math.max(peakHeapUsedBytes,heapUsed);
  }
  const loop=monitorEventLoopDelay({resolution:5});
  let start,timer,registration,admitted,completed=0,errors=0,requests=0,status;
  const options={
    directory,signal:AbortSignal.timeout(durationMs+5000),
    onExecutionStart(){
      sampleMemory();
      timer=setInterval(sampleMemory,20);
      loop.enable();
      start=performance.now();
    },
    controls:{
      registerNative(_id,_scope,actor){registration=actor;},
      unregister(){admitted=registration.snapshot().admitted;}
    },
    sample(row){
      if(row.sampleKind==='request'){
        requests++;
        status=Number(row.responseCode);
        if(row.outcome!=='passed')errors++;
      }
      if(row.sampleKind==='transaction'&&row.outcome==='passed')completed++;
    }
  };
  let report;
  try {
    report=await executeProject(plan,options);
  } catch(error){
    if(!control||status!==503||errors!==1)throw error;
  } finally {
    loop.disable();
    clearInterval(timer);
    sampleMemory();
  }
  const elapsedMs=performance.now()-start;
  assert.equal(requests,admitted);
  assert.equal(completed+errors,admitted);
  if(control){
    assert.equal(report,undefined,'Expected a failed HTTP assertion');
    return {status,admitted,requests,completed,errors};
  }
  assert.ok(admitted>0&&loop.count>0,'Missing admissions or event loop samples');
  assert.equal(report.completed,completed);
  assert.equal(report.failed,errors);
  const admittedPerSecond=admitted*1000/durationMs;
  return {users,durationMs,elapsedMs,targetPerSecond,admitted,requests,completed,errors,
    admittedPerSecond,completedPerSecond:completed*1000/elapsedMs,saturated:admittedPerSecond<targetPerSecond*0.95,
    peakRssBytes,peakHeapUsedBytes,loopDelayP99Ms:loop.percentile(99)/1e6,loopDelayMaxMs:loop.max/1e6};
}

// Each point gets a fresh runner process. The target's allocations and timers stay in the parent.
async function point(signal,users,control=false){
  let requests=0;
  const seen=new Set();
  const server=createServer((req,res)=>{
    requests++;
    seen.add(req.headers['x-user']);
    setTimeout(()=>res.writeHead(control?503:200).end('ok'),responseDelayMs);
  });
  const directory=await mkdtemp(join(process.cwd(),'.journey-benchmark-'));
  try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    signal.throwIfAborted();
    const child=fork(import.meta.filename,[],{timeout:12000,env:{}});
    let row;
    child.once('message',result=>{row=result;});
    child.send({port:server.address().port,directory,users,control});
    const stop=()=>child.kill();
    signal.addEventListener('abort',stop,{once:true});
    const [exit,reason]=await once(child,'close').finally(()=>signal.removeEventListener('abort',stop));
    signal.throwIfAborted();
    assert.ok(exit===0&&row,'Journey runner failed ('+(reason??exit)+')');
    assert.equal(requests,row.requests,'Loopback request count differs from the native samples');
    for(const id of seen)assert.ok(Number.isInteger(Number(id))&&Number(id)>=1&&Number(id)<=users,'Invalid virtual user ID');
    return control?row:{...row,activeUsers:seen.size};
  } finally {
    server.close();
    server.closeAllConnections();
    await rm(directory,{recursive:true,force:true});
  }
}

if(process.argv.length!==2)throw Error('The local benchmark takes no arguments');
if(process.send){
  const [config]=await once(process,'message');
  process.send(await measure(config));
} else {
  const stop=new AbortController();
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>stop.abort());
  const control=await point(stop.signal,1,true);
  const points=[];
  for(const users of concurrency)points.push(await point(stop.signal,users));
  console.log(JSON.stringify({schemaVersion:1,node:process.version,responseDelayMs,control,points,
    firstSaturatedUsers:points.find(row=>row.saturated)?.users??null},null,2));
}
