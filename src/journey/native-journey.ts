import {runBrokeredNativeApi,runLocalNativeJourney} from './api-native-run.js';
import type {NativeApiSample} from '../executors/load/api-host.js';
import type {ApiRuntimeProvider} from './api-runtime.js';
import type {Assignment} from './managed.js';
import type {Journey} from './project.js';
import {runtimeNode,type ReplayReceipt} from './runtime-step.js';
import type {SampleObservation} from '../results.js';
import type {LdjsonWriter} from '../ldjson.js';
import {decisionsPerRun,estimateBillable} from './decision-budget.js';
import {childSlots,controlNode,preparedControl,preparedHttpAssertion} from './control.js';
import type {Predicate} from './predicate.js';
import {bindNativePlan} from './api-native-plan.js';
import {compiledOperation} from './compile.js';
import {managedOperations} from './managed-operations.js';
import {controlEffects} from './owner-review.js';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export function nativeDemand(plan:Journey){
  const calls=plan.controls?.length?estimateBillable(plan).perIteration:plan.runtimeNodes?.size;
  const perUser=(calls??0)*(plan.pacing.iterations??0);
  if(!Number.isSafeInteger(perUser)||perUser<0||perUser*plan.concurrency>decisionsPerRun)
    throw Error('Native HTTP journey exceeds the '+decisionsPerRun+' decision budget');
  return perUser;
}

export async function executeNativeJourney(plan:Journey,yaml:string,assignment:Omit<Assignment,'manifestPath'>|undefined,
    options:{signal:AbortSignal;runId?:string;drainSignal?:AbortSignal;drainGraceMs:number;provider?:Partial<ApiRuntimeProvider>;directory:string;
      /** Set only for a trusted local run. */
      trustTools?:{root:string};tunnel?:Record<string,string>;
      sample?:(sample:SampleObservation)=>void;onRuntimeReceipt?:(receipt:ReplayReceipt)=>void},
    writer:LdjsonWriter,receipts:string[],verifiedFiles?:Readonly<Record<string,string>>){
  const driver=plan.driver;
  if(!driver||assignment&&assignment.nativeApiEngine!==driver)
    throw Error('Invalid native HTTP driver assignment');
  const partition=assignment?.partition;
  const users=partition?Math.ceil((plan.concurrency-partition.index)/partition.count):plan.concurrency;
  const maxCalls=users*nativeDemand(plan);
  const compiledPredicates=new Map<string,Predicate>();
  const assertions=new Map<string,Predicate>();
  const nodes=new Map(Array.from(plan.runtimeNodes?.values()??[],node=>[node.stepId,node]));
  const effectOwners=new WeakMap<object,Array<{path:string;index:number}>>();
  const observedEffects=new Map<string,number[]>();
  function collect(items:unknown[],base:string){
    items.forEach((value,i)=>{
      const row=value as Record<string,unknown>,path=base+'['+i+']';
      const control=controlNode(row,path),binding=preparedControl(row);
      if(assignment&&control){
        const slots=childSlots(row);
        for(const [index,effect] of controlEffects(row).entries()){
          const child=slots.find(slot=>slot.key===effect.slot)?.steps[effect.index];
          if(child&&typeof child==='object'){
            const owners=effectOwners.get(child)??[];
            owners.push({path,index});
            effectOwners.set(child,owners);
          }
        }
      }
      const assertion=preparedHttpAssertion(row);
      if(assertion){
        const node=runtimeNode(plan.name,path,'assert','http');
        if(assertion.path!==path||nodes.has(node.stepId))throw Error(path+': invalid native HTTP assertion identity');
        nodes.set(node.stepId,node);
        assertions.set(node.stepId,assertion.predicate);
      }
      if(control&&control.mode!==undefined&&control.mode!=='runtime'&&!binding)
        throw Error(path+': missing prepared native control binding');
      if(control&&binding?.mode==='compiled')compiledPredicates.set(path,binding.predicate);
      for(const slot of childSlots(row))collect(slot.steps,path+'.'+slot.key);
    });
  }
  collect(plan.steps,'steps');
  const labels=new Map<string,string>();
  const operations=assignment?managedOperations():undefined;
  const operationByLabel=new Map<string,NonNullable<ReturnType<typeof compiledOperation>>>();
  const effectsByLabel=new Map<string,Array<{path:string;index:number}>>();
  const nativePlan=bindNativePlan(yaml,assertions);
  for(const [id,grant] of nativePlan.requestGrants??[])
    nodes.set(id,runtimeNode(plan.name,grant.path,'request','http','request',grant.request));
  for(const [index,step] of nativePlan.steps.entries()){
    const path=step.path?.slice(3)??[index];
    let source:unknown=plan.steps;
    for(const key of path)source=source&&typeof source==='object'?(source as Record<string|number,unknown>)[key]:undefined;
    const operation=source&&typeof source==='object'?compiledOperation(source):undefined;
    if(operation)operationByLabel.set(step.id,operation);
    if(source&&typeof source==='object'){
      const effects=effectOwners.get(source);
      if(effects)effectsByLabel.set(step.id,effects);
    }
    const label=source&&typeof source==='object'?(source as Record<string,unknown>).label:undefined;
    if(typeof label==='string'&&label)labels.set(step.id,label);
  }
  // A native program cannot take a drain between iterations. It gets the drain grace to
  // finish, then its engine is stopped gracefully and what it measured is kept. With no
  // grace that is the requested stop. After a grace, requests in flight are uncertain, and like the
  // built-in engine the run reports them as one uncertain sample and a cancelled user count.
  const {signal,drainSignal,drainGraceMs}=options;
  const stop=new AbortController();
  let grace:ReturnType<typeof setTimeout>|undefined,expired=false;
  const drain=()=>{grace??=setTimeout(()=>{expired=drainGraceMs>0;stop.abort();},drainGraceMs);};
  drainSignal?.addEventListener('abort',drain,{once:true});
  // Write each request as it is measured. A second stays open for two more
  // seconds of event time, and a later straggler joins the first open one.
  let requests=0,latest=0,closed=0,written:Promise<unknown>=Promise.resolve(),failure:unknown;
  const track=(task:Promise<unknown>)=>{written=task.catch(error=>{failure??=error;});};
  const sample=(row:NativeApiSample)=>{
    requests++;
    const operation=operationByLabel.get(row.label);
    for(const effect of effectsByLabel.get(row.label)??[]){
      const indices=observedEffects.get(effect.path)??[];
      if(indices.length>=10000)throw Error('Too many control effects');
      indices.push(effect.index);
      observedEffects.set(effect.path,indices);
    }
    if(operation)operations?.observe(plan.name,operation,row.passed?'passed':'operational_failure');
    const timestampMs=row.timestampMs<closed?closed+row.timestampMs%1000:row.timestampMs;
    const observation:SampleObservation={
      scenarioId:plan.scenarioId??plan.name,scenarioRef:plan.name,label:plan.name,
      executor:assignment?'http':driver,sampleKind:'request',stepLabel:labels.get(row.label)??row.label,
      timestampMs,elapsedMs:row.elapsedMs,outcome:row.passed?'passed':'failed_error_code',
      ...(row.responseCode&&{responseCode:row.responseCode}),
      ...(!row.passed&&{error:{code:row.responseCode??'STEP_FAILED',message:'Native HTTP request failed'}})
    };
    track(writer.add(observation));
    options.sample?.(observation);
    latest=Math.max(latest,timestampMs);
    const before=Math.floor((latest-2000)/1000)*1000;
    if(before>closed)track(writer.flushBefore(closed=before));
  };
  const onReceipt=(row:ReplayReceipt)=>{
    receipts.push(JSON.stringify({...row,step:row.path}));
    options.onRuntimeReceipt?.(row);
  };
  const interrupted=()=>{
    const observation:SampleObservation={
      scenarioId:plan.scenarioId??plan.name,scenarioRef:plan.name,label:plan.name,
      executor:assignment?'http':driver,sampleKind:'request',stepLabel:plan.name,
      timestampMs:Math.max(Date.now(),closed),elapsedMs:0,outcome:'failed_error_code',
      error:{code:'UNCERTAIN',message:'Result unknown. Check for side effects before you run it again.'}
    };
    track(writer.add(observation));
    options.sample?.(observation);
    return {users,completed:0,failed:0,cancelled:users,directory:options.directory,drained:true as const};
  };
  try{
    const result=assignment?await runBrokeredNativeApi(yaml,driver,{
      signal,drainSignal:stop.signal,admissionSignal:drainSignal,runId:assignment.runId,runnerId:assignment.runnerId,broker:assignment.broker,
      reviewedControls:plan.controls,partition,releasedAtUnixMs:assignment.releasedAtUnixMs,maxCalls,sample,onReceipt
    },compiledPredicates,assertions):await runLocalNativeJourney(yaml,driver,{signal,runId:options.runId,drainSignal:stop.signal,admissionSignal:drainSignal,allowGenerated:true,sample,onControlReceipt:onReceipt,trustTools:options.trustTools,tunnel:options.tunnel,
      ...(maxCalls&&{runtime:{allowRuntime:true,maxCalls,timeoutMs:18000,provider:options.provider as ApiRuntimeProvider}}),
      onAssertionReceipt:({stepId,vu,iteration,observationId,scenario,...decision})=>{
          if(decision.outcome==='skipped')return;
          const node=nodes.get(stepId);
          if(!node)throw Error('Missing native assertion identity');
          onReceipt({...node,...decision,scenario,browser:'http',userId:vu,iteration:iteration+1,
            invocationId:observationId,actionMs:0,...(assertions.has(stepId)&&{chargeStatus:'unbilled'})});
        }
    },verifiedFiles,plan.nativeHookBundle,compiledPredicates,assertions);
    if(!result.ok)throw Error('Native HTTP journey failed. Check request results and AI receipts.');
    if(expired&&!signal.aborted)return interrupted();
    const {drained}=result;
    const completed=result.completedIterations??(drained?Math.floor(requests*users*result.summary.iterations/result.summary.requests):
      users*result.summary.iterations);
    return {users,completed,failed:0,directory:options.directory,...((drained||drainSignal?.aborted)&&{drained:true})};
  }catch(error){
    if(expired&&!signal.aborted)return interrupted();
    throw error;
  }finally{
    clearTimeout(grace);
    drainSignal?.removeEventListener('abort',drain);
    await written;
    if(assignment)await operations?.write(options.directory,assignment.runId+'-native');
    if(assignment&&observedEffects.size){
      if(!/^[a-zA-Z0-9_-]{1,121}$/.test(assignment.runId))throw Error('Invalid managed run ID');
      const content=[...observedEffects].map(([path,executedEffects])=>JSON.stringify({version:1,scenario:plan.name,path,event:'control-effects',executedEffects})+'\n').join('');
      if(Buffer.byteLength(content)>1024*1024)throw Error('Control effect report too large');
      await writeFile(join(options.directory,assignment.runId+'-native-control.operations.jsonl'),content,{mode:0o600,flag:'wx'});
    }
    if(failure)throw failure;
  }
}
