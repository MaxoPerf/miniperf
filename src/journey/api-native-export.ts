import {apiNativePlan} from './api-native-plan.js';
import {k6ApiExport} from '../executors/load/k6-api-export.js';
import {jmeterApiExport} from '../executors/load/jmeter-api-export.js';
import {locustApiExport} from '../executors/load/locust-api-export.js';
import {gatlingApiExport} from '../executors/load/gatling-api-export.js';

const exporters={k6:k6ApiExport,jmeter:jmeterApiExport,locust:locustApiExport,gatling:gatlingApiExport};
export function compileNativeApi(yaml:string,executor:string,timeoutMs=10000){
  return compileNativeShard(yaml,executor,timeoutMs);
}

// Partition only a validated plan. Never accept generated files or rewrite
// YAML text to select the worker's share of a frozen execution.
export function compileNativeShard(yaml:string,executor:string,timeoutMs:number,
    partition?:{index:number;count:number}){
  if(!Object.hasOwn(exporters,executor))throw Error('Choose --executor k6, jmeter, locust or gatling');
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>20000)throw Error('Invalid runtime timeout');
  const plan=apiNativePlan(yaml);
  if(partition!==undefined){
    const {index,count}=partition;
    if(!Number.isSafeInteger(index)||!Number.isSafeInteger(count)||index<0||index>=count||
        count<2||count>plan.users)throw Error('Invalid managed native API partition');
    plan.users=Math.floor(plan.users/count)+Number(index<plan.users%count);
  }
  const files=exporters[executor as keyof typeof exporters](plan,timeoutMs);
  const {scenario,users,iterations}=plan;
  const steps=plan.steps.flatMap(request=>request.assertions.map(({id,instruction})=>({scenario,stepId:id,instruction})));
  const summary={executor,scenario,users,iterations,requests:plan.steps.length*users*iterations,
    runtimeCalls:steps.length*users*iterations,files:Object.keys(files)};
  return {files,steps,summary,plan};
}

/** Preflight and emission must select the same portable target. */
export async function compilePortableApi(yaml:string,executor:string){
  if(executor==='k6')return (await import('./api-portable-k6.js')).compilePortableK6(yaml);
  if(executor==='jmeter')return (await import('./api-portable-jmeter.js')).compilePortableJmeter(yaml);
  if(executor==='locust')return (await import('./api-portable-jmeter.js')).compilePortableLocust(yaml);
  if(executor==='gatling')return (await import('./api-portable-jmeter.js')).compilePortableGatling(yaml);
  throw Error('Use portable with executor k6, jmeter, locust or gatling.');
}
