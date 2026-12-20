import {isDeepStrictEqual} from 'node:util';
import {brokerControlNode,type PlannedControl} from './control.js';
import type {NativeApiHost} from '../executors/load/api-host.js';
import {openControlVisit,brokerApiStep,brokerRequestStep,type Broker} from './broker.js';
import {runtimeNode,type ReplayReceipt} from './runtime-step.js';
import {apiNativeBounds,type ApiNativePlan} from './api-native-plan.js';
import type {ApiRuntimeReceipt} from './api-runtime.js';
import type {startScopedApiRuntimeBridge} from './api-runtime-bridge.js';

export interface NativeBrokerRun {
  signal:AbortSignal;
  drainSignal?:AbortSignal;
  admissionSignal?:AbortSignal;
  sample?:NativeApiHost['sample'];
  runId:string;
  runnerId:string;
  broker?:Broker;
  reviewedControls?:readonly PlannedControl[];
  maxCalls:number;
  partition?:{index:number;count:number};
  releasedAtUnixMs?:number;
  timeoutMs?:number;
  onReceipt?:(receipt:ReplayReceipt)=>void;
}

// Only the worker sees the broker socket. Derive the grant and origin from
// the approved, expanded plan. Neither field is accepted from a plugin.
export function nativeBrokerScope(plan:ApiNativePlan,options:NativeBrokerRun,compiledPaths:ReadonlySet<string>=new Set()):
    NonNullable<Parameters<typeof startScopedApiRuntimeBridge>[1]> {
  const {runId,runnerId,onReceipt}=options;
  if(!options.broker)throw Error('Missing native API broker');
  const broker={...options.broker};
  const {index,count}=options.partition??{index:0,count:1};
  const {scenario}=plan;
  const grants=new Map<string,{node:ReturnType<typeof runtimeNode>;origin:string}>();
  let position=0;
  for(const request of plan.steps){
    // Control plans use a request table. Each assertion immediately follows
    // its request in the same expanded list, including nested switch cases.
    let base='steps';
    if(plan.control){
      const path=request.path;
      const offset=path?.at(-1);
      if(!path||path[0]!=='scenarios'||path[1]!==scenario||path[2]!=='steps'||typeof offset!=='number')
        throw Error('Invalid managed native API path');
      base+=path.slice(3,-1).map(key=>typeof key==='number'?'['+key+']':'.'+key).join('');
      position=offset;
    }
    position++;
    const origin=new URL(request.url).origin;
    for(const assertion of request.assertions){
      if(assertion.action||assertion.tools)throw Error('Managed HTTP runtime AI supports only assertions without tools');
      const node=runtimeNode(scenario,base+'['+position+']','assert','http');
      position++;
      if(!assertion.predicate)grants.set(assertion.id,{node,origin});
    }
  }
  const requests=new Map(Array.from(plan.requestGrants??[],([id,grant])=>
    [id,{grant,node:runtimeNode(scenario,grant.path,'request','http','request',grant.request)}] as const));
  for(const id of requests.keys())if(grants.has(id))throw Error('Conflicting native API grant');
  const calls=apiNativeBounds(plan,compiledPaths).runtimeCalls;
  if(!(grants.size||requests.size)||calls*plan.users*plan.iterations!==options.maxCalls||
     !runId||!runnerId||!broker.path||!(/^[a-f0-9]{64}$/.test(broker.handshake)))
    throw Error('Invalid managed native API grant');
  const scope:NonNullable<Parameters<typeof startScopedApiRuntimeBridge>[1]>=async(identity,signal,execute)=>{
    const request=requests.get(identity.stepId);
    if(request){
      if(identity.scenario!==scenario)throw Error('Missing native API grant');
      const user=index+1+(identity.vu-1)*count,iteration=identity.iteration+1;
      return brokerRequestStep(broker,runId,runnerId,request.node,request.grant,{scenario,user,iteration},signal,
        receipt=>onReceipt?.({...request.node,scenario,userId:user,iteration,browser:'http',...receipt}),execute);
    }
    const grant=grants.get(identity.stepId);
    if(!grant||identity.scenario!==scenario)throw Error('Missing native API grant');
    const {node,origin}=grant;
    let verdict:ApiRuntimeReceipt|undefined;
    let confirmed=false;
    try{
      await brokerApiStep(broker,runId,runnerId,node,origin,signal,receipt=>{
        onReceipt?.({...node,scenario,userId:index+1+(identity.vu-1)*count,iteration:identity.iteration+1,browser:'http',...receipt});
        confirmed=receipt.outcome==='assertion_failed';
      },async provider=>verdict=await execute(provider));
    }catch(error){
      // brokerApiStep throws after the supervisor acknowledges a negative
      // assertion. Only that specific case is a valid negative plugin reply.
      if(!confirmed||verdict?.outcome!=='assertion_failed'||!(error instanceof Error)||
         error.name!=='AssertionError'||error.message!=='RUNTIME_AI_ASSERTION_FALSE')throw error;
    }
    if(!verdict)throw Error('Missing native API verdict');
    return verdict;
  };
  return requests.size?Object.assign(scope,{httpRequestV1:true as const}):scope;
}


// Only the adapter uses projected variable names. Bind its paths to the
// original reviewed controls before starting the process.
export function nativeControlScope(plan:ApiNativePlan,options:NativeBrokerRun){
  const {broker,runId,runnerId}=options;
  if(!broker)throw Error('Missing native control broker');
  const {revision}=broker;
  if(!revision||!/^[a-f0-9]{64}$/.test(revision)||!plan.control?.length||!runId||!runnerId||!broker.path||!/^[a-f0-9]{64}$/.test(broker.handshake))
    throw Error('Invalid managed native decision grant');
  const origins=new Map(plan.steps.map(step=>[step.id,new URL(step.url).origin]));
  const grants=new Map(options.reviewedControls?.map(node=>[node.path,node]));
  const reviewed=new Map<string,{origin:string;node:PlannedControl}>();
  function visit(items:NonNullable<ApiNativePlan['control']>){
    let origin:string|undefined;
    for(const node of items){
      if(node.kind==='request'){origin=origins.get(node.stepId);continue;}
      if(node.kind!=='ifValue'){
        const source=node.refresh?new URL(node.refresh.url).origin:origin;
        if(!source)throw Error('Missing native decision evidence origin');
        const grant=grants.get(node.path);
        const {children,refresh,...fields}=node;
        const expected={...fields,controlVersion:1 as const,evidence:'http' as const,children:Object.keys(children),
          ...(refresh&&{refresh:{url:refresh.url,method:refresh.method}}),
          ...(node.destination!==undefined&&{destination:grant?.destination})};
        if(!grant||!isDeepStrictEqual(brokerControlNode(expected),brokerControlNode(grant)))throw Error('Invalid reviewed native decision grant');
        reviewed.set(node.path,{origin:source,node:structuredClone(grant)});
      }
      for(const child of Object.values(node.children))visit(child);
      if(node.kind!=='decide')origin=undefined;
    }
  }
  visit(plan.control);
  if(!reviewed.size)throw Error('Missing native decision evidence origin');
  const scope:NonNullable<Parameters<typeof import('./api-native-control.js').startNativeControlBridge>[0]['openVisit']>=
    (start,node,signal)=>{
      const grant=reviewed.get(node.path);
      if(!grant)throw Error('Missing native decision grant');
      return openControlVisit(broker,runId,runnerId,revision,grant.node,
        {nodeId:start.nodeId,path:start.path,user:start.user,iteration:start.iteration,loop:start.loop,attempt:1},
        grant.origin,signal,plan.scenario);
    };
  return scope;
}
