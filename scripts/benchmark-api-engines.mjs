// node scripts/benchmark-api-engines.mjs [--engines k6,jmeter] [--gate] [--output FILE]
// Runs each configured native API engine and a handwritten Node baseline against the same loopback
// server at the same users and iterations, then injects provider and worker faults.
// Engines are found through MINIPERF_K6_PATH, _JMETER_PATH, _LOCUST_PATH and _GATLING_PROJECT.
import {createServer,request as httpRequest,Agent} from 'node:http';
import {once} from 'node:events';
import {readFileSync,writeFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {runNativeApi} from '../dist/journey/api-native-run.js';
import {configured,descendants,leakedAfter,summarize,baseline,measureEngine,project,pass} from './api-engine-bench-lib.mjs';
import {evaluateSlo} from './api-engine-slo.mjs';

const args=process.argv.slice(2);
const flag=name=>args.includes('--'+name);
const option=name=>{const i=args.indexOf('--'+name);return i<0?undefined:args[i+1];};
const slo=JSON.parse(readFileSync(new URL('../docs/api-engine-slo.json',import.meta.url),'utf8'));
const {users,iterations,sustainedIterations,serverDelayMs,providerSlowMs}=slo.profile;
const profile=slo.profile;
const requested=option('engines')?.split(',')??Object.keys(configured);
const engines=requested.filter(engine=>{
  if(!Object.hasOwn(configured,engine))throw Error('Unknown engine '+engine);
  return process.env['MINIPERF_'+configured[engine]];
});
if(!engines.length)throw Error('No engine is configured. Set MINIPERF_K6_PATH, MINIPERF_JMETER_PATH, MINIPERF_LOCUST_PATH or MINIPERF_GATLING_PROJECT');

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
  const run=runNativeApi(project(origin,8,true,profile),engine,options).then(result=>result,error=>({error}));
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
      const base=await baseline(origin,count,profile);
      const peak=process.memoryUsage().rss;
      const measured=await measureEngine(engine,origin,count,profile);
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
