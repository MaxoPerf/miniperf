// One core of a local run: runs its share of the users and sends every sample to the parent, which writes.
import {setImmediate as turn} from 'node:timers/promises';
import {parentPort,workerData} from 'node:worker_threads';
import type {NativeControlRegistration} from '@maxoperf/miniperf-sdk';
import type {ActiveControlRegistry} from '../controls/registry.js';
import type {SampleObservation} from '../results.js';
import {dataSources,loadParts} from './api.js';
import {journeyParts} from './builtin-parts.js';
import type {CoreStart,Pool,ToParent,ToWorker} from './cores.js';
import {executeProject,type Core} from './engine.js';
import {collectFailures} from './failures.js';
import type {JourneyOutcome} from './outcomes.js';
import {toleratedBy} from './criteria.js';
import {pacerControls} from './pacing.js';
import {defaultPartLimitMs} from './part-limits.js';
import {errorSignature,reasonPhrase} from '../error-identity.js';
import type {FailurePreview} from './http-evidence.js';
import {countSteps,type Project} from './project.js';
import {prepareDatasets} from './variables.js';

const port=parentPort!;
const post=(message:ToParent)=>port.postMessage(message);
const {bundle,partition,runId,options,plugins,tolerated,slots}=workerData as CoreStart;
const abort=new AbortController(),drain=new AbortController();
type Counts=Pick<Pool,'paused'|'stopped'|'admitted'|'waiting'|'users'>;
// One entry per execution, in the order the engine registers them.
const actors:{id:string;counts:()=>Counts;registration?:NativeControlRegistration;
  own?:Record<string,unknown>;asking?:Promise<void>;last?:Omit<Pool,'finished'>}[]=[];
const counting:(()=>Counts)[]=[];
let rows:SampleObservation[]=[],outcomes:JourneyOutcome[]=[],batch=0,failureSent=false,ready=false;
// What the store keeps for an error is its first exchange and its last five, so that is all a thread holds and sends.
type Exchange={sample:SampleObservation;preview:FailurePreview};
const errors=new Map<string,Exchange[]>();
let firsts:Exchange[]=[],tooMany=false;
const unacked=new Set<number>();
const commands=new Map<number,AbortController>();
let held:Promise<void>|undefined,release:(()=>void)|undefined;
let begin:(atUnixMs:number)=>void=()=>{};
let timer:ReturnType<typeof setInterval>|undefined;

/** A scheduler's snapshot may take its time, so the last one it gave travels with the live counts. */
function ask(execution:number){
  const actor=actors[execution];
  return actor.asking??=Promise.resolve(actor.registration!.snapshot!(abort.signal))
    .then(value=>{actor.own=value as Record<string,unknown>;},()=>{})
    .finally(()=>{actor.asking=undefined;});
}
const observe=(execution:number):Omit<Pool,'finished'>=>({...actors[execution].own,...actors[execution].counts()});
function pool(execution:number):Pool {
  const {registration,last}=actors[execution];
  return (registration?{...observe(execution),finished:false}:{...last!,finished:true}) as Pool;
}
function flush(){
  const pools=actors.map((actor,execution)=>{
    if(actor.registration)void ask(execution);
    return pool(execution);
  });
  const exchanges=[...firsts,...[...errors.values()].flat()];
  if(rows.length||exchanges.length)unacked.add(batch);
  post({type:'samples',batch:batch++,rows,outcomes,throughMs:Date.now(),pools,...(exchanges.length&&{exchanges})});
  rows=[];outcomes=[];firsts=[];
  for(const key of errors.keys())errors.set(key,[]);
}
// Users wait, never rows. A stopped run lets them go at once.
function wake(){
  release?.();
  held=release=undefined;
}
const full=()=>unacked.size>=16&&!abort.signal.aborted&&!drain.signal.aborted;

const core:Core={
  partition,
  slots,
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
  // Ahead of every user's failure, as on one core.
  broken(error){
    failureSent=true;
    post({type:'failed',execution:-1,slot:partition.index,name:'Error',message:error.message,drain:true});
  },
  pacer(execution,snapshot){counting[execution]=snapshot;},
  ready(controls){
    ready=true;
    post({type:'ready',controls});
    return new Promise(resolve=>{
      begin=resolve;
      if(abort.signal.aborted)resolve(Date.now());
    });
  },
  exchange(sample,preview){
    if(!sample.error)return;
    const key=JSON.stringify([sample.scenarioId,sample.label,sample.stepLabel,errorSignature(sample.error.code,reasonPhrase(sample.error.code,sample.error.message))]);
    let recent=errors.get(key);
    if(!recent){
      // The store keeps 500 errors, so a thread never needs more.
      if(errors.size>=500){
        if(!tooMany)warn('Failed-request evidence reached its limit of distinct errors; further new errors are not retained.');
        tooMany=true;
        return;
      }
      errors.set(key,recent=[]);
      firsts.push({sample,preview});
      return;
    }
    recent.push({sample,preview});
    if(recent.length>5)recent.shift();
  },
  held(){
    if(full())return held??=new Promise(resolve=>{release=resolve;});
  },
};
const controls={
  runId,
  registerNative(id:string,_scope:unknown,registration:NativeControlRegistration){
    const execution=actors.length;
    actors.push({id,registration,counts:counting[execution]});
  },
  unregister(id:string){
    const execution=actors.findIndex(item=>item.id===id);
    actors[execution].last=observe(execution);
    actors[execution].registration=undefined;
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
    const {id,execution,command}=message,request=new AbortController();
    commands.set(id,request);
    // A finished execution has nothing left to change.
    let receipt:{status:string;reason?:string;observed?:Record<string,unknown>}={status:'applied'};
    // Read a cancellation that arrived while this thread was busy, so a command that timed out changes nothing.
    await turn();
    try {
      const {registration}=actors[execution];
      if(registration){
        receipt=await registration.apply(command,request.signal);
        // Only a scheduler's own command changes what its snapshot says. One that began before the command holds the old values.
        // Pause, resume and stop answer at once, before the thread can finish.
        if(!pacerControls.some(own=>own.kind===command.kind)){
          await actors[execution].asking;
          if(actors[execution].registration)await ask(execution);
        }
      }
    } catch(error){
      // Already masked by the engine.
      receipt={status:'rejected',reason:(error as Error).message};
    }
    commands.delete(id);
    post({type:'control',id,execution,receipt,pool:pool(execution)});
  }else if(message.type==='cancel'){
    commands.get(message.id)?.abort();
  }else {
    (message.type==='abort'?abort:drain).abort();
    wake();
    if(abort.signal.aborted)begin(Date.now());
  }
});

const masked=(error:unknown)=>Object.values(options.secrets??{}).filter(Boolean)
  .reduce((text,secret)=>text.replaceAll(secret,'[REDACTED]'),error instanceof Error?error.message:'Test failed');
const warn=(message:string)=>post({type:'warning',message});
const failures=collectFailures();
let totals={users:0,completed:0,failed:0,cancelled:0,failedIterations:0};
try {
  const {project,root,plans}=bundle;
  // The parts are loaded here again, with the same checks, from what the parent loaded.
  const {parts}=await loadParts(bundle as Project,{plugins,pluginDir:options.pluginDir,pluginTimeoutMs:options.pluginTimeoutMs,
    trustTools:options.trustTools,secrets:options.secrets,env:options.env});
  await using data=dataSources(bundle as Project,parts,{signal:abort.signal,runId,partition,warn,
    limit:options.pluginTimeoutMs??defaultPartLimitMs});
  await data.create();
  const report=await executeProject(bundle as Project,{...options,directory:'',signal:abort.signal,drainSignal:drain.signal,
    controls,core,parts,runId,tolerates:toleratedBy(tolerated??[]),onWarning:warn,onStepFailure:failures.add,onUsers:(active,failed)=>post({type:'users',active,failed})},undefined,
    prepareDatasets(project,root,plans,partition,data.sources,(await journeyParts()).dataSources));
  totals={users:report.users,completed:report.completed,failed:report.failed,cancelled:'cancelled' in report?Number(report.cancelled):0,
    failedIterations:'failedIterations' in report?Number(report.failedIterations):0};
} catch(error) {
  // After an abort the parent knows why the run ended.
  if(!ready){
    if(!abort.signal.aborted)post({type:'refused',name:error instanceof Error?error.name:'Error',message:masked(error)});
  }else if(!failureSent)core.failed(bundle.plans.length,0,{name:'Error',message:masked(error)});
}
clearInterval(timer);
flush();
const paths=new Map<unknown,string>();
for(const plan of bundle.plans)countSteps(plan.steps,(row,_,path)=>paths.set(row,path));
const listed=failures.keyed((_,step)=>({path:paths.get(step)??'steps',file:''}));
if(listed.length)post({type:'failures',rows:listed});
post({type:'done',...totals});
