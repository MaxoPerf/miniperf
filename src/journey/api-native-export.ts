import {canPackageApi,nativeApiExecutorList,type NativeApiExecutor} from '../portable-executors.js';
import {apiNativeBounds,apiNativeControls,apiNativePlan,bindNativePlan} from './api-native-plan.js';
import {k6ApiExport} from '../executors/load/k6-api-export.js';
import {jmeterApiExport} from '../executors/load/jmeter-api-export.js';
import {locustApiExport} from '../executors/load/locust-api-export.js';
import {gatlingApiExport} from '../executors/load/gatling-api-export.js';

const exporters:Record<NativeApiExecutor,(plan:ReturnType<typeof apiNativePlan>,timeoutMs:number)=>Record<string,string>>={k6:k6ApiExport,jmeter:jmeterApiExport,locust:locustApiExport,gatling:gatlingApiExport};
export {apiNativeLabels as apiRequestIds} from './api-native-plan.js';

/** Features a native emitter does not write yet. Reject them before any request, naming the step. */
export function requireEmitted(plan:ReturnType<typeof apiNativePlan>,executor:string,portable=false){
  if(portable&&plan.requestGrants)throw Error('Runtime requests require host authorization');
  if(portable&&plan.control)throw Error('Portable load projects cannot run live AI controls');
  const emitting:Record<string,string[]>={k6:['when','retry','cleanup','upload'],locust:['when','retry','cleanup','upload'],jmeter:['when','retry','cleanup','upload'],gatling:['when','retry','cleanup','upload']};
  const allowed=portable?[]:emitting[executor]??[];
  for(const [i,step] of plan.steps.entries()){
    if(executor!=='k6'&&!portable&&step.assertions.length&&plan.steps.some(s=>s.when||s.retry||s.cleanup||s.upload))
      throw Error('steps['+i+'] ('+step.id+'): runtime steps with when, retry, cleanup or upload are not emitted for '+executor+' yet. No request was sent.');
    // Only the k6 and Locust plugins read cookies, XML and HTML. Never let another engine misread them.
    if(!['k6','locust'].includes(executor))
      for(const [name,selector] of Object.entries(step.extract??{}))
        if(!Array.isArray(selector)&&('setCookie' in selector||'xml' in selector||'html' in selector))
          throw Error('steps['+i+'] ('+step.id+'): extract '+name+' uses a cookie, xml or html selector, which is not emitted for '+(portable?'portable ':'')+executor+' yet. No request was sent.');
    if(step.upload?.base64!==undefined&&!['k6','locust'].includes(executor))
      throw Error('steps['+i+'] ('+step.id+'): binary upload is not emitted for '+(portable?'portable ':'')+executor+' yet. No request was sent.');
    if(step.ttl&&!['k6','locust'].includes(executor))
      throw Error('steps['+i+'] ('+step.id+'): correlation ttl is not emitted for '+(portable?'portable ':'')+executor+' yet. No request was sent.');
    for(const feature of ['when','retry','cleanup','upload'] as const)
      if(step[feature]!==undefined&&!allowed.includes(feature))
        throw Error('steps['+i+'] ('+step.id+'): '+feature+' is not emitted for '+(portable?'portable ':'')+executor+' yet. No request was sent.');
  }
}

export function compileNativeApi(yaml:string,executor:string,timeoutMs=10000){
  const result=compileNativeShard(yaml,executor,timeoutMs);
  if(result.plan.requestGrants)throw Error('Runtime requests require a MiniPerf host. Use run --executor');
  if(result.plan.steps.some(step=>step.assertions.some(check=>check.predicate)))
    throw Error('Compiled assertions require the MiniPerf host to bind the reviewed predicate; use run --executor');
  return result;
}

export function controlLocation(scenario:string,{id,kind,path}:{id:string;kind:string;path:string}){
  const yaml=['scenarios',scenario,...path.split(/[.[\]]/).filter(Boolean).map(key=>/^\d+$/.test(key)?Number(key):key)];
  return {id,kind,yaml};
}

/** Native samples and errors carry these labels. Each maps back to its YAML step. Written beside an exported project, never part of a run. */
export function apiSourceMap(executor:string,plan:ReturnType<typeof apiNativePlan>){
  return JSON.stringify(apiSourceLocations(executor,plan),null,2)+'\n';
}

export function apiSourceLocations(executor:string,plan:ReturnType<typeof apiNativePlan>){
  const {scenario}=plan;
  const requests=plan.steps.flatMap((step,i)=>{
    const yaml=step.path??['scenarios',scenario,'steps',i];
    return [{label:step.id,yaml},...step.assertions.filter(check=>check.allow).map(check=>({label:check.id,yaml,followUpOf:step.id}))];
  });
  const controls=Array.from(apiNativeControls(plan.control),node=>{
    const location=controlLocation(scenario,node);
    if(node.refresh)requests.push({label:node.id,yaml:[...location.yaml,...(node.kind==='waitFor'?['waitFor']:[]),'refresh']});
    return location;
  });
  return {version:1,executor,scenario,requests,...(controls.length&&{controls})};
}

// Partition only a validated plan. Never accept generated files or rewrite
// YAML text to select the worker's share of a frozen execution.
export function compileNativeShard(yaml:string,executor:string,timeoutMs:number,
    partition?:{index:number;count:number},controlTimeoutMs?:number,reviewedAssertions?:ReadonlyMap<string,import('./predicate.js').Predicate>){
  if(!canPackageApi(executor))throw Error('Choose --executor '+nativeApiExecutorList);
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>20000)throw Error('Invalid runtime timeout');
  const plan=bindNativePlan(yaml,reviewedAssertions);
  requireEmitted(plan,executor);
  if(partition!==undefined){
    const {index,count}=partition;
    if(!Number.isSafeInteger(index)||!Number.isSafeInteger(count)||index<0||index>=count||
        count<2||count>plan.users)throw Error('Invalid managed native API partition');
    if(plan.rampUpMs)throw Error('Partitioned native runs do not support rampUp yet');
    plan.users=Math.floor(plan.users/count)+Number(index<plan.users%count);
    plan.shard={index,count};
  }
  const files=exporters[executor](plan,plan.control?controlTimeoutMs??timeoutMs:timeoutMs);
  const {scenario,users,iterations}=plan;
  if(plan.requestGrants){
    // Refuse an older runtime plugin before launching the engine. Check only
    // the host-owned plugin, never the main script containing authored URLs.
    const plugin={k6:'runtime.js',jmeter:'runtime.groovy',locust:'miniperf_runtime.py',gatling:'MiniPerfRuntime.java'}[executor];
    if(!files[plugin]?.includes('/v2/authorize'))throw Error('Runtime requests require an updated native plugin');
  }
  // These stay on the host. The bridge masks a type input once it has been requested.
  const steps=plan.steps.flatMap(request=>request.assertions.map(({id,instruction,action,allow,tools,headers,body,input})=>
    ({scenario,stepId:id,instruction,...(action&&{action}),...(allow&&{allow}),...(tools&&{tools}),
      ...(action==='type'&&{input,headers,body})})));
  for(const [stepId,{instruction}] of plan.requestGrants??[])steps.push({scenario,stepId,instruction});
  const {requests,runtimeCalls}=apiNativeBounds(plan);
  const summary={executor,scenario,users,iterations,requests:requests*users*iterations,
    runtimeCalls:runtimeCalls*users*iterations,files:Object.keys(files)};
  return {files,steps,summary,plan};
}

/** Preflight and emission must select the same portable target. */
export async function compilePortableApi(yaml:string,executor:string){
  if(!canPackageApi(executor))throw Error('Use portable with executor '+nativeApiExecutorList+'.');
  const portable={
    k6:async()=>(await import('./api-portable-k6.js')).compilePortableK6,
    jmeter:async()=>(await import('./api-portable-jmeter.js')).compilePortableJmeter,
    locust:async()=>(await import('./api-portable-jmeter.js')).compilePortableLocust,
    gatling:async()=>(await import('./api-portable-jmeter.js')).compilePortableGatling,
  } satisfies Record<NativeApiExecutor,unknown>;
  const plan=apiNativePlan(yaml);
  requireEmitted(plan,executor,true);
  // A portable project runs on a host that never reads this pin, so refuse rather than drop it.
  if(plan.driverVersion)throw Error('driverVersion cannot be enforced by a portable export. Remove it or run with MiniPerf.');
  return (await portable[executor]())(yaml);
}
