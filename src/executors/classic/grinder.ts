import {masksItsFiles} from '../load/mask-files.js';
import { setTimeout } from 'node:timers/promises';
import {spawn,type ChildProcess} from 'node:child_process';
import {closeSync,openSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,readdir,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve,delimiter} from 'node:path';
import type {LifecycleContext,LifecycleInstance,LifecycleModule} from '@maxoperf/miniperf-sdk';
import {grinderSamples} from '../import-grinder.js';
import {mapping} from '../../plan.js';
import {ensureEngine,ensureJava8} from '../../installers/runtimes.js';
type Obj=Record<string,unknown>;
const pos=(value:unknown,fallback:number,name:string)=>{const n=value??fallback;if(typeof n!=='number'||!Number.isSafeInteger(n)||n<1||n>1000000)throw new Error(`${name} must be a positive integer`);return n;};
class Grinder implements LifecycleInstance {
  private child?:ChildProcess;private done=false;private code:number|null=null;private signalName:NodeJS.Signals|null=null;private failure?:Error;private drained=false;
  private dir='';private project='';private java='';private home='';private properties='';
  constructor(private readonly config:Obj){}
  async prepare(context:LifecycleContext){
    const allowed=['executor','scenario','scenarioId','scenario-id','scenarioName','projectDir','artifactsDir','moduleSettings','captureErrorBodies','delay','start-at','concurrency','iterations','processes'];const extra=Object.keys(this.config).filter(k=>!allowed.includes(k));if(extra.length)throw new Error(`Unsupported grinder options: ${extra.join(', ')}`);
    if(typeof this.config.scenarioId!=='string'||!this.config.scenarioId)throw new Error('grinder requires scenarioId');const scenario=mapping(this.config.scenario,'scenario');
    if(typeof scenario.script!=='string'||!scenario.script.endsWith('.py')||Object.keys(scenario).some(k=>k!=='script'))throw new Error('grinder requires a native Jython script');
    this.project=resolve(typeof this.config.projectDir==='string'?this.config.projectDir:process.cwd());const script=resolve(this.project,scenario.script);if(/[\r\n]/.test(script)||(await stat(script)).isFile()===false)throw new Error('Invalid grinder script path');
    const settings=mapping(this.config.moduleSettings,'moduleSettings');if(Object.keys(settings).some(k=>!['java-path','home'].includes(k)))throw new Error('Unsupported grinder module option');
    const given=(value:unknown,name:string)=>{if(value!==undefined&&(typeof value!=='string'||!value))throw new Error(`Invalid grinder ${name}`);return value as string|undefined;};
    let java=given(settings['java-path']??process.env.MINIPERF_GRINDER_JAVA,'java-path'),home=given(settings.home??process.env.MINIPERF_GRINDER_HOME,'home');
    // Without settings, Java 8 (on PATH, or the pinned one) and the pinned Grinder come from the MiniPerf cache.
    if(!java)java=await ensureJava8({signal:context.signal});
    if(!home)home=await ensureEngine('grinder',{signal:context.signal});
    this.java=resolve(java);this.home=resolve(home);
    if(!(await stat(join(this.home,'lib','grinder.jar'))).isFile())throw new Error('Invalid grinder distribution');
    const root=resolve(typeof this.config.artifactsDir==='string'?this.config.artifactsDir:tmpdir());await mkdir(root,{recursive:true});this.dir=await mkdtemp(join(root,'grinder-'));
    if(/[\r\n]/.test(this.dir))throw new Error('Invalid grinder artifact path');this.properties=join(this.dir,'grinder.properties');const prop=(s:string)=>s.replace(/\\/g,'\\\\').replace(/([:=])/g,'\\$1');
    await writeFile(this.properties,`grinder.script=${prop(script)}\ngrinder.useConsole=false\ngrinder.processes=${pos(this.config.processes,1,'processes')}\ngrinder.threads=${pos(this.config.concurrency,1,'concurrency')}\ngrinder.runs=${pos(this.config.iterations,1,'iterations')}\ngrinder.logDirectory=${prop(this.dir)}\n`,{mode:0o600});
    if(this.config.captureErrorBodies===true)await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'grinder',message:'Grinder data logs do not contain failed-exchange bodies'});
  }
  async startup(context:LifecycleContext){if(context.signal.aborted)throw context.signal.reason??new Error('Run aborted');const out=openSync(join(this.dir,'stdout.log'),'w',0o600),err=openSync(join(this.dir,'stderr.log'),'w',0o600);try{this.child=spawn(this.java,['-cp',join(this.home,'lib','*'),'net.grinder.Grinder',this.properties],{cwd:this.project,env:{...process.env,PATH:[dirname(this.java),process.env.PATH??''].join(delimiter)},stdio:['ignore',out,err],detached:process.platform!=='win32'});this.child.once('error',e=>{this.failure=e;});this.child.once('close',(code,signal)=>{this.code=code;this.signalName=signal;this.done=true;});}finally{closeSync(out);closeSync(err);}}
  async check(context:LifecycleContext){
    if(!this.done)return false;if(this.failure)throw new Error(`Failed to start grinder: ${this.failure.message}`);
    if(!this.drained){this.drained=true;const files=(await readdir(this.dir)).filter(n=>n.endsWith('-data.log'));let count=0;
      for(const name of files){
        const names=new Map<number,string>();
        const workerLog=join(this.dir,name.slice(0,-'-data.log'.length)+'.log');
        try{
          if((await stat(workerLog)).size>64*1024*1024)throw new Error('grinder worker log exceeds 64 MiB limit');
          const log=await readFile(workerLog,'utf8');
          for(const line of log.split('\n')){
            const match=/^\s*Test\s+(\d+)\s+.*?"([^"]+)"\s*$/.exec(line);
            if(match)names.set(Number(match[1]),match[2]);
          }
        }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
        const path=join(this.dir,name);
        if((await stat(path)).size>64*1024*1024)throw new Error('grinder data exceeds 64 MiB limit');
        const ref=typeof this.config.scenarioName==='string'?this.config.scenarioName:undefined;
        for(const sample of grinderSamples(await readFile(path),this.config.scenarioId as string,ref,names)){
          context.signal.throwIfAborted();
          await context.emit(sample);
          count++;
        }
      }if(!count&&this.code===0)throw new Error('grinder completed without instrumented test data; worker may have failed');
    }
    if(this.code!==0)throw new Error(`grinder exited ${this.code??`on ${this.signalName}`}; see ${this.dir}`);return true;
  }
  async postProcess(context:LifecycleContext){
    if(!this.done||this.drained)return;
    if(!context.signal.aborted){await this.check(context);return;}
    // An interrupted run still reports the tests Grinder logged. The stop itself already decides
    // the verdict, so the killed process is not a second failure.
    await this.check({...context,signal:AbortSignal.timeout(10_000)}).catch(error=>context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'grinder',message:`Interrupted grinder results: ${(error as Error).message}`}));
  }
  async shutdown(){
    const child=this.child,pid=child?.pid;if(!child||this.done||!pid)return;
    const posix=process.platform!=='win32';
    const signal=(name:NodeJS.Signals|0)=>{try{if(posix)process.kill(-pid,name);else child.kill(name);return true;}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;return false;}};
    // Stopping only the agent closes each worker's stdin, so workers finish and flush their data logs.
    // Signalling the whole group at once would kill them with the results still buffered.
    child.kill('SIGTERM');
    for(let waited=0;waited<3000&&(!this.done||(posix&&signal(0)));waited+=50)await setTimeout(50);
    if(!this.done||(posix&&signal(0)))signal('SIGKILL');
    if(!this.done)await new Promise<void>(resolve=>child.once('close',()=>resolve()));
  }
}
export const grinderExecutor:LifecycleModule={create(config){const engine=new Grinder(mapping(config,'grinder execution'));return masksItsFiles(engine,()=>engine['dir']);}};
