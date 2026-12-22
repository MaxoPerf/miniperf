// One core of a local run: runs its share of the users and sends every sample to the parent, which writes.
import {parentPort,workerData} from 'node:worker_threads';
import type {NativeControlRegistration} from '@maxoperf/miniperf-sdk';
import type {ActiveControlRegistry} from '../controls/registry.js';
import type {SampleObservation} from '../results.js';
import type {CoreStart,Pool,ToParent,ToWorker} from './cores.js';
import {executeProject,type Core} from './engine.js';
import type {JourneyOutcome} from './outcomes.js';
import type {Project} from './project.js';
import {prepareDatasets} from './variables.js';

const port=parentPort!;
const post=(message:ToParent)=>port.postMessage(message);
const {bundle,partition,runId,options}=workerData as CoreStart;
const abort=new AbortController(),drain=new AbortController();
// One entry per execution, in the order the engine registers them.
const actors:{id:string;registration?:NativeControlRegistration;last?:Omit<Pool,'finished'>}[]=[];
let rows:SampleObservation[]=[],outcomes:JourneyOutcome[]=[],batch=0,failureSent=false;
const unacked=new Set<number>();
let held:Promise<void>|undefined,release:(()=>void)|undefined;
let begin:(atUnixMs:number)=>void=()=>{};
let timer:ReturnType<typeof setInterval>|undefined;

const observe=(registration:NativeControlRegistration)=>registration.snapshot!(abort.signal) as Omit<Pool,'finished'>;
function pool(execution:number):Pool {
  const {registration,last}=actors[execution];
  return registration?{...observe(registration),finished:false}:{...last!,finished:true};
}
function flush(){
  const pools=actors.map((_,execution)=>pool(execution));
  if(rows.length)unacked.add(batch);
  post({type:'samples',batch:batch++,rows,outcomes,throughMs:Date.now(),pools});
  rows=[];outcomes=[];
}
// Users wait, never rows. A stopped run lets them go at once.
function wake(){
  release?.();
  held=release=undefined;
}
const full=()=>unacked.size>=16&&!abort.signal.aborted&&!drain.signal.aborted;

const core:Core={
  partition,
  async add(sample){
    rows.push(sample);
    if(rows.length>=256)flush();
    return sample.timestampMs;
  },
  async outcome(event){
    outcomes.push(event as JourneyOutcome);
  },
  failed(execution,slot,error){
    failureSent=true;
    post({type:'failed',execution,slot,...error});
  },
  ready(controls){
    post({type:'ready',controls});
    return new Promise(resolve=>{
      begin=resolve;
      if(abort.signal.aborted)resolve(Date.now());
    });
  },
  held(){
    if(full())return held??=new Promise(resolve=>{release=resolve;});
  },
};
const controls={
  runId,
  registerNative(id:string,_scope:unknown,registration:NativeControlRegistration){actors.push({id,registration});},
  unregister(id:string){
    const actor=actors.find(item=>item.id===id)!;
    actor.last=observe(actor.registration!);
    actor.registration=undefined;
  },
} as unknown as ActiveControlRegistry;

port.on('message',async(message:ToWorker)=>{
  if(message.type==='start'){
    timer=setInterval(flush,50);
    begin(message.atUnixMs);
  }else if(message.type==='ack'){
    unacked.delete(message.batch);
    if(!full())wake();
  }else if(message.type==='control'){
    const {id,execution,command}=message;
    // A finished execution has nothing left to change.
    const receipt=await actors[execution].registration?.apply(command,new AbortController().signal)??{status:'applied'};
    post({type:'control',id,execution,receipt:receipt as {status:string;reason?:string},pool:pool(execution)});
  }else {
    (message.type==='abort'?abort:drain).abort();
    wake();
    if(abort.signal.aborted)begin(Date.now());
  }
});

let totals={users:0,completed:0,failed:0,cancelled:0};
try {
  const {project,root,plans}=bundle;
  const report=await executeProject(bundle as Project,{...options,directory:'',signal:abort.signal,drainSignal:drain.signal,
    controls,core,onUsers:(active,failed)=>post({type:'users',active,failed})},undefined,
    prepareDatasets(project,root,plans,partition));
  totals={users:report.users,completed:report.completed,failed:report.failed,cancelled:'cancelled' in report?Number(report.cancelled):0};
} catch(error) {
  if(!failureSent){
    const message=Object.values(options.secrets??{}).filter(Boolean)
      .reduce((text,secret)=>text.replaceAll(secret,'[REDACTED]'),error instanceof Error?error.message:'Journey failed');
    core.failed(bundle.plans.length,0,{name:'Error',message});
  }
}
clearInterval(timer);
flush();
post({type:'done',...totals});
