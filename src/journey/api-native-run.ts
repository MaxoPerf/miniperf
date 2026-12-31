import {prepareNativeRunIntents,type ApiIntentProvider,type IntentLock} from './api-intent.js';
import {nativeHookLifecycle} from './native-hooks.js';
import type {Journey} from './project.js';
import {apiNativeBounds,apiNativeControls} from './api-native-plan.js';
import type {Predicate} from './predicate.js';
import {startNativeControlBridge} from './api-native-control.js';
import {runtimeNode,type ReplayReceipt} from './runtime-step.js';
import {completeRequests,labelLimit} from '../executors/load/api-host.js';
import {admitFreeApiRuntime,type FreeRuntimeOptions} from './free-runtime.js';
import type {NativeApiExecutor} from '../portable-executors.js';
import {runtimeAiMessage} from './decision-budget.js';
import {requestEchoes} from './api-request-echoes.js';
import {spawn} from 'node:child_process';
import {stopChild} from '../stop-child.js';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {NativeResultsLost,type NativeApiHost} from '../executors/load/api-host.js';
import {k6ApiLaunch} from '../executors/load/k6-api-launch.js';
import {locustApiLaunch} from '../executors/load/locust-api-launch.js';
import {jmeterApiLaunch} from '../executors/load/jmeter-api-launch.js';
import {gatlingApiLaunch} from '../executors/load/gatling-api-launch.js';
import {setTimeout as delay} from 'node:timers/promises';
import {compileNativeShard,apiRequestIds} from './api-native-export.js';
import {gatlingApiVersion} from '../executors/load/gatling-api-pom.js';
import {requireDriverVersion} from './api-driver-pin.js';
import {createTools} from './tools.js';
import {runtimeTools} from './runtime-tools.js';
import {randomUUID} from 'node:crypto';
import {nativeControlScope,nativeBrokerScope,type NativeBrokerRun} from './api-native-broker.js';
import {startScopedApiRuntimeBridge,type ApiBridgeOptions} from './api-runtime-bridge.js';

const launch:Record<NativeApiExecutor,typeof k6ApiLaunch|typeof jmeterApiLaunch|typeof locustApiLaunch|typeof gatlingApiLaunch>={k6:k6ApiLaunch,jmeter:jmeterApiLaunch,locust:locustApiLaunch,gatling:gatlingApiLaunch};
export interface NativeApiRunOptions {
  runId?:string;
  compileProvider?:ApiIntentProvider;
  /** Reviewed requests from `compile --executor`. A matching entry needs no provider. */
  intentLock?:IntentLock;
  onAssertionReceipt?:ApiBridgeOptions['onReceipt'];
  onControlReceipt?:(receipt:ReplayReceipt)=>void;
  /** Local load warning, e.g. runtime AI steps for many users. */
  onWarning?:(message:string)=>void;
  signal:AbortSignal;
  /** A program not yet started when this aborts is never launched. */
  admissionSignal?:AbortSignal;
  sample?:NativeApiHost['sample'];
  allowGenerated:boolean;
  /** Ends the engine gracefully and reports what it measured. `signal` cancels. */
  drainSignal?:AbortSignal;
  /** Grants the project tools listed under ai.tools. Relative modules resolve from root. */
  trustTools?:{root:string};
  /** Ready tunnel origins by name, so a tunnel-backed project tool resolves as it does in the built-in runner. */
  tunnel?:Record<string,string>;
  /** Defaults to a deadline derived from the reviewed schedule. */
  timeoutMs?:number;
  freeRuntime?:FreeRuntimeOptions & {maxCalls:number};
  runtime?:{provider:Partial<ApiBridgeOptions['provider']>}&Pick<ApiBridgeOptions,'allowRuntime'|'maxCalls'|'onReceipt'|'secrets'|'timeoutMs'|'concurrency'|'queueLimit'|'sampleRate'|'dedupe'>;
}

// Only the generated scenario needs the ephemeral worker grant. Do not copy
// the parent environment (provider keys, proxies, debug flags or tool defaults).
function processRunner(cwd:string,signal:AbortSignal,stopping:AbortSignal,
    grant?:Record<string,string>,release?:()=>void):NativeApiHost['run'] {
  return (binary,args,options)=>new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    if(stopping.aborted)return resolve(-1);
    const env={PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd,JAVA_HOME:process.env.JAVA_HOME,
      ...options?.env,...(options?.grant?grant:undefined)};
    const tail=options?.tail;
    const child=spawn(binary,args,{cwd:options?.cwd??cwd,env,stdio:tail?['ignore','pipe','pipe']:'ignore',detached:true,shell:false});
    let output=Buffer.alloc(0);
    for(const stream of tail?[child.stdout!,child.stderr!]:[])
      stream.on('data',(chunk:Buffer)=>{output=Buffer.concat([output,chunk]).subarray(-16384);});
    const closed=new Promise<number|null>(done=>child.once('close',done));
    let draining:Promise<void>|undefined,lost=false;
    function kill(){
      if(!child.pid)return;
      try{process.kill(-child.pid,'SIGKILL');}
      catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')reject(Error('Native process cleanup failed'));}
    }
    // SIGTERM lets an engine flush its results. An engine that cannot gets its
    // own stop request instead. The group is killed after the grace.
    async function end(){
      let grace=10000;
      if(options?.stop){
        if(options.flushed&&options.grant)release?.();
        await options.stop();
        const waiting=new AbortController();
        const late=await Promise.race([closed.then(()=>false),
          delay(options.flushed?5000:grace,true,{signal:waiting.signal}).catch(()=>false)]);
        waiting.abort();
        if(!options.flushed){lost=late;grace=0;}
      }
      else if(release&&options?.grant){
        release();
        // Time to record those requests. An engine that then idles gets SIGTERM.
        const waiting=new AbortController();
        await Promise.race([closed,delay(2000,undefined,{signal:waiting.signal}).catch(()=>{})]);
        waiting.abort();
      }
      await stopChild(child,closed,grace);
    }
    function drain(){
      draining=end().catch(()=>reject(Error('Native process cleanup failed')));
    }
    signal.addEventListener('abort',kill,{once:true});
    stopping.addEventListener('abort',drain,{once:true});
    child.once('error',()=>reject(Error('Native program unavailable. Check your installation and executable path.')));
    // A launcher script can exit before the engine it started finishes draining.
    child.once('exit',()=>{if(!draining)kill();});
    void closed.then(async code=>{
      signal.removeEventListener('abort',kill);
      stopping.removeEventListener('abort',drain);
      await draining;
      tail?.(output.toString());
      if(signal.aborted||code===null&&!draining)reject(Error('Native program interrupted'));
      else if(lost)reject(new NativeResultsLost());
      else resolve(code??-1);
    });
  });
}

/** The longest any export waits for one request (k6's default). */
const requestMs=60000;

// Users run in parallel, so one user's ramp and iterations bound the schedule.
function runDeadline(plan:ReturnType<typeof compileNativeShard>['plan'],bridgeMs:number,requested?:number){
  const sum=(value:(step:typeof plan.steps[number])=>number)=>plan.steps.reduce((total,step)=>total+value(step),0);
  const authored=(plan.rampUpMs??0)+plan.iterations*sum(step=>step.thinkTimeMs??0);
  const timeout=requested??Math.min(2147483647,authored+600000+plan.iterations*
    sum(step=>requestMs*(1+step.assertions.filter(check=>check.allow).length)+bridgeMs*(step.assertions.length+Number(!!step.authorize))));
  if(!Number.isSafeInteger(timeout)||timeout<1||timeout>2147483647)throw Error('Invalid run deadline');
  if(authored>timeout)throw Error('Ramp-up and think time alone need '+Math.ceil(authored/1000)+
    ' s, more than the run deadline. No requests were sent.');
  return timeout;
}

export async function runNativeApi(yaml:string,executor:string,options:NativeApiRunOptions){
  options.signal.throwIfAborted();
  if(options.allowGenerated!==true)throw Error('Use --allow-generated after reviewing the native API plan');
  if(!Object.hasOwn(launch,executor))throw Error('Choose a supported native API executor');
  const prepared=await prepareNativeRunIntents(yaml,options.compileProvider,options.signal,executor,options.intentLock);
  return launchNativeApi(prepared,executor,options);
}

// Keep the verified export snapshot internal to the frozen journey path.
export async function runLocalNativeJourney(yaml:string,executor:string,options:NativeApiRunOptions,
  verifiedFiles?:Readonly<Record<string,string>>,hookBundle?:Journey['nativeHookBundle'],compiledPredicates?:ReadonlyMap<string,Predicate>,reviewedAssertions?:ReadonlyMap<string,Predicate>){
  return launchNativeApi(yaml,executor,options,undefined,verifiedFiles,hookBundle,compiledPredicates,reviewedAssertions);
}

// Internal worker entry. No CLI flags, local provider or unauthenticated
// runtime session can override a supervisor decision.
export async function runBrokeredNativeApi(yaml:string,executor:string,options:NativeBrokerRun,compiledPredicates?:ReadonlyMap<string,Predicate>,reviewedAssertions?:ReadonlyMap<string,Predicate>){
  const {signal,drainSignal,admissionSignal,timeoutMs,sample}=options;
  return launchNativeApi(yaml,executor,{allowGenerated:true,signal,drainSignal,admissionSignal,timeoutMs,sample},options,undefined,undefined,compiledPredicates,reviewedAssertions);
}

async function launchNativeApi(yaml:string,executor:string,options:NativeApiRunOptions,managed?:NativeBrokerRun,
  verifiedFiles?:Readonly<Record<string,string>>,hookBundle?:Journey['nativeHookBundle'],compiledPredicates?:ReadonlyMap<string,Predicate>,reviewedAssertions?:ReadonlyMap<string,Predicate>){
  if(options.allowGenerated!==true)throw Error('Use --allow-generated after reviewing the native API plan');
  if(process.platform==='win32')throw Error('Native API launch requires a POSIX host');
  const {signal,drainSignal}=options;
  signal.throwIfAborted();
  const {runtime,freeRuntime}=options;
  if(freeRuntime!==undefined){
    if(runtime!==undefined)throw Error('Choose either runtime or freeRuntime, not both');
    if(!freeRuntime||!Number.isSafeInteger(freeRuntime.maxCalls)||freeRuntime.maxCalls<1||freeRuntime.maxCalls>30)
      throw Error('Free API runtime requires --runtime-budget from 1 to 30');
    if(freeRuntime.onUsage!==undefined&&typeof freeRuntime.onUsage!=='function')
      throw Error('Invalid free runtime usage callback');
  }
  if(runtime?.timeoutMs!==undefined&&(!Number.isSafeInteger(runtime.timeoutMs)||runtime.timeoutMs<1||runtime.timeoutMs>20000))
    throw Error('Invalid runtime timeout');
  let bridgeTimeout=freeRuntime||managed?18000:runtime?.timeoutMs??5000;
  const release=managed?.releasedAtUnixMs;
  if((managed?.partition!==undefined&&(!managed.partition||release===undefined))||
      (release!==undefined&&(!Number.isSafeInteger(release)||release<=0||release>Date.now()+60000)))
    throw Error('Invalid managed native API partition');
  const {summary,files,steps,plan}=compileNativeShard(yaml,executor,Math.max(10000,bridgeTimeout+2000),managed?.partition,runtime?.timeoutMs===undefined?20000:undefined,reviewedAssertions);
  if(plan.requestGrants&&(freeRuntime||verifiedFiles))
    throw Error('Runtime requests require an explicitly authorized local runtime provider');
  const assertions=new Map(plan.steps.flatMap(step=>step.assertions.flatMap(check=>check.predicate?[[check.id,check.predicate] as const]:[])));
  const checkVisits=steps.length*summary.users*summary.iterations;
  const liveSteps=steps.filter(step=>!assertions.has(step.stepId));
  if(compiledPredicates?.size){
    const paths=new Set(Array.from(apiNativeControls(plan.control),node=>node.path));
    for(const path of compiledPredicates.keys())if(!paths.has(path))throw Error('Compiled predicate does not match native plan');
    summary.runtimeCalls=apiNativeBounds(plan,new Set(compiledPredicates.keys())).runtimeCalls*summary.users*summary.iterations;
  }
  const compiledPaths=new Set(compiledPredicates?.keys()??[]);
  const liveControls=Array.from(apiNativeControls(plan.control)).some(node=>!compiledPaths.has(node.path));
  if(plan.control){
    bridgeTimeout=runtime?.timeoutMs??18000;
    if(freeRuntime||managed&&summary.runtimeCalls!==managed.maxCalls)throw Error('Native AI controls require a negotiated decision grant');
    if(runtime?.dedupe||runtime?.sampleRate!==undefined&&runtime.sampleRate!==1)
      throw Error('Native AI controls cannot be sampled or deduplicated');
    if(liveControls&&!managed&&typeof runtime?.provider?.decideControl!=='function')throw Error('Native AI controls require decideControl');
  }
  const gatlingVersion=executor==='gatling'?await gatlingApiVersion(process.env.MINIPERF_GATLING_PROJECT,signal):undefined;
  if(plan.driverVersion)await requireDriverVersion(executor,plan.driverVersion,signal,gatlingVersion);
  if(!managed){const warning=runtimeAiMessage(summary.users,liveSteps.length);if(warning)options.onWarning?.(warning);}
  const timeout=runDeadline(plan,bridgeTimeout,options.timeoutMs);
  const openVisit=managed&&plan.control&&liveControls?nativeControlScope(plan,managed):undefined;
  if(managed&&(!managed.runId||!managed.runnerId||
      ((managed.broker||summary.runtimeCalls)&&
        (!managed.broker?.path||!(/^[a-f0-9]{64}$/.test(managed.broker.handshake))))||
      managed.maxCalls!==summary.runtimeCalls))throw Error('Invalid managed native API grant');
  const scope=managed&&liveSteps.length?nativeBrokerScope(plan,managed,compiledPaths):undefined;
  let provider=runtime?.provider;
  if(summary.runtimeCalls){
    if(freeRuntime){
      if(summary.runtimeCalls>freeRuntime.maxCalls)
        throw Error('Planned API runtime calls exceed the authorized free --runtime-budget');
    }else if(!scope&&!openVisit){
      if(runtime?.allowRuntime!==true||!Number.isSafeInteger(runtime.maxCalls)||summary.runtimeCalls>runtime.maxCalls)
        throw Error('Review the plan and authorize all runtime calls with --runtime-provider and --runtime-budget');
      if(plan.requestGrants&&typeof provider?.decideRequest!=='function')
        throw Error('Runtime requests require a provider with decideRequest');
      if(!plan.control&&liveSteps.some(step=>!plan.requestGrants?.has(step.stepId))&&typeof provider?.decideApi!=='function')
        throw Error('Invalid runtime provider');
    }
    if(summary.users>256)throw Error('Live API runs support at most 256 concurrent users per bridge');
  }else if((runtime||freeRuntime)&&!plan.control)throw Error('No API runtime assertions in this plan');
  const checksPlanned=plan.steps.flatMap(step=>step.assertions);
  if((freeRuntime||managed)&&checksPlanned.some(check=>check.action||check.tools))
    throw Error('Managed and free HTTP runtime AI support only assertions without tools');
  const trust=options.trustTools;
  if(plan.hooks&&(managed||freeRuntime||!hookBundle||!trust))throw Error('Native hooks require a frozen local journey and --trust-tools');
  if(plan.toolConfig&&!trust)throw Error('Runtime AI tools require --trust-tools');
  // One registry per virtual user, as in the built-in runner.
  const registries=new Map<number,ReturnType<typeof createTools>>();
  const run={id:managed?.runId??options.runId??randomUUID()};
  function toolAccess({vu}:{vu:number},names:string[],sensitive:string[]){
    let tools=registries.get(vu);
    if(!tools)registries.set(vu,tools=createTools(plan.toolConfig!,trust!.root,signal,options.tunnel));
    return tools.aiAccess(names,{phase:'runtime',user:{id:vu},run},sensitive);
  }
  // Runtime evidence accepts 128 secrets, including the bridge grant and attempt ID.
  // A type input is not sent yet. The bridge masks it per user from its step on.
  const secrets=(summary.runtimeCalls||assertions.size)?[...requestEchoes(
    [...plan.steps,...Array.from(apiNativeControls(plan.control),node=>node.refresh??{}),...checksPlanned.filter(check=>check.action!=='type')],126,runtime?.secrets)]:[];
  const scratch=await mkdtemp(join(tmpdir(),'miniperf-api-'));
  const cwd=plan.hooks?join(scratch,'engine'):scratch;
  let hooks:ReturnType<typeof nativeHookLifecycle>|undefined;
  let controls:Awaited<ReturnType<typeof startNativeControlBridge>>|undefined;
  let bridge:Awaited<ReturnType<typeof startScopedApiRuntimeBridge>>|typeof controls|undefined;
  let revoke:(()=>Promise<void>)|undefined;
  let passed=0,failed=0,errors=0,skipped=0;
  const deterministic={passed:0,failed:0,errors:0};
  const assertionPaths=new Map(checksPlanned.map(check=>[check.id,check.predicatePath]));
  function assertionReceipt(receipt:Parameters<NonNullable<ApiBridgeOptions['onReceipt']>>[0]){
    options.onAssertionReceipt?.(receipt);
    const path=assertionPaths.get(receipt.stepId);
    if(path&&receipt.outcome!=='skipped'){
      deterministic[receipt.outcome==='passed'?'passed':receipt.outcome==='assertion_failed'?'failed':'errors']++;
    }
    if(managed&&path&&receipt.outcome!=='skipped'){
      const {vu,iteration,...row}=receipt;
      const {index,count}=managed.partition??{index:0,count:1};
      managed.onReceipt?.({...row,...runtimeNode(plan.scenario,path,'assert','http'),browser:'http',
        userId:1+index+(vu-1)*count,iteration:iteration+1,invocationId:receipt.observationId,actionMs:0,chargeStatus:'unbilled'});
    }
  }
  const checks=new Map<string,{passed:number;failed:number}>();
  function runtimeThreshold(){
    if(!failed||errors)return;
    // Every failed k6 check ends just that VU's current iteration. Reconcile
    // the remaining attempts in plan order, including multiple checks per request.
    let remaining=summary.users*summary.iterations,requests=0;
    for(const step of plan.steps){
      requests+=remaining;
      for(const {id,allow} of step.assertions){
        const check=checks.get(id);
        if((check?check.passed+check.failed:0)!==remaining)return;
        remaining-=check?.failed??0;
        if(allow)requests+=remaining;
      }
    }
    return {requests,checks:structuredClone(checks)};
  }
  try{
    if(plan.hooks){
      await mkdir(cwd,{mode:0o700});
      const root=join(scratch,'reviewed-tools');
      await hookBundle!.restore(root);
      hooks=nativeHookLifecycle(plan.hooks,plan.toolConfig!,root,run,signal);
    }
    // Refuse an unknown or unlisted tool before any traffic.
    for(const check of checksPlanned)
      if(check.tools)toolAccess({vu:1},runtimeTools(check.tools).names,[]);
    for(const [name,generated] of Object.entries(files)){
      const text=verifiedFiles?verifiedFiles[name]:generated;
      if(text!==generated)throw Error('Native HTTP script differs from the frozen journey');
      await writeFile(join(cwd,name),text,{mode:0o600,flag:'wx',signal});
    }
    const deadline=AbortSignal.timeout(timeout);
    const stopping=drainSignal?AbortSignal.any([drainSignal,deadline]):deadline;
    if(freeRuntime){
      signal.throwIfAborted();
      const session=await admitFreeApiRuntime(liveSteps,summary.runtimeCalls,freeRuntime,signal);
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
    if(summary.runtimeCalls&&!provider&&!scope&&!openVisit)throw Error('Missing API runtime provider');
    if(plan.control){
      controls=await startNativeControlBridge({control:plan.control,users:summary.users,iterations:summary.iterations,
        compiledPredicates,openHook:hooks?.open,handshakeScope:executor==='jmeter'?'setup':executor==='gatling'?'user':undefined,
        concurrency:runtime?.concurrency,queueLimit:runtime?.queueLimit,openVisit,scope,shard:plan.shard,signal,scenario:plan.scenario,steps:plan.steps,requestGrants:plan.requestGrants,
        onAssertion:r=>{
          if(!plan.requestGrants?.has(r.stepId)||!managed)assertionReceipt(r);
          if(r.outcome==='passed')passed++;
          else if(r.outcome==='assertion_failed')failed++;
          else errors++;
          runtime?.onReceipt?.(r);
        },maxCalls:summary.runtimeCalls,provider:provider??{},secrets,allowRuntime:true,timeoutMs:bridgeTimeout,
        onTerminal({user,iteration,path,visitId,loop,bodyCount,skippedSlots,outcome},attempt,receipt,unconfirmed,reason){
          const passed=outcome==='passed';
          (managed?.onReceipt??options.onControlReceipt)?.({
            ...runtimeNode(plan.scenario,path,'decide','http'),scenario:plan.scenario,browser:'http',userId:user,iteration,
            invocationId:visitId,visitId,runId:run.id,loop,bodyCount,skippedSlots,attempt,event:'terminal',
            outcome:passed?'passed':'operational_failure',chargeStatus:compiledPredicates?.has(path)?'unbilled':attempt?'unknown':'unbilled',
            reasonCode:unconfirmed?'RUNTIME_AI_RECEIPT_UNCONFIRMED':passed?'RUNTIME_AI_CONTROL_PASSED':
              outcome==='cancelled'?'RUNTIME_AI_CANCELLED':
              receipt?.outcome==='operational_failure'?receipt.reasonCode:reason??'RUNTIME_AI_CONTROL_FAILED',
            aiMs:0,actionMs:0,decisions:0,...(receipt&&{observationId:receipt.observationId})
          });
        },
        onReceipt(start,attempt,receipt){
          if(receipt.outcome==='passed')passed++;else errors++;
          const {user,iteration,path,visitId,loop}=start;
          const row={...runtimeNode(plan.scenario,path,'decide','http'),...receipt,scenario:plan.scenario,browser:'http',
            userId:user,iteration,invocationId:receipt.observationId,actionMs:0,attempt,visitId,loop,event:'decision' as const,runId:run.id,chargeStatus:compiledPredicates?.has(path)?'unbilled' as const:'unknown' as const};
          (managed?.onReceipt??options.onControlReceipt)?.(row);
        }});
      bridge=controls;
    }else if(provider||scope||assertions.size)bridge=await startScopedApiRuntimeBridge({
      protocol:2,schedule:{users:summary.users,iterations:summary.iterations},
      provider,allowRuntime:!!scope||!!freeRuntime||runtime?.allowRuntime===true,secrets,steps,signal,timeoutMs:bridgeTimeout,...(plan.toolConfig&&{toolAccess}),
      maxCalls:summary.runtimeCalls,maxCallsPerUser:summary.runtimeCalls/summary.users,parallelism:summary.users,
      concurrency:runtime?.concurrency===undefined?undefined:Math.min(runtime.concurrency,summary.users),
      queueLimit:runtime?.queueLimit,sampleRate:runtime?.sampleRate,dedupe:runtime?.dedupe,
      onReceipt:r=>{
        if(!plan.requestGrants?.has(r.stepId)||!managed)assertionReceipt(r);
        if(r.outcome==='skipped'){skipped++;runtime?.onReceipt?.(r);return;}
        if(r.outcome==='passed')passed++;
        else if(r.outcome==='assertion_failed')failed++;
        // A stopped engine drops the decisions it was waiting for.
        else if(!(stopping.aborted&&r.reasonCode==='RUNTIME_AI_CANCELLED'))errors++;
        if(executor==='k6'&&r.outcome!=='operational_failure'){
          const check=checks.get(r.stepId)??{passed:0,failed:0};
          check[r.outcome==='passed'?'passed':'failed']++;
          checks.set(r.stepId,check);
        }
        runtime?.onReceipt?.(r);
      }
    },scope,assertions,plan.requestGrants);
    const requestIds=apiRequestIds(plan);
    const perStep=summary.users*summary.iterations;
    let variable:NativeApiHost['variable'];
    if(plan.control){
      const attempts=new Map(requestIds.map(id=>[id,summary.requests/perStep]));
      variable={attempts,min:0,max:summary.requests};
    }else if(plan.steps.some(step=>step.when||step.retry)){
      const attempts=new Map(plan.steps.map(step=>[step.id,step.retry?.attempts??1]));
      // A conditional step may be skipped. Every other label is sent at least once per user iteration.
      const skippable=plan.steps.filter(step=>step.when).length;
      variable={attempts,min:summary.requests-skippable*perStep,
        max:summary.requests+plan.steps.reduce((n,step)=>n+((step.retry?.attempts??1)-1)*perStep,0)};
    }
    const bounds={summary,variable};
    const remaining=new Map(requestIds.map(id=>[id,labelLimit(bounds,id)]));
    let observed=0,failedSamples=0;
    const sink=options.sample;
    const sample:NativeApiHost['sample']=sink||controls?row=>{
      const left=remaining.get(row.label);
      if(!left||!Number.isFinite(row.timestampMs)||row.timestampMs<=0||
         !Number.isFinite(row.elapsedMs)||row.elapsedMs<0||typeof row.passed!=='boolean'||
         (row.responseCode!==undefined&&!/^(?:0|[1-5]\d{2})$/.test(row.responseCode)))
        throw Error('Invalid native request measurement');
      remaining.set(row.label,left-1);
      observed++;
      if(!row.passed)failedSamples++;
      sink?.({label:row.label,elapsedMs:row.elapsedMs,timestampMs:row.timestampMs,passed:row.passed,
        ...(row.responseCode!==undefined?{responseCode:row.responseCode}:{})});
    }:undefined;
    const {admissionSignal}=options;
    const closed=admissionSignal?AbortSignal.any([stopping,admissionSignal]):stopping;
    const waiting=AbortSignal.any([signal,closed]);
    while(release!==undefined&&release>Date.now()&&!closed.aborted)
      await delay(Math.max(1,release-Date.now()),undefined,{signal:waiting}).catch(()=>signal.throwIfAborted());
    signal.throwIfAborted();
    const unstarted=closed.aborted;
    const execute=async()=>{
      const counts=unstarted?{requests:0,failed:0}:await launch[executor as keyof typeof launch]({
        cwd,summary,variable,signal,stopping,runtimeThreshold,controlBridge:!!plan.control||assertions.size>0,...(gatlingVersion?{gatlingVersion}:{}),...(sample?{requestIds,sample}:{}),
        // k6 and Gatling record a request before they ask for its decision.
        run:processRunner(cwd,signal,stopping,bridge?.environment,
          executor==='jmeter'||executor==='locust'?bridge?.release:undefined)
      });
      signal.throwIfAborted();
      if(sample&&(observed!==counts.requests||failedSamples!==counts.failed))
        throw Error('Incomplete native request measurements');
      // Measured samples are already published. A deadline is still a failed run.
      if(deadline.aborted&&!drainSignal?.aborted)
        throw Error('Native program interrupted at the run deadline. Measured requests were kept.');
      // A drained run is judged on what it did.
      const drained=!!drainSignal?.aborted||unstarted;
      let completedIterations=controls&&unstarted?0:undefined;
      if(controls&&!unstarted){
        completedIterations=controls.completed(drained);
        const expected=controls.requests();
        for(const [id,left] of remaining){
          if(labelLimit(bounds,id)-left!==(expected.get(id)??0))throw Error('Native samples disagree with control receipts');
          expected.delete(id);
        }
        if(expected.size)throw Error('Missing native application samples');
      }
      const ok=counts.failed===0&&failed===0&&errors===0&&
        (drained||completeRequests(bounds,counts.requests)&&(!!controls||passed+skipped===checkVisits));
      return {...(completedIterations!==undefined&&{completedIterations}),summary,observed:counts,runtime:{passed:passed-deterministic.passed,failed:failed-deterministic.failed,errors:errors-deterministic.errors,...(skipped&&{skipped})},ok,...(drained&&{drained})};
    };
    if(!hooks)return await execute();
    return await hooks.run(async()=>{
      try{
        const result=await execute();
        if(!result.ok)throw Error('Native HTTP journey failed');
        return result;
      }finally{await controls?.close();}
    });
  }finally{
    try{
      try{await bridge?.close();}finally{await hooks?.close();}
      await Promise.all([...registries.values()].map(tools=>tools.close()));
    }finally{
      try{
        if(revoke){
          signal.removeEventListener('abort',revoke);
          await revoke();
        }
      }finally{await rm(scratch,{recursive:true,force:true});}
    }
  }
}
