import {randomUUID} from 'node:crypto';
import {rename, unlink, writeFile} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {NativeControlRegistration} from '@maxoperf/miniperf-sdk';

export class StaleWorkerObservation extends Error {}
export interface WorkerObservation {
  active:number; nativeActive?:number; draining:number; interrupted:number; target:number; revision:number;
}
function valid(value:WorkerObservation):boolean {
  if (!value) return false;
  const counts=[value.active,value.draining,value.interrupted,value.target,value.revision];
  if (value.nativeActive!==undefined) counts.push(value.nativeActive);
  return counts.every(n=>Number.isSafeInteger(n) && n>=0) && value.draining<=value.active;
}

/** A target is a request. Only an independent native snapshot can acknowledge its effect. */
export function createWorkerFileControl(options:{
  name:'JMeter'|'Locust'; targetFile:string; max:number; observe():Promise<WorkerObservation>; pollMs?:number;
}):NativeControlRegistration {
  const interval=options.pollMs??100;
  if (!Number.isSafeInteger(interval) || interval<1 || interval>10000) throw Error('Invalid observation interval');
  let busy=false;
  async function read(signal:AbortSignal) {
    signal.throwIfAborted();
    return new Promise<WorkerObservation>((resolve,reject)=>{
      const abort=()=>reject(signal.reason ?? Error('Command cancelled'));
      signal.addEventListener('abort',abort,{once:true});
      Promise.resolve().then(()=>options.observe()).then(resolve,reject)
        .finally(()=>signal.removeEventListener('abort',abort));
    });
  }
  return {
    capabilities:[{kind:'concurrency',unit:'virtual-users'}],
    async snapshot(signal) {
      const state=await read(signal);
      if (!valid(state)) throw Error(`Invalid ${options.name} worker observation`);
      return {...state};
    },
    async apply(command,signal) {
      if (busy) return {status:'rejected',observed:{},reason:'A control is already in progress'};
      busy=true;
      try {
        const {target,revision,previousRevision}=command;
        if (command.kind!=='concurrency' || 'mode' in command || typeof target!=='number' || !Number.isSafeInteger(target) ||
            target<0 || target>options.max || !Number.isSafeInteger(revision) || revision<1)
          return {status:'rejected',observed:{},reason:`Expected a graceful concurrency target from 0 to ${options.max}`};
        let before:WorkerObservation;
        try { before=await read(signal); }
        catch {return {status:'rejected',observed:{},reason:'Native observation unavailable or command cancelled'};}
        if (!valid(before)) return {status:'rejected',observed:{},reason:'Native observation is unavailable or invalid'};
        if (!Number.isSafeInteger(previousRevision) || previousRevision<before.revision || revision!==previousRevision+1)
          return {status:'rejected',observed:{...before},reason:'Control revision is stale'};
        const temporary=join(dirname(options.targetFile),`.${basename(options.targetFile)}.${randomUUID()}.tmp`);
        try {
          if (!signal.aborted) await writeFile(temporary,JSON.stringify({target,revision}),{mode:0o600,flag:'wx'});
          if (signal.aborted) return {status:'rejected',observed:{...before},reason:'Command cancelled before target was written'};
          await rename(temporary,options.targetFile);
        } finally {await unlink(temporary).catch(()=>{});}
        let last=before;
        while (!signal.aborted) {
          try {
            last=await read(signal);
            if (!valid(last)) return {status:'partial',observed:{...last},reason:'Native observation became invalid'};
            if (last.revision>revision) return {status:'partial',observed:{...last},reason:'A newer control revision was observed'};
            if (last.interrupted<before.interrupted) return {status:'partial',observed:{...last},reason:'Interruption counter reset during control'};
            if (last.interrupted>before.interrupted) return {status:'partial',observed:{...last},reason:'A held operation was interrupted'};
            if (last.target===target && last.revision===revision && last.active===target &&
                (last.nativeActive??last.active)===target && last.draining===0) return {status:'applied',observed:{...last}};
          } catch (error) {
            // A paused process may resume with a fresh observation before the deadline.
            if (!(error instanceof StaleWorkerObservation)) return {status:'partial',observed:{...last},reason:'Native observation failed after target was requested'};
          }
          await delay(interval,undefined,{signal}).catch(error=>{if (!signal.aborted) throw error;});
        }
        return {status:'partial',observed:{...last},reason:'Target effect was not observed before cancellation'};
      } finally {busy=false;}
    },
  };
}
