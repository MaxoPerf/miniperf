// A local run on several cores: each worker thread runs its share of the users, and only this process writes.
import {availableParallelism} from 'node:os';
import {Worker} from 'node:worker_threads';
import type {NativeControlCommand,NativeControlRegistration} from '@maxoperf/miniperf-sdk';
import type {ActiveControlRegistry} from '../controls/registry.js';
import type {LdjsonWriter} from '../ldjson.js';
import type {SampleObservation} from '../results.js';
import {checkProject} from './engine.js';
import {pluginRefs} from './engine-parts.js';
import type {KeyedFailure} from './failures.js';
import type {FailurePreview} from './http-evidence.js';
import type {JourneyOutcome} from './outcomes.js';
import {journeyActor} from './pacing.js';
import {countSteps,type Project} from './project.js';

export type Cores=number|'auto';
/** The pacer snapshot of one execution in one thread. A scheduler may add fields of its own. */
export interface Pool {paused:boolean;stopped:boolean;admitted:number;waiting:number;users:number;finished:boolean;[own:string]:unknown}
export interface CoreStart {
  bundle:Pick<Project,'project'|'plans'|'root'|'file'>;
  partition:{index:number;count:number};
  runId:string;
  options:{secrets?:Record<string,string>;env?:Record<string,string>;profile?:string;tunnel?:Record<string,string>;
    planExecutor?:boolean;platformRun?:boolean;capture?:boolean;stepEvents?:string;trustTools?:boolean;maxResponseBytes?:number;drainGraceMs?:number;pluginTimeoutMs?:number;pluginDir?:string};
  /** The `fail` rules, for a step that may fail without ending its user. */
  tolerated?:readonly {tier:string;label?:string}[];
  /** The plugins the caller named. The journey's own are in the bundle. */
  plugins:string[];
  /** Shared memory: the arrival slots of every execution. */
  slots:BigInt64Array;
}
export type ToParent=
  |{type:'ready';controls:NativeControlRegistration['capabilities'][]}
  /** Every sample not yet sent is at or after `throughMs`. */
  |{type:'samples';batch:number;rows:SampleObservation[];outcomes:JourneyOutcome[];throughMs:number;pools:Pool[];
    /** Failed exchanges, already reduced to what the store keeps. A batch with them counts for back pressure. */
    exchanges?:{sample:SampleObservation;preview:FailurePreview}[]}
  |{type:'users';active:number;failed:number}
  |{type:'control';id:number;execution:number;receipt:{status:string;reason?:string;observed?:Record<string,unknown>};pool:Pool}
  /** A part could not be created. Sent instead of `ready`, before traffic. Already masked. */
  |{type:'refused';name:string;message:string}
  |{type:'warning';message:string}
  /** Why steps failed, already masked. The parent adds the file and line. */
  |{type:'failures';rows:KeyedFailure[]}
  /** Already masked. With `drain`, a plugin failed for the whole run. */
  |{type:'failed';execution:number;slot:number;name:string;message:string;drain?:boolean}
  /** Always the last message. */
  |{type:'done';completed:number;failed:number;cancelled:number;users:number;failedIterations?:number};
export type ToWorker=
  |{type:'start';atUnixMs:number}
  |{type:'ack';batch:number}
  |{type:'control';id:number;execution:number;command:NativeControlCommand}
  /** The caller of a command no longer waits for it. */
  |{type:'cancel';id:number}
  |{type:'abort'}|{type:'drain'};

type Context={cores:Cores;managed?:boolean;pluginHooks?:boolean;debug?:boolean};

/** What keeps a run on one core: what the journey uses, and what to remove. */
function blocker(bundle:Project,context:Context):[string,string]|undefined {
  const {project,plans}=bundle;
  const found=(uses:string,remove='the '+uses):[string,string]=>[uses,remove];
  if(context.managed)return found('a managed run');
  if(plans.some(plan=>plan.driver||plan.browserDriver))return found('a native driver','the native driver');
  const checked=checkProject(bundle,{trustTools:true,evaluator:true,apiEvaluator:true,controlEvaluator:true,workers:1});
  if(checked.browserUsers.size||plans.some(plan=>plan.mixed||plan.executor==='browser'||plan.scenario.load!==undefined))
    return found('browser scenarios');
  let judged=false;
  for(const plan of plans)countSteps(plan.steps,row=>{
    judged||=[row.request,row.websocket,row.grpc].some(step=>!!step&&typeof step==='object'&&'judge' in step);
  },plan.name);
  if(judged)return found('judge steps');
  if(context.pluginHooks||checked.permissions.includes('hooks'))return found('hooks');
  if(checked.controlNodes.size||[...checked.actions.values()].some(kind=>kind==='ai'||kind==='choice'||kind==='decision')||
    plans.some(plan=>plan.resolution.length||plan.controls?.length||plan.runtimeNodes?.size))return found('AI steps');
  if(project.mcp)return found('MCP servers');
  if(checked.permissions.includes('tools'))return found('tools');
  if(Object.hasOwn((project.variables??{}) as object,'shared'))return found('shared variables');
  if(checked.sharedSteps.size)return found('shared steps');
  if(plans.some(plan=>plan.pacing.rampWorkers!==undefined))return found('rampWorkers','rampWorkers');
  if(context.debug)return found('debugging','debugging');
}

/** How many threads run the users. An explicit number that cannot be used fails, `auto` explains itself. */
export function chooseCores(bundle:Project,context:Context,available=availableParallelism()):{count:number;reason?:string} {
  const {cores}=context;
  if(cores!=='auto'&&(!Number.isSafeInteger(cores)||cores<1||cores>64))throw Error('cores must be auto or an integer from 1 to 64');
  if(cores===1)return {count:1};
  const blocked=blocker(bundle,context);
  if(blocked){
    if(cores==='auto')return {count:1,reason:blocked[0]};
    throw Error('Cannot use '+cores+' cores: '+(context.managed?'this is a managed run. Remove --cores.':
      'this journey uses '+blocked[0]+'. Remove --cores or '+blocked[1]+'.'));
  }
  // A scheduler that ignores `partition` would multiply its load, so only an explicit number splits it.
  if(cores==='auto'&&pluginRefs(bundle).some(({kind})=>kind==='schedulers'))return {count:1,reason:'a scheduler plugin'};
  // No thread may be without users of any execution.
  const size=(plan:Project['plans'][number])=>plan.concurrency*plan.browsers.length;
  const smallest=bundle.plans.reduce((a,b)=>size(b)<size(a)?b:a);
  const users=size(smallest);
  if(cores==='auto')return {count:Math.max(1,Math.min(available-1,Math.floor(users/32),8))};
  if(cores>users)throw Error('Cannot use '+cores+' cores: scenario '+smallest.name+' has '+users+' user'+(users===1?'':'s')+'.');
  return {count:cores};
}

/** The part of `Worker` this file uses. Tests stand in for it. */
export interface CoreThread {
  postMessage(message:ToWorker):void;
  on(event:'message',listener:(message:ToParent)=>void):unknown;
  on(event:'error',listener:(error:Error)=>void):unknown;
  on(event:'exit',listener:(code:number)=>void):unknown;
  terminate():Promise<unknown>;
}
/** The users of one thread among the first `target` users of an execution that has a pool. The engine owns the slot s of
 *  an execution, counted from `offset`, in thread (offset+s) mod count, and fills a pool in the order of s mod concurrency, then s. */
export function shareOf(plan:Pick<Project['plans'][number],'concurrency'|'browsers'>,offset:number,count:number,index:number,target:number):number {
  const size=plan.concurrency*plan.browsers.length;
  const order=Array.from({length:size},(_,slot)=>slot).sort((a,b)=>a%plan.concurrency-b%plan.concurrency||a-b);
  return order.slice(0,target).filter(slot=>(offset+slot)%count===index).length;
}
export interface CoreRun {
  /** The runner that the platform assigned. The control socket serves only this one. */
  runnerId?:string;
  bundle:CoreStart['bundle'];
  count:number;
  settings:CoreStart['options'];
  plugins?:string[];
  tolerated?:CoreStart['tolerated'];
  onWarning?:(message:string)=>void;
  controls?:ActiveControlRegistry;
  drainSignal?:AbortSignal;
  sample?:(sample:SampleObservation)=>void;
  onFailures?:(rows:readonly KeyedFailure[])=>void;
  onUsers?:(active:number,stopped:number)=>void;
  /** Runs once every thread has loaded, before any request. Throws when the project files changed meanwhile. */
  verify?:()=>void;
}
export interface CoreHost {
  runId:string;
  signal:AbortSignal;
  writer:Pick<LdjsonWriter,'add'|'flushBefore'>;
  record:(event:JourneyOutcome)=>Promise<unknown>;
  /** Hands a saved sample to the journey outputs. Waits while they are behind. */
  output?:(sample:SampleObservation)=>Promise<unknown>;
  /** The one store of failed exchanges, when the run captures. */
  exchange?:(sample:SampleObservation,preview:FailurePreview)=>void;
}

// Threads take the Node.js options of this process. Profiling, inspector and inline script options are for this process only,
// and Node.js cannot pass on the others beside them.
const ownOptions=/^(-[ep]|--(eval|print|input-type|inspect|cpu-prof|heap-prof|prof))/;
const spawnThread=(start:CoreStart):CoreThread=>new Worker(new URL('./core-worker.js',import.meta.url),
  {workerData:start,...(process.execArgv.some(option=>ownOptions.test(option))&&{execArgv:[]})});
const incomplete=' Results are incomplete.';

export async function runOnCores(run:CoreRun,host:CoreHost,
  {spawn=spawnThread,flushMs=500,graceMs=5000}:{spawn?:(start:CoreStart)=>CoreThread;flushMs?:number;graceMs?:number}={}) {
  const {bundle,count,controls}=run;
  const {plans}=bundle;
  type State={thread:CoreThread;gone:boolean;ready?:NativeControlRegistration['capabilities'][];pools:Pool[];throughMs:number;
    silent:number;active:number;failed:number;replies:Map<number,(reply?:ToParent&{type:'control'})=>void>};
  const threads:State[]=[];
  const pending=new Set<Promise<unknown>>(),terminated:Promise<unknown>[]=[],timers:ReturnType<typeof setTimeout>[]=[];
  const registered=new Set<number>();
  const totals={users:0,completed:0,failed:0,cancelled:0,failedIterations:0};
  let failure:(ToParent&{type:'failed'})|undefined,crash:string|undefined,writeError:unknown;
  let refused:(ToParent&{type:'refused'})|undefined,draining=false;
  const warned=new Set<string>();
  let started=false,aborting=false,commands=0,flushed=0;
  let finish!:()=>void;
  const finished=new Promise<void>(resolve=>{finish=resolve;});
  const running=()=>threads.filter(state=>!state.gone);
  const broadcast=(message:ToWorker)=>{for(const state of running())state.thread.postMessage(message);};

  function leave(state:State){
    if(state.gone)return;
    state.gone=true;
    terminated.push(Promise.resolve(state.thread.terminate()));
    for(const reply of state.replies.values())reply();
    progress();
  }
  function abort(){
    if(aborting)return;
    aborting=true;
    broadcast({type:'abort'});
    timers.push(setTimeout(()=>{for(const state of running())leave(state);},graceMs));
  }
  function fail(message:string){
    crash??=message+incomplete;
    abort();
  }
  function snapshot(execution:number){
    const pools=threads.map(state=>state.pools[execution]).filter(Boolean);
    const live=threads.filter(state=>!state.gone&&!state.pools[execution]?.finished).map(state=>state.pools[execution]).filter(Boolean);
    const sum=(key:string)=>pools.reduce((n,pool)=>n+Number(pool[key]),0);
    // What a scheduler adds comes from the thread with the lowest index.
    const {finished:_,...own}=pools[0]??{} as Partial<Pool>;
    // A pool counts its users per thread. The numbers of a run are the totals.
    const totals=typeof own.target==='number'?{target:sum('target'),active:sum('active'),draining:sum('draining'),
      'vus-max':sum('vus-max'),complete:pools.every(pool=>pool.complete)}:{};
    return {...own,...totals,paused:!!live.length&&live.every(pool=>pool.paused),stopped:!!live.length&&live.every(pool=>pool.stopped),
      admitted:sum('admitted'),waiting:sum('waiting'),users:sum('users')};
  }
  function register(execution:number){
    const plan=plans[execution];
    registered.add(execution);
    controls!.registerNative(journeyActor(plan,execution),{runnerId:run.runnerId??'local',scenarioId:plan.scenarioId??plan.name},{
      capabilities:threads[0].ready![execution],
      snapshot:()=>snapshot(execution),
      async apply(command,request){
        // A new number of users is split over the threads, each of which holds its own share of the slots.
        const shares=new Map<State,NativeControlCommand>();
        if(command.kind==='concurrency'){
          const total=command.target,now:Record<string,unknown>=snapshot(execution);
          const size=plan.concurrency*plan.browsers.length;
          if(typeof total!=='number'||!Number.isSafeInteger(total)||total<0||total>size)
            return {status:'rejected',reason:'Target exceeds the reserved journey slots',observed:now};
          if(now.paused&&total>Number(now.target))return {status:'rejected',reason:'Resume the journey before growing',observed:now};
          const offset=plans.slice(0,execution).reduce((n,item)=>n+item.concurrency*item.browsers.length,0);
          for(const state of running())shares.set(state,{...command,target:shareOf(plan,offset,count,threads.indexOf(state),total)});
        }
        const replies=(await Promise.all(running().map(state=>new Promise<(ToParent&{type:'control'})|undefined>(resolve=>{
          const id=++commands;
          const cancel=()=>state.thread.postMessage({type:'cancel',id});
          state.replies.set(id,reply=>{state.replies.delete(id);request.removeEventListener('abort',cancel);resolve(reply);});
          state.thread.postMessage({type:'control',id,execution,command:shares.get(state)??command});
          request.addEventListener('abort',cancel,{once:true});
        })))).filter(reply=>reply!==undefined);
        const observed={...replies[0]?.receipt.observed,...snapshot(execution)};
        const refused=replies.find(reply=>reply.receipt.status!=='applied');
        if(replies.length&&!refused)return {status:'applied',observed};
        const rejected=replies.every(reply=>reply.receipt.status==='rejected');
        return {status:rejected?'rejected':'partial',reason:refused?.receipt.reason??'Admission closed',observed};
      },
    });
  }
  function progress(){
    // Users begin together, once every thread has loaded.
    if(!started&&!aborting&&threads.length===count&&threads.every(state=>state.ready||state.gone)){
      try {run.verify?.();}
      catch(error){writeError??=error;abort();}
      if(threads.some(state=>state.gone))abort();
      if(!aborting){
        started=true;
        const atUnixMs=Date.now()+50;
        for(const state of threads)state.throughMs=atUnixMs;
        if(controls)plans.forEach((_,execution)=>register(execution));
        broadcast({type:'start',atUnixMs});
        timers.push(setInterval(flush,flushMs));
      }
    }
    for(const execution of registered)if(threads.every(state=>state.gone||state.pools[execution]?.finished)){
      registered.delete(execution);
      controls!.unregister(journeyActor(plans[execution],execution));
    }
    if(threads.length===count&&!running().length)finish();
  }
  // Counting flushes, not time, keeps a sleeping laptop or a busy parent from ending a run.
  function flush(){
    const live=running();
    if(live.some(state=>++state.silent>=60))fail('A worker stopped responding.');
    // Never write a second that a thread may still send samples for.
    const cutoff=Math.floor((Math.min(Date.now(),...live.map(state=>state.throughMs))-2000)/1000)*1000;
    if(cutoff>flushed){
      flushed=cutoff;
      host.writer.flushBefore(cutoff).catch(error=>{writeError??=error;abort();});
    }
  }
  function receive(state:State,message:ToParent){
    if(state.gone)return;
    state.silent=0;
    if(message.type==='ready')state.ready=message.controls;
    else if(message.type==='samples'){
      const saved:Promise<unknown>[]=[];
      for(const row of message.rows){
        saved.push(host.writer.add(row));
        if(host.output)saved.push(host.output(row));
        run.sample?.(row);
      }
      for(const outcome of message.outcomes)saved.push(host.record(outcome));
      for(const item of message.exchanges??[])host.exchange?.(item.sample,item.preview);
      state.pools=message.pools;
      state.throughMs=message.throughMs;
      const done=Promise.all(saved).then(()=>{
        if((message.rows.length||message.exchanges)&&!state.gone)state.thread.postMessage({type:'ack',batch:message.batch});
      },error=>{writeError??=error;abort();}).finally(()=>pending.delete(done));
      pending.add(done);
    }else if(message.type==='users'){
      state.active=message.active;
      state.failed=message.failed;
      run.onUsers?.(threads.reduce((n,item)=>n+item.active,0),threads.reduce((n,item)=>n+item.failed,0));
    }else if(message.type==='control'){
      state.pools[message.execution]=message.pool;
      state.replies.get(message.id)?.(message);
    }else if(message.type==='failed'){
      // Report what one core would: the failure of the lowest user slot.
      if(!failure||(message.execution-failure.execution||message.slot-failure.slot)<0)failure=message;
      if(message.drain)drain();
    }else if(message.type==='refused'){
      refused??=message;
      abort();
    }else if(message.type==='failures')run.onFailures?.(message.rows);
    else if(message.type==='warning'){
      // Every thread closes the same parts, so one warning is enough.
      if(!warned.has(message.message)){
        warned.add(message.message);
        (run.onWarning??(text=>process.emitWarning(text)))(message.message);
      }
    }else {
      totals.users+=message.users;
      totals.completed+=message.completed;
      totals.failed+=message.failed;
      totals.cancelled+=message.cancelled;
      totals.failedIterations+=message.failedIterations??0;
      leave(state);
      return;
    }
    progress();
  }
  const drain=()=>{
    if(draining)return;
    draining=true;
    broadcast({type:'drain'});
    timers.push(setTimeout(()=>{
      if(running().length)fail('A worker stopped responding.');
      for(const state of running())leave(state);
    },Math.min(2147483647,(run.settings.drainGraceMs??30000)+graceMs)));
  };
  try {
    const slots=new BigInt64Array(new SharedArrayBuffer(16*plans.length));
    for(let index=0;index<count;index++){
      const thread=spawn({bundle,partition:{index,count},runId:host.runId,options:run.settings,plugins:run.plugins??[],tolerated:run.tolerated,slots});
      const state:State={thread,gone:false,pools:[],throughMs:Date.now(),silent:0,active:0,failed:0,replies:new Map()};
      threads.push(state);
      thread.on('message',message=>{
        // A callback of the caller that throws must fail the run, not end this process.
        try {receive(state,message);}
        catch(error){writeError??=error;abort();}
      });
      // The exit that follows reports it. Without a listener the error would end this process.
      thread.on('error',()=>{});
      thread.on('exit',code=>{
        if(state.gone)return;
        fail('A worker stopped unexpectedly (code '+code+').');
        leave(state);
      });
    }
    host.signal.addEventListener('abort',abort,{once:true});
    run.drainSignal?.addEventListener('abort',drain,{once:true});
    if(host.signal.aborted)abort();
    if(run.drainSignal?.aborted)drain();
    await finished;
  } finally {
    for(const timer of timers)clearTimeout(timer);
    host.signal.removeEventListener('abort',abort);
    run.drainSignal?.removeEventListener('abort',drain);
    for(const state of threads)if(!state.gone)terminated.push(Promise.resolve(state.thread.terminate()));
    for(const execution of registered)controls!.unregister(journeyActor(plans[execution],execution));
    await Promise.all(terminated);
    await Promise.all(pending);
  }
  host.signal.throwIfAborted();
  if(writeError)throw writeError;
  if(crash)throw Error(crash);
  if(refused)throw Object.assign(Error(refused.message),{name:refused.name});
  if(failure)throw Object.assign(Error(failure.message),{name:failure.name});
  return totals;
}
