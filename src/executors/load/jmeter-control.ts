import { randomUUID } from 'node:crypto';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { NativeControlRegistration } from '@maxoperf/miniperf-sdk';

/** Groovy JSR223 setup sampler for a generated CTG. No network listener is opened. */
export const jmeterControlWatcherScript = `def f=new File(props.getProperty('miniperf.target.file')); def a=new File(props.getProperty('miniperf.ack.file')); Thread.startDaemon({ -> while(true) { try { if(f.exists()) { def v=new groovy.json.JsonSlurper().parseText(f.text); props.setProperty('maxoperf_vus_target',v.target.toString()); a.text=groovy.json.JsonOutput.toJson(v); } } catch(Exception ignored) { }; Thread.sleep(25); } });`;

export class StaleJmeterObservation extends Error {}

export interface JmeterObservation { active: number; nativeActive?: number; draining: number; interrupted: number; target: number; revision: number }
export interface JmeterFileControlOptions {
  /** Only a generated, instrumented single CTG plan is eligible; imported plans are not inferred safe. */
  plan: 'generated-ctg';
  targetFile: string;
  /** Independent native/target observations; must count held and interrupted operations. */
  observe(): Promise<JmeterObservation>;
  pollMs?: number;
}
function valid(value:JmeterObservation):boolean {
  return (value.nativeActive === undefined || Number.isSafeInteger(value.nativeActive) && value.nativeActive >= 0) && [value.active,value.draining,value.interrupted,value.target,value.revision].every(n=>Number.isSafeInteger(n)&&n>=0) && value.draining<=value.active;
}
/** An instrumented plan must poll this file and apply its contents to its dynamic thread group. */
export function createJmeterFileControl(options:JmeterFileControlOptions):NativeControlRegistration {
  if(options.plan!=='generated-ctg')throw new Error('JMeter live control requires a generated instrumented CTG plan');
  if(!isAbsolute(options.targetFile)||typeof options.observe!=='function')throw new Error('JMeter control requires an absolute target file and independent observer');
  const interval=options.pollMs??100;if(!Number.isSafeInteger(interval)||interval<1||interval>10000)throw new Error('Invalid observation interval');
  let busy=false;
  const read=async(signal:AbortSignal)=>{
    signal.throwIfAborted();
    return new Promise<JmeterObservation>((resolve,reject)=>{
      const abort=()=>{signal.removeEventListener('abort',abort);reject(signal.reason ?? new Error('Command cancelled'));};
      signal.addEventListener('abort',abort,{once:true});
      Promise.resolve().then(()=>options.observe()).then(value=>{signal.removeEventListener('abort',abort);resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
      if(signal.aborted)abort();
    });
  };
  return {capabilities:[{kind:'concurrency',unit:'virtual-users'}],async snapshot(signal){
    const state=await read(signal);
    if(!valid(state))throw new Error('Invalid JMeter worker observation');
    return {...state};
  },async apply(command,signal){
    if(busy)return {status:'rejected',observed:{},reason:'A control is already in progress'};
    busy=true;
    try {
    if(command.kind!=='concurrency'||'mode' in command||!Number.isSafeInteger(command.target)||command.target!<0||command.target!>1000||!Number.isSafeInteger(command.revision)||command.revision<1)return {status:'rejected',observed:{},reason:'Expected a graceful concurrency target from 0 to 1000'};
    let before:JmeterObservation;try{before=await read(signal);}catch{return {status:'rejected',observed:{},reason:'Native observation unavailable or command cancelled'};}if(!valid(before))return {status:'rejected',observed:{},reason:'Native observation is unavailable or invalid'};
    if(!Number.isSafeInteger(command.previousRevision)||command.previousRevision<before.revision||command.revision!==command.previousRevision+1)return {status:'rejected',observed:{...before},reason:'Control revision is stale'};
    if(signal.aborted)return {status:'rejected',observed:{...before},reason:'Command cancelled before target was written'};
    const temporary=join(dirname(options.targetFile),`.${basename(options.targetFile)}.${randomUUID()}.tmp`);
    try{await writeFile(temporary,JSON.stringify({target:command.target,revision:command.revision}),{mode:0o600,flag:'wx'});if(signal.aborted)return {status:'rejected',observed:{...before},reason:'Command cancelled before target was written'};await rename(temporary,options.targetFile);}finally{await unlink(temporary).catch(()=>{});}
    let last=before;
    while(!signal.aborted){
      try {
        last=await read(signal);
        if(!valid(last))return {status:'partial',observed:{...last},reason:'Native observation became invalid'};
        if(last.revision>command.revision)return {status:'partial',observed:{...last},reason:'A newer control revision was observed'};
        if(last.interrupted<before.interrupted)return {status:'partial',observed:{...last},reason:'Interruption counter reset during control'};
        if(last.interrupted>before.interrupted)return {status:'partial',observed:{...last},reason:'A held operation was interrupted'};
        if(last.target===command.target && last.revision===command.revision && last.active===command.target && (last.nativeActive ?? last.active)===command.target && last.draining===0)return {status:'applied',observed:{...last}};
      } catch (error) {
        // A paused JVM can resume within the command deadline. Only a fresh observation proves its effect.
        if (!(error instanceof StaleJmeterObservation)) return {status:'partial',observed:{...last},reason:'Native observation failed after target was requested'};
      }
      await new Promise<void>(resolve=>{const timer=setTimeout(done,interval);function done(){clearTimeout(timer);signal.removeEventListener('abort',done);resolve();}signal.addEventListener('abort',done,{once:true});if(signal.aborted)done();});
    }
    return {status:'partial',observed:{...last},reason:'Target effect was not observed before cancellation'};
    } finally {busy=false;}
  }};
}

/** Generated single-CTG setup sampler. This opens no listener and uses a private file channel. */
export const jmeterIncreaseWatcherScript = `def setupThread=Thread.currentThread(); def f=new File(props.getProperty('miniperf.target.file')); def a=new File(props.getProperty('miniperf.ack.file')); Thread.startDaemon({ -> while(setupThread.isAlive()) { Thread.sleep(10); }; long last=-1; while(true) { try { if(f.exists()) { def v=new groovy.json.JsonSlurper().parseText(f.text); long revision=Long.parseLong(v.revision.toString()); int target=Integer.parseInt(v.target.toString()); if(revision>=last && target>=1 && target<=1000) { props.setProperty('miniperf_vus_target',target.toString()); last=revision; def state=[target:target,revision:revision,active:org.apache.jmeter.threads.JMeterContextService.getNumberOfThreads(),updatedAt:System.currentTimeMillis()]; def tmp=new File(a.toString()+'.tmp'); tmp.text=groovy.json.JsonOutput.toJson(state); java.nio.file.Files.move(tmp.toPath(),a.toPath(),java.nio.file.StandardCopyOption.ATOMIC_MOVE,java.nio.file.StandardCopyOption.REPLACE_EXISTING); } } } catch(Exception ignored) { }; Thread.sleep(25); } });`;

export interface JmeterIncreaseObservation {active:number; target:number; revision:number}
/** Use only with a generated single-CTG plan and an actual native worker-count observer. */
export function createJmeterIncreaseOnlyControl(options:{plan:'generated-ctg'; targetFile:string; observe(signal:AbortSignal):Promise<JmeterIncreaseObservation>; pollMs?:number}):NativeControlRegistration {
  if(options.plan!=='generated-ctg'||!isAbsolute(options.targetFile)||typeof options.observe!=='function')throw new Error('JMeter increase requires a generated instrumented CTG and native observer');
  const interval=options.pollMs??100;if(!Number.isSafeInteger(interval)||interval<1||interval>10000)throw new Error('Invalid observation interval');
  let busy=false;
  const read=async(signal:AbortSignal):Promise<JmeterIncreaseObservation>=>{
    signal.throwIfAborted();
    const value=await new Promise<JmeterIncreaseObservation>((resolve,reject)=>{
      const abort=()=>{signal.removeEventListener('abort',abort);reject(signal.reason??new Error('Cancelled'));};
      signal.addEventListener('abort',abort,{once:true});
      Promise.resolve().then(()=>options.observe(signal)).then(value=>{signal.removeEventListener('abort',abort);resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
      if(signal.aborted)abort();
    });
    if(!value||![value.active,value.target,value.revision].every(n=>Number.isSafeInteger(n)&&n>=0))throw new Error('Invalid native JMeter observation');
    return value;
  };
  return {capabilities:[{kind:'concurrency',unit:'virtual-users',direction:'increase-only'}],snapshot:async signal=>({...await read(signal)}),async apply(command,signal){
    if(busy)return {status:'rejected',observed:{},reason:'A control is already in progress'};busy=true;
    try {
      if(command.kind!=='concurrency'||!Number.isSafeInteger(command.target)||command.target!<1||command.target!>1000)return {status:'rejected',observed:{},reason:'Expected a concurrency target from 1 to 1000'};
      let before:JmeterIncreaseObservation;try{before=await read(signal);}catch{return {status:'rejected',observed:{},reason:'Native observation unavailable or command cancelled'};}
      if(!Number.isSafeInteger(command.previousRevision)||command.previousRevision<before.revision||command.revision!==command.previousRevision+1)return {status:'rejected',observed:{...before},reason:'Control revision is stale'};
      if(command.target!<Math.max(before.target,before.active))return {status:'rejected',observed:{...before},reason:'This plan supports increases only; safe drain is unavailable'};
      if(signal.aborted)return {status:'rejected',observed:{...before},reason:'Command cancelled before target was written'};
      const temporary=join(dirname(options.targetFile),`.${basename(options.targetFile)}.${randomUUID()}.tmp`);
      try{await writeFile(temporary,JSON.stringify({target:command.target,revision:command.revision}),{mode:0o600,flag:'wx'});if(signal.aborted)return {status:'rejected',observed:{...before},reason:'Command cancelled before target was written'};await rename(temporary,options.targetFile);}finally{await unlink(temporary).catch(()=>{});}
      let current=before;
      while(!signal.aborted){
        try{current=await read(signal);}catch{return {status:'partial',observed:{...current},reason:'Native observation failed after target was requested'};}
        if(current.revision>command.revision)return {status:'partial',observed:{...current},reason:'A newer control revision was observed'};
        if(current.revision===command.revision&&current.target===command.target&&current.active===command.target)return {status:'applied',observed:{...current}};
        await new Promise<void>(resolve=>{const timer=setTimeout(done,interval);function done(){clearTimeout(timer);signal.removeEventListener('abort',done);resolve();}signal.addEventListener('abort',done,{once:true});if(signal.aborted)done();});
      }
      return {status:'partial',observed:{...current},reason:'Target effect was not observed before cancellation'};
    } finally {busy=false;}
  }};
}
