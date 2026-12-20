import {runtimeNode} from './runtime-step.js';

export function controlReceiptIdentity(scenario:string,path:string,executor:string,browser:string,
  runId:string,userId:number,iteration:number,loop:number[]){
  return {scenario,...runtimeNode(scenario,path,'decide',executor),browser,runId,userId,iteration,loop};
}

export function controlTerminal(identity:ReturnType<typeof controlReceiptIdentity>,visitId:string,
  attempt:number,bodyCount:number,skippedSlots:string[],observationId:string|undefined,
  outcome:'passed'|'operational_failure',reasonCode:string,charged=attempt>0){
  return {...identity,invocationId:visitId,event:'terminal' as const,visitId,attempt,outcome,reasonCode,
    decisions:0,aiMs:0,actionMs:0,bodyCount,skippedSlots:[...skippedSlots],
    chargeStatus:charged?'unknown' as const:'unbilled' as const,...(observationId&&{observationId})};
}
