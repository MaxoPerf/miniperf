import { randomUUID } from 'node:crypto';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { NativeControlRegistration } from '@maxoperf/miniperf-sdk';

/** Groovy JSR223 setup sampler for a generated CTG. No network listener is opened. */
export const jmeterControlWatcherScript = `def f=new File(props.getProperty('miniperf.target.file')); def a=new File(props.getProperty('miniperf.ack.file')); Thread.startDaemon({ -> while(true) { try { if(f.exists()) { def v=new groovy.json.JsonSlurper().parseText(f.text); props.setProperty('maxoperf_vus_target',v.target.toString()); a.text=groovy.json.JsonOutput.toJson(v); } } catch(Exception ignored) { }; Thread.sleep(25); } });`;

export interface JmeterObservation { active: number; draining: number; interrupted: number; target: number; revision: number }
export interface JmeterFileControlOptions {
  /** Only a generated, instrumented single CTG plan is eligible; imported plans are not inferred safe. */
  plan: 'generated-ctg';
  targetFile: string;
  /** Independent native/target observations; must count held and interrupted operations. */
  observe(): Promise<JmeterObservation>;
  pollMs?: number;
}
function valid(value:JmeterObservation):boolean {
  return [value.active,value.draining,value.interrupted,value.target,value.revision].every(n=>Number.isSafeInteger(n)&&n>=0) && value.draining<=value.active;
}
/** An instrumented plan must poll this file and apply its contents to its dynamic thread group. */
export function createJmeterFileControl(options:JmeterFileControlOptions):NativeControlRegistration {
  if(options.plan!=='generated-ctg')throw new Error('JMeter live control requires a generated instrumented CTG plan');
  if(!isAbsolute(options.targetFile)||typeof options.observe!=='function')throw new Error('JMeter control requires an absolute target file and independent observer');
  const interval=options.pollMs??100;if(!Number.isSafeInteger(interval)||interval<1||interval>10000)throw new Error('Invalid observation interval');
  let busy=false;
  return {capabilities:[{kind:'concurrency',unit:'virtual-users'}],async apply(command,signal){
    if(busy)return {status:'rejected',observed:{},reason:'A control is already in progress'};
    busy=true;
    try {
    if(command.kind!=='concurrency'||!Number.isSafeInteger(command.target)||command.target!<1||command.target!>1000||!Number.isSafeInteger(command.revision)||command.revision<1)return {status:'rejected',observed:{},reason:'Expected a concurrency target from 1 to 1000'};
    if(signal.aborted)return {status:'rejected',observed:{},reason:'Command cancelled'};
    const read=async()=>{
      if(signal.aborted)throw signal.reason ?? new Error('Command cancelled');
      return await new Promise<JmeterObservation>((resolve,reject)=>{
        const abort=()=>{signal.removeEventListener('abort',abort);reject(signal.reason ?? new Error('Command cancelled'));};
        signal.addEventListener('abort',abort,{once:true});
        Promise.resolve().then(()=>options.observe()).then(value=>{signal.removeEventListener('abort',abort);resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
        if(signal.aborted)abort();
      });
    };
    let before:JmeterObservation;try{before=await read();}catch{return {status:'rejected',observed:{},reason:'Native observation unavailable or command cancelled'};}if(!valid(before))return {status:'rejected',observed:{},reason:'Native observation is unavailable or invalid'};
    if(command.previousRevision!==before.revision||command.revision!==before.revision+1)return {status:'rejected',observed:{...before},reason:'Control revision is stale'};
    if(signal.aborted)return {status:'rejected',observed:{...before},reason:'Command cancelled before target was written'};
    const temporary=join(dirname(options.targetFile),`.${basename(options.targetFile)}.${randomUUID()}.tmp`);
    try{await writeFile(temporary,JSON.stringify({target:command.target,revision:command.revision}),{mode:0o600,flag:'wx'});if(signal.aborted)return {status:'rejected',observed:{...before},reason:'Command cancelled before target was written'};await rename(temporary,options.targetFile);}finally{await unlink(temporary).catch(()=>{});}
    let last=before;
    while(!signal.aborted){
      try{last=await read();}catch{return {status:'partial',observed:{...last},reason:'Native observation failed after target was requested'};}
      if(!valid(last))return {status:'partial',observed:{...last},reason:'Native observation became invalid'};
      if(last.revision>command.revision)return {status:'partial',observed:{...last},reason:'A newer control revision was observed'};
      if(last.interrupted<before.interrupted)return {status:'partial',observed:{...last},reason:'Interruption counter reset during control'};
      if(last.interrupted>before.interrupted)return {status:'partial',observed:{...last},reason:'A held operation was interrupted'};
      if(last.target===command.target && last.revision===command.revision && last.active===command.target && last.draining===0)return {status:'applied',observed:{...last}};
      await new Promise<void>(resolve=>{const timer=setTimeout(done,interval);function done(){clearTimeout(timer);signal.removeEventListener('abort',done);resolve();}signal.addEventListener('abort',done,{once:true});if(signal.aborted)done();});
    }
    return {status:'partial',observed:{...last},reason:'Target effect was not observed before cancellation'};
    } finally {busy=false;}
  }};
}
