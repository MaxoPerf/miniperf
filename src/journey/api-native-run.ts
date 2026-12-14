import {admitFreeApiRuntime,type FreeRuntimeOptions} from './free-runtime.js';
import {requestEchoes} from './api-request-echoes.js';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {NativeApiHost} from '../executors/load/api-host.js';
import {k6ApiLaunch} from '../executors/load/k6-api-launch.js';
import {locustApiLaunch} from '../executors/load/locust-api-launch.js';
import {jmeterApiLaunch} from '../executors/load/jmeter-api-launch.js';
import {gatlingApiLaunch} from '../executors/load/gatling-api-launch.js';
import {compileNativeApi} from './api-native-export.js';
import {startApiRuntimeBridge,type ApiBridgeOptions} from './api-runtime-bridge.js';

const launch={k6:k6ApiLaunch,jmeter:jmeterApiLaunch,locust:locustApiLaunch,gatling:gatlingApiLaunch};
export interface NativeApiRunOptions {
  signal:AbortSignal;
  allowGenerated:boolean;
  timeoutMs?:number;
  freeRuntime?:FreeRuntimeOptions & {maxCalls:number};
  runtime?:Pick<ApiBridgeOptions,'provider'|'allowRuntime'|'maxCalls'|'onReceipt'|'secrets'|'timeoutMs'>;
}

// Only the generated scenario needs the ephemeral worker grant. Do not copy
// the parent environment (provider keys, proxies, debug flags or tool defaults).
function processRunner(cwd:string,signal:AbortSignal,grant?:Record<string,string>):NativeApiHost['run'] {
  return (binary,args,options)=>new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const env={PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd,JAVA_HOME:process.env.JAVA_HOME,
      ...options?.env,...(options?.grant?grant:undefined)};
    const child=spawn(binary,args,{cwd:options?.cwd??cwd,env,stdio:'ignore',detached:true,shell:false});
    function stop(){
      if(!child.pid)return;
      try{process.kill(-child.pid,'SIGKILL');}
      catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')reject(Error('Native process cleanup failed'));}
    }
    signal.addEventListener('abort',stop,{once:true});
    child.once('error',()=>reject(Error('Native program unavailable. Check your installation and executable path.')));
    child.once('exit',stop);
    child.once('close',code=>{
      signal.removeEventListener('abort',stop);
      if(signal.aborted||code===null)reject(Error('Native program interrupted'));
      else resolve(code);
    });
  });
}

export async function runNativeApi(yaml:string,executor:string,options:NativeApiRunOptions){
  if(options.allowGenerated!==true)throw Error('Use --allow-generated after reviewing the native API plan');
  if(process.platform==='win32')throw Error('Native API launch requires a POSIX host');
  const timeout=options.timeoutMs??600000;
  if(!Number.isSafeInteger(timeout)||timeout<1||timeout>2147483647)throw Error('Invalid run deadline');
  const signal=AbortSignal.any([options.signal,AbortSignal.timeout(timeout)]);
  signal.throwIfAborted();
  const {runtime,freeRuntime}=options;
  if(freeRuntime!==undefined){
    if(runtime!==undefined)throw Error('Choose either runtime or freeRuntime, not both');
    if(!freeRuntime||!Number.isSafeInteger(freeRuntime.maxCalls)||freeRuntime.maxCalls<1||freeRuntime.maxCalls>30)
      throw Error('Free API runtime requires --runtime-budget from 1 to 30');
    if(freeRuntime.onUsage!==undefined&&typeof freeRuntime.onUsage!=='function')
      throw Error('Invalid free runtime usage callback');
  }
  const bridgeTimeout=freeRuntime?18000:runtime?.timeoutMs??5000;
  const {summary,files,steps,plan}=compileNativeApi(yaml,executor,Math.max(10000,bridgeTimeout+2000));
  let provider=runtime?.provider;
  if(summary.runtimeCalls){
    if(freeRuntime){
      if(summary.runtimeCalls>freeRuntime.maxCalls)
        throw Error('Planned API runtime calls exceed the authorized free --runtime-budget');
    }else{
      if(runtime?.allowRuntime!==true||!Number.isSafeInteger(runtime.maxCalls)||summary.runtimeCalls>runtime.maxCalls)
        throw Error('Review the plan and authorize all runtime calls with --runtime-provider and --runtime-budget');
      if(typeof provider?.decideApi!=='function')throw Error('Invalid runtime provider');
    }
    if(summary.users>256)throw Error('Live API runs support at most 256 concurrent users per bridge');
  }else if(runtime||freeRuntime)throw Error('No API runtime assertions in this plan');
  // Runtime evidence accepts 128 secrets, including the bridge grant and attempt ID.
  const secrets=summary.runtimeCalls?[...requestEchoes(plan.steps,126,runtime?.secrets)]:[];
  const cwd=await mkdtemp(join(tmpdir(),'miniperf-api-'));
  let bridge:Awaited<ReturnType<typeof startApiRuntimeBridge>>|undefined;
  let revoke:(()=>Promise<void>)|undefined;
  let passed=0,failed=0,errors=0;
  const checks=new Map<string,{passed:number;failed:number}>();
  function runtimeThreshold(){
    if(!failed||errors)return;
    // Every failed k6 check ends just that VU's current iteration. Reconcile
    // the remaining attempts in plan order, including multiple checks per request.
    let remaining=summary.users*summary.iterations,requests=0;
    for(const step of plan.steps){
      requests+=remaining;
      for(const {id} of step.assertions){
        const check=checks.get(id);
        if((check?check.passed+check.failed:0)!==remaining)return;
        remaining-=check?.failed??0;
      }
    }
    return {requests,checks:structuredClone(checks)};
  }
  try{
    for(const [name,text] of Object.entries(files))
      await writeFile(join(cwd,name),text,{mode:0o600,flag:'wx',signal});
    if(freeRuntime){
      signal.throwIfAborted();
      const session=await admitFreeApiRuntime(steps,summary.runtimeCalls,freeRuntime,signal);
      // Start revocation immediately on abort, even if a native process is
      // still draining. The finally block awaits the same cancellation.
      let closing:Promise<void>|undefined;
      revoke=()=>closing??=session.close().catch(()=>{
        process.emitWarning('Free runtime session closure was not confirmed. It will expire automatically.');
      });
      signal.addEventListener('abort',revoke,{once:true});
      signal.throwIfAborted();
      provider=session.provider;
    }
    if(summary.runtimeCalls&&!provider)throw Error('Missing API runtime provider');
    if(provider)bridge=await startApiRuntimeBridge({
      protocol:2,
      provider,allowRuntime:true,secrets,steps,signal,timeoutMs:bridgeTimeout,
      maxCalls:summary.runtimeCalls,maxCallsPerUser:summary.runtimeCalls/summary.users,parallelism:summary.users,
      onReceipt:r=>{
        if(r.outcome==='passed')passed++;
        else if(r.outcome==='assertion_failed')failed++;
        else errors++;
        if(executor==='k6'&&r.outcome!=='operational_failure'){
          const check=checks.get(r.stepId)??{passed:0,failed:0};
          check[r.outcome==='passed'?'passed':'failed']++;
          checks.set(r.stepId,check);
        }
        runtime?.onReceipt?.(r);
      }
    });
    const counts=await launch[executor as keyof typeof launch]({
      cwd,summary,signal,runtimeThreshold,run:processRunner(cwd,signal,bridge?.environment)
    });
    signal.throwIfAborted();
    const ok=counts.requests===summary.requests&&counts.failed===0&&
      passed===summary.runtimeCalls&&failed===0&&errors===0;
    return {summary,observed:counts,runtime:{passed,failed,errors},ok};
  }finally{
    try{await bridge?.close();}
    finally{
      try{
        if(revoke){
          signal.removeEventListener('abort',revoke);
          await revoke();
        }
      }finally{await rm(cwd,{recursive:true,force:true});}
    }
  }
}
