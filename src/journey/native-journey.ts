import {runBrokeredNativeApi,runNativeApi} from './api-native-run.js';
import type {NativeApiSample} from '../executors/load/api-host.js';
import type {ApiRuntimeProvider} from './api-runtime.js';
import type {Assignment} from './managed.js';
import type {Journey} from './project.js';
import type {ReplayReceipt} from './runtime-step.js';
import type {SampleObservation} from '../results.js';
import type {LdjsonWriter} from '../ldjson.js';
import {decisionsPerRun} from './decision-budget.js';

export function nativeDemand(plan:Journey){
  const perUser=(plan.runtimeNodes?.size??0)*(plan.pacing.iterations??0);
  if(!Number.isSafeInteger(perUser)||!perUser||perUser*plan.concurrency>decisionsPerRun)
    throw Error('Native HTTP journey exceeds the '+decisionsPerRun+' decision budget');
  return perUser;
}

export async function executeNativeJourney(plan:Journey,yaml:string,assignment:Omit<Assignment,'manifestPath'>|undefined,
    options:{signal:AbortSignal;drainSignal?:AbortSignal;provider?:Partial<ApiRuntimeProvider>;directory:string;
      sample?:(sample:SampleObservation)=>void;onRuntimeReceipt?:(receipt:ReplayReceipt)=>void},
    writer:LdjsonWriter,receipts:string[]){
  const driver=plan.driver;
  if(!driver||assignment&&(!assignment.broker||assignment.nativeApiEngine!==driver))
    throw Error('Invalid native HTTP driver assignment');
  const partition=assignment?.partition;
  const users=partition?Math.ceil((plan.concurrency-partition.index)/partition.count):plan.concurrency;
  const maxCalls=users*nativeDemand(plan);
  const nodes=new Map(Array.from(plan.runtimeNodes!.values(),node=>[node.stepId,node]));
  const signal=options.drainSignal?AbortSignal.any([options.signal,options.drainSignal]):options.signal;
  const measured:NativeApiSample[]=[];
  const sample=(row:NativeApiSample)=>{measured.push(row)};
  const onReceipt=(row:ReplayReceipt)=>{
    receipts.push(JSON.stringify({...row,step:row.path}));
    options.onRuntimeReceipt?.(row);
  };
  try{
    const result=assignment?await runBrokeredNativeApi(yaml,driver,{
      signal,runId:assignment.runId,runnerId:assignment.runnerId,broker:assignment.broker!,
      partition,releasedAtUnixMs:assignment.releasedAtUnixMs,maxCalls,sample,onReceipt
    }):await runNativeApi(yaml,driver,{signal,allowGenerated:true,sample,
      runtime:{allowRuntime:true,maxCalls,timeoutMs:18000,provider:options.provider as ApiRuntimeProvider,
        onReceipt:({stepId,vu,iteration,observationId,scenario,...decision})=>{
          const node=nodes.get(stepId);
          if(!node)throw Error('Missing native assertion identity');
          onReceipt({...node,...decision,scenario,browser:'http',userId:vu,iteration:iteration+1,
            invocationId:observationId,actionMs:0});
        }}
    });
    if(!result.ok)throw Error('Native HTTP journey failed. Check request results and AI receipts.');
    return {users,completed:users*result.summary.iterations,failed:0,directory:options.directory};
  }finally{
    // Native collectors finish after the last iteration. Flush by measured
    // request time, even when a failed assertion terminated the process.
    measured.sort((a,b)=>a.timestampMs-b.timestampMs);
    let second=-1;
    for(const row of measured){
      const bucket=Math.floor(row.timestampMs/1000);
      if(second!==-1&&bucket!==second)await writer.flushBefore(bucket*1000);
      second=bucket;
      const observation:SampleObservation={
        scenarioId:plan.scenarioId??plan.name,scenarioRef:plan.name,label:plan.name,
        executor:assignment?'http':driver,sampleKind:'request',stepLabel:row.label,
        timestampMs:row.timestampMs,elapsedMs:row.elapsedMs,outcome:row.passed?'passed':'failed_error_code',
        ...(row.responseCode&&{responseCode:row.responseCode}),
        ...(!row.passed&&{error:{code:row.responseCode??'STEP_FAILED',message:'Native HTTP request failed'}})
      };
      await writer.add(observation);
      options.sample?.(observation);
    }
  }
}
