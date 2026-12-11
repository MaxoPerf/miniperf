import {spawn,type ChildProcess} from 'node:child_process';
import {closeSync,openSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,readdir,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve,delimiter} from 'node:path';
import type {LifecycleContext,LifecycleInstance,LifecycleModule} from '@maxoperf/miniperf-sdk';
import {mapping} from '../../plan.js';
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
    const java=settings['java-path']??process.env.MINIPERF_GRINDER_JAVA,home=settings.home??process.env.MINIPERF_GRINDER_HOME;if(typeof java!=='string'||!java||typeof home!=='string'||!home)throw new Error('grinder requires Java 8 and grinder distribution paths');this.java=resolve(java);this.home=resolve(home);
    if(!(await stat(join(this.home,'lib','grinder.jar'))).isFile())throw new Error('Invalid grinder distribution');
    const root=resolve(typeof this.config.artifactsDir==='string'?this.config.artifactsDir:tmpdir());await mkdir(root,{recursive:true});this.dir=await mkdtemp(join(root,'grinder-'));
    if(/[\r\n]/.test(this.dir))throw new Error('Invalid grinder artifact path');this.properties=join(this.dir,'grinder.properties');const prop=(s:string)=>s.replace(/\\/g,'\\\\').replace(/([:=])/g,'\\$1');
    await writeFile(this.properties,`grinder.script=${prop(script)}\ngrinder.useConsole=false\ngrinder.processes=${pos(this.config.processes,1,'processes')}\ngrinder.threads=${pos(this.config.concurrency,1,'concurrency')}\ngrinder.runs=${pos(this.config.iterations,1,'iterations')}\ngrinder.logDirectory=${prop(this.dir)}\n`,{mode:0o600});
    if(this.config.captureErrorBodies===true)await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'grinder',message:'Grinder data logs do not contain failed-exchange bodies or HTTP status'});
  }
  async startup(context:LifecycleContext){if(context.signal.aborted)throw context.signal.reason??new Error('Run aborted');const out=openSync(join(this.dir,'stdout.log'),'w',0o600),err=openSync(join(this.dir,'stderr.log'),'w',0o600);try{this.child=spawn(this.java,['-cp',join(this.home,'lib','*'),'net.grinder.Grinder',this.properties],{cwd:this.project,env:{...process.env,PATH:[dirname(this.java),process.env.PATH??''].join(delimiter)},stdio:['ignore',out,err],detached:process.platform!=='win32'});this.child.once('error',e=>{this.failure=e;});this.child.once('close',(code,signal)=>{this.code=code;this.signalName=signal;this.done=true;});}finally{closeSync(out);closeSync(err);}}
  async check(context:LifecycleContext){
    if(!this.done)return false;if(this.failure)throw new Error(`Failed to start grinder: ${this.failure.message}`);
    if(!this.drained){this.drained=true;const files=(await readdir(this.dir)).filter(n=>n.endsWith('-data.log'));let count=0;
      for(const name of files){const names=new Map<number,string>();const workerLog=join(this.dir,name.slice(0,-'-data.log'.length)+'.log');try{if((await stat(workerLog)).size>64*1024*1024)throw new Error('grinder worker log exceeds 64 MiB limit');const log=await readFile(workerLog,'utf8');for(const line of log.split('\n')){const match=/^\s*Test\s+(\d+)\s+.*?"([^"]+)"\s*$/.exec(line);if(match)names.set(Number(match[1]),match[2]);}}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}const path=join(this.dir,name);if((await stat(path)).size>64*1024*1024)throw new Error('grinder data exceeds 64 MiB limit');const text=await readFile(path,'utf8');if(text&&!text.endsWith('\n'))throw new Error('Incomplete grinder data row');const lines=text.split('\n').filter(Boolean);const header=(lines.shift()??'').split(',').map(s=>s.trim());const required=['Test','Start time (ms since Epoch)','Test time','Errors'];if(required.some(k=>!header.includes(k)))throw new Error('Invalid grinder data header');
        for(const line of lines){const fields=line.split(',').map(s=>s.trim());if(fields.length!==header.length)throw new Error('Invalid grinder data row');const row=Object.fromEntries(header.map((k,i)=>[k,fields[i]]));const timestamp=Number(row['Start time (ms since Epoch)']),elapsed=Number(row['Test time']),errors=Number(row.Errors),number=Number(row.Test);if(!Number.isSafeInteger(timestamp)||timestamp<0||!Number.isFinite(elapsed)||elapsed<0||!Number.isSafeInteger(errors)||errors<0||!Number.isSafeInteger(number)||number<0)throw new Error('Invalid grinder data values');const base={timestamp,timestampMs:timestamp,scenarioId:this.config.scenarioId,...(typeof this.config.scenarioName==='string'&&{scenarioRef:this.config.scenarioName}),executor:'grinder',label:names.get(number)??`Test ${number}`,labelAvailability:names.has(number)?'available':'unavailable',sampleKind:'transaction',elapsedMs:elapsed,evidenceAvailability:'unavailable'};
          await context.emit(errors?{...base,kind:'replay-unclassified',failureObserved:true,outcomeAvailability:'unavailable'}:{...base,kind:'observation',outcome:'passed'});count++;
        }
      }if(!count&&this.code===0)throw new Error('grinder completed without instrumented test data; worker may have failed');
    }
    if(this.code!==0)throw new Error(`grinder exited ${this.code??`on ${this.signalName}`}; see ${this.dir}`);return true;
  }
  async postProcess(context:LifecycleContext){if(this.done&&!this.drained&&!context.signal.aborted)await this.check(context);}
  async shutdown(){if(!this.child||this.done||!this.child.pid)return;const child=this.child;try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGTERM');else child.kill('SIGTERM');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}await new Promise<void>(resolve=>{if(this.done)return resolve();const timer=setTimeout(()=>{try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGKILL');else child.kill('SIGKILL');}catch{}},3000);child.once('close',()=>{clearTimeout(timer);resolve();});});}
}
export const grinderExecutor:LifecycleModule={create(config){return new Grinder(mapping(config,'grinder execution'));}};
