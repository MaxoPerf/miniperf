import {chromium} from 'playwright-core';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdtemp,open,rm,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import {playwrightControlExport} from '../executors/functional/playwright-control-export.js';
import {seleniumControlExport} from '../executors/functional/selenium-control-export.js';
import {k6BrowserControlExport} from '../executors/load/k6-browser-control-export.js';
import {k6BrowserRequest} from '../executors/load/k6-results.js';
import {stopChild} from '../stop-child.js';
import {startNativeControlBridge,type HostControlItem} from './api-native-control.js';
import {startK6Evidence} from './browser-control-k6.js';
import {openControlVisit} from './broker.js';
import {childSlots,controlTree,preparedControl} from './control.js';
import {estimateBillable} from './decision-budget.js';
import {fields,type Journey} from './project.js';
import {runtimeNode,type ReplayReceipt} from './runtime-step.js';
import type {BrowserControlExecutor} from './engine.js';
import type {SampleObservation} from '../results.js';

const require=createRequire(import.meta.url);

// Compile before starting the host. The separately generated adapter never
// receives instructions, model credentials or permission to choose other nodes.
export function browserControlProgram(plan:Journey,trustTools=false){
  const driver=plan.browserDriver;
  const browser=plan.browsers[0];
  if(plan.browsers.length!==1||browser!=='chrome'&&browser!=='chromium')throw Error('Unsupported reviewed browser');
  // The adapter of a native browser driver reads pages. A reply is read by the journey executor only.
  if(driver&&plan.controls?.some(node=>node.evidence==='http'))throw Error(driver+' cannot answer a question after a request or tool step. Select the journey executor.');
  const reviewed=controlTree(plan.steps,'browser',plan.sources);
  if(!driver||!reviewed.length||!isDeepStrictEqual(plan.controls,reviewed))throw Error('Missing reviewed browser controls');
  const first=fields(plan.steps[0],'first browser step');
  if(typeof first.go!=='string')throw Error('Native browser controls need an initial navigation');
  const origin=new URL(first.go).origin;
  const nodes=new Map(reviewed.map(node=>[node.path,node]));
  const compiledPredicates=new Map<string,import('./predicate.js').Predicate>();
  function walk(steps:unknown[],base:string):HostControlItem[]{
    const trace:HostControlItem[]=[];
    for(const [index,value] of steps.entries()){
      const path=base+'['+index+']',row=fields(value,path);
      const node=nodes.get(path);
      const children=Object.fromEntries(childSlots(row).map(slot=>[slot.key,walk(slot.steps,path+'.'+slot.key)]));
      if(node){
        const binding=preparedControl(row);
        if(binding?.predicate)compiledPredicates.set(path,binding.predicate);
        const {controlVersion,evidence,refresh,...control}=node;
        trace.push({...control,children});
      }else if(row.if!==undefined){
        if(children.then.length||children.else?.length)trace.push({kind:'predicate',expression:row.if,then:children.then,else:children.else??[]});
      }else if(row.transaction!==undefined)trace.push(...children.steps);
      else if(row.repeat!==undefined){
        const body=children.steps??children.do;
        if(body.length)trace.push({kind:'repeat',count:Number(row.repeat),steps:body});
      }
    }
    return trace;
  }
  const reviewedBrowser:'chrome'|'chromium'=browser;
  const control=walk(plan.steps,'steps');
  const hostCapture=driver==='k6-browser'||compiledPredicates.size>0;
  function generate(user:number,iteration:number){
    const settings={origin,browser:reviewedBrowser,trustTools,user,iteration,hostCapture};
    if(driver==='k6-browser')return k6BrowserControlExport(plan.steps,{...settings,captureMode:'host'});
    if(driver==='selenium')return seleniumControlExport(plan.steps,{...settings,
      runtimeModule:new URL('./browser-control-selenium.js',import.meta.url).href});
    return playwrightControlExport(plan.steps,{...settings,runtimeModule:new URL('./runtime.js',import.meta.url).href,
      playwrightModule:pathToFileURL(require.resolve('playwright-core')).href});
  }
  generate(1,1);
  return {origin,browser:reviewedBrowser,driver,generate,nodes,control,hostCapture,compiledPredicates};
}

export function browserControlFile(driver:string,user:number,iteration:number){
  return 'main-'+user+'-'+iteration+(driver==='k6-browser'?'.js':'.mjs');
}

type Timing={label:string;timestampMs:number;elapsedMs:number;passed:boolean};
async function launch(program:ReturnType<typeof browserControlProgram>,user:number,iteration:number,
    environment:Record<string,string>,signal:AbortSignal,sample:(data:Timing)=>void,secrets:string[]){
  const k6=program.driver==='k6-browser';
  const cwd=await mkdtemp(join(tmpdir(),'miniperf-browser-'));
  try{
    const script=join(cwd,k6?'main.js':'main.mjs');
    await writeFile(script,program.generate(user,iteration),{flag:'wx',mode:0o600,signal});
    const masks=join(cwd,'masks');
    await writeFile(masks,JSON.stringify(secrets),{flag:'wx',mode:0o600,signal});
    const fd=await open(masks,'r');
    try{
      if(process.platform!=='win32')await unlink(masks);
      signal.throwIfAborted();
      const chrome=process.env.MINIPERF_TEST_CHROME;
      const child=spawn(k6?process.env.MINIPERF_K6_PATH??'k6':process.execPath,k6?
        ['run','--quiet','--address','','--no-usage-report','--out','json','--system-tags','method,status,scenario',script]:[script],{
        cwd,detached:process.platform!=='win32',windowsHide:true,stdio:['ignore',k6?'pipe':'ignore',process.env.MINIPERF_NATIVE_DIAG?'pipe':'ignore',fd.fd,k6?'ignore':'pipe'],
        env:{...(k6&&{K6_NO_SUMMARY:'true'}),PATH:process.env.PATH,HOME:cwd,TMPDIR:tmpdir(),MINIPERF_TEST_CHROME:chrome,
          ...(program.browser==='chromium'&&{MINIPERF_RUNTIME_CHROMIUM_PATH:chromium.executablePath()}),
          ...(process.platform==='win32'&&{LOCALAPPDATA:process.env.LOCALAPPDATA,ProgramFiles:process.env.ProgramFiles,
            'ProgramFiles(x86)':process.env['ProgramFiles(x86)']}),
          PLAYWRIGHT_BROWSERS_PATH:process.env.PLAYWRIGHT_BROWSERS_PATH,
          MINIPERF_RUNTIME_SAMPLES:'1',...environment}});
      const closed=new Promise<number|null>(resolve=>child.once('close',resolve));
      let diag='';child.stderr?.on('data',c=>{diag=(diag+c).slice(-1500);}); // TEMPORARY diagnostics
      let error=false,stopping:Promise<void>|undefined;
      const stop=()=>{stopping??=stopChild(child,closed,2000).catch(()=>{error=true;});};
      child.once('error',()=>{error=true;});
      // k6 writes NDJSON to stdout. Only browser request points count.
      // Node adapters write one timing per application action on fd 4.
      const stream=k6?child.stdout!:child.stdio[4]!;
      let pending='',samples=0;
      stream.on('data',chunk=>{
        try{
          pending+=chunk.toString();
          let end;
          while((end=pending.indexOf('\n'))!==-1){
            const point=JSON.parse(pending.slice(0,end));
            pending=pending.slice(end+1);
            if(k6&&(point.type!=='Point'||point.metric!=='browser_http_req_duration'))continue;
            const timing=k6?k6BrowserRequest(point):point;
            if(!timing)throw Error('Missing native browser request measurement');
            sample(timing);
            samples++;
          }
          if(pending.length>65536)throw Error();
        }catch{error=true;stop();}
      });
      stream.on('error',()=>{error=true;stop();});
      signal.addEventListener('abort',stop,{once:true});
      if(signal.aborted)stop();
      const code=await closed;
      signal.removeEventListener('abort',stop);
      await stopping;
      signal.throwIfAborted();
      if(error||code!==0||pending||!samples){
        const exit=code??child.signalCode??'unknown';
        const detail=error||pending?', process or sample stream error':'';
        throw Error(program.driver+' native browser failed (exit '+exit+', samples '+samples+detail+'). Check driver availability and control receipts.'+(diag?' stderr: '+diag:''));
      }
    }finally{await fd.close();}
  }finally{await rm(cwd,{recursive:true,force:true});}
}

export const executeBrowserControls:BrowserControlExecutor=async(plan,options,assignment,runId,writer,receipts,verifiedFiles,formSecrets=[])=>{
  const program=browserControlProgram(plan,options.trustTools);
  const {driver,browser,origin,nodes,control,generate,compiledPredicates}=program;
  if(verifiedFiles)program.generate=(user,iteration)=>{
    const text=verifiedFiles[browserControlFile(driver,user,iteration)];
    if(text!==generate(user,iteration))throw Error('Native browser script differs from the frozen journey');
    return text;
  };
  const shard=assignment?.partition??{index:0,count:1};
  const users=Math.ceil((plan.concurrency-shard.index)/shard.count),iterations=plan.pacing.iterations!;
  const broker=assignment?.broker;
  if(assignment&&(assignment.browserDriver!==driver||
    ([...nodes.keys()].some(path=>!compiledPredicates.has(path))&&!broker?.revision)))
    throw Error('Missing managed browser grant');
  const driverEnvironment:Record<string,string>={};
  if(driver==='selenium'){
    if(assignment&&process.env.MINIPERF_SELENIUM_NO_SANDBOX==='1')
      driverEnvironment.MINIPERF_SELENIUM_NO_SANDBOX='1';
    if(browser==='chromium'&&process.env.MINIPERF_CHROMIUM_DRIVER_PATH)
      driverEnvironment.MINIPERF_CHROMIUM_DRIVER_PATH=process.env.MINIPERF_CHROMIUM_DRIVER_PATH;
  }
  const stop=new AbortController(),drainStop=new AbortController();
  const cancellationSignal=AbortSignal.any([options.signal,drainStop.signal]);
  const signal=AbortSignal.any([cancellationSignal,stop.signal]);
  const scenario=plan.name;
  const publish=(row:ReplayReceipt)=>{
    receipts.push(JSON.stringify({...row,step:row.path}));
    options.onRuntimeReceipt?.(row);
  };
  const observers=new Map<string,Awaited<ReturnType<typeof startK6Evidence>>>();
  const deadlines=new Map<string,ReturnType<typeof setTimeout>>();
  const host=await startNativeControlBridge({control,users,iterations,shard,signal,cancellationSignal,evidence:'page',
    onBrowserDeadline({user,iteration},deadline){
      if(!program.hostCapture)return;
      const key=user+':'+iteration;
      clearTimeout(deadlines.get(key));
      deadlines.delete(key);
      const observer=observers.get(key);
      if(observer&&Number.isFinite(deadline)){
        deadlines.set(key,setTimeout(()=>{void observer.close().catch(error=>{failure??=error;stop.abort();});},
          Math.max(0,Math.ceil(deadline-performance.now()))));
      }
    },
    pageVerifier:program.hostCapture?({user,iteration})=>{
      const observer=observers.get(user+':'+iteration);
      if(!observer)throw Error('Missing browser evidence observer');
      return observer;
    }:undefined,
    scenario,compiledPredicates,allowRuntime:true,maxCalls:estimateBillable(plan).peakDemand!,provider:options.provider??{},
    openVisit:broker&&assignment?(start,_node,active)=>openControlVisit(broker,runId,assignment.runnerId,broker.revision!,
      nodes.get(start.path)!,{nodeId:start.nodeId,path:start.path,user:start.user,iteration:start.iteration,
        loop:start.loop,attempt:1},origin,active,scenario):undefined,
    onReceipt({path,user,iteration,visitId,loop},attempt,receipt){
      publish({...runtimeNode(scenario,path,'decide'),...receipt,scenario,browser,userId:user,iteration,runId,visitId,
        loop,attempt,invocationId:receipt.observationId,event:'decision',chargeStatus:compiledPredicates.has(path)?'unbilled':'unknown',actionMs:0});
    },
    onTerminal({path,user,iteration,visitId,loop,outcome,bodyCount,skippedSlots},attempt,receipt,unconfirmed,reason){
      const ok=outcome==='passed';
      publish({...runtimeNode(scenario,path,'decide'),scenario,browser,userId:user,iteration,runId,visitId,
        loop,attempt,invocationId:visitId,event:'terminal',bodyCount,skippedSlots,chargeStatus:compiledPredicates.has(path)?'unbilled':attempt?'unknown':'unbilled',
        outcome:ok?'passed':'operational_failure',decisions:0,aiMs:0,actionMs:0,observationId:receipt?.observationId,
        reasonCode:unconfirmed?'RUNTIME_AI_RECEIPT_UNCONFIRMED':ok?'RUNTIME_AI_CONTROL_PASSED':
          outcome==='cancelled'&&cancellationSignal.aborted?'RUNTIME_AI_CANCELLED':
          receipt?.outcome==='operational_failure'?receipt.reasonCode:reason??'RUNTIME_AI_CONTROL_FAILED'});
    }});
  let written=Promise.resolve(),failure:unknown;
  function sample({label,timestampMs,elapsedMs,passed}:Timing){
    if(typeof label!=='string'||!/^[a-zA-Z]{1,32}$/.test(label)||!Number.isSafeInteger(timestampMs)||timestampMs<1||
      !Number.isFinite(elapsedMs)||elapsedMs<0||typeof passed!=='boolean')throw Error('Invalid browser timing');
    const data:SampleObservation={scenarioId:plan.scenarioId??scenario,scenarioRef:scenario,label:scenario,
      stepLabel:label,executor:assignment?'browser':driver,sampleKind:driver==='k6-browser'?'request':'step',timestampMs,elapsedMs,
      outcome:passed?'passed':'failed_error_code'};
    written=written.then(async()=>{await writer.add(data);}).catch(e=>{failure??=e;stop.abort();});
    options.sample?.(data);
  }
  let timer:ReturnType<typeof setTimeout>|undefined;
  const drain=()=>{timer=setTimeout(()=>drainStop.abort(),options.drainGraceMs??30000);};
  options.drainSignal?.addEventListener('abort',drain,{once:true});
  try{
    const release=assignment?.releasedAtUnixMs;
    if(release&&release>Date.now())await delay(release-Date.now(),undefined,{signal});
    let started=false;
    const runs=Array.from({length:users},async(_,index)=>{
      const user=1+shard.index+index*shard.count;
      for(let iteration=1;iteration<=iterations&&!options.drainSignal?.aborted;iteration++){
        started=true;
        try{
          host.beginBrowserIteration(user,iteration);
          if(!program.hostCapture){
            await launch(program,user,iteration,{...host.environment,...driverEnvironment},signal,sample,formSecrets);
            continue;
          }
          const observer=await startK6Evidence({origin,signal,secrets:formSecrets,browser,driver,seleniumNoSandbox:driverEnvironment.MINIPERF_SELENIUM_NO_SANDBOX==='1',
            executablePath:browser==='chrome'?process.env.MINIPERF_TEST_CHROME:undefined});
          const identity=user+':'+iteration;
          observers.set(identity,observer);
          try{
            await launch(program,user,iteration,{...host.environment,...driverEnvironment,...observer.environment},
              AbortSignal.any([signal,observer.denied]),sample,formSecrets);
          }finally{
            clearTimeout(deadlines.get(identity));
            deadlines.delete(identity);
            observers.delete(identity);
            await observer.close();
          }
        }catch(error){failure??=error;stop.abort();throw error;}
      }
    });
    await Promise.allSettled(runs);
    await written;
    if(failure)throw failure;
    signal.throwIfAborted();
    const drained=options.drainSignal?.aborted;
    const completed=started?host.completed(!!drained):0;
    return {users,completed,failed:0,directory:options.directory,...(drained&&{drained:true})};
  }finally{
    clearTimeout(timer);
    options.drainSignal?.removeEventListener('abort',drain);
    await host.close();
  }
};
