import {spawn,type ChildProcess} from 'node:child_process';
import {closeSync,openSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,readdir,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import type {LifecycleContext,LifecycleInstance,LifecycleModule} from '@maxoperf/miniperf-sdk';
import {durationMs,mapping} from '../../plan.js';
type Obj=Record<string,unknown>;
const xml=(value:string)=>value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
class Tsung implements LifecycleInstance {
  private child?:ChildProcess;private done=false;private code:number|null=null;private signalName:NodeJS.Signals|null=null;private failure?:Error;private drained=false;
  private binary='';private dir='';private file='';private args:string[]=[];
  constructor(private readonly config:Obj){}
  async prepare(context:LifecycleContext){
    const allowed=['executor','scenario','scenarioId','scenario-id','scenarioName','projectDir','artifactsDir','moduleSettings','captureErrorBodies','delay','start-at','concurrency','hold-for'];
    const extra=Object.keys(this.config).filter(k=>!allowed.includes(k));if(extra.length)throw new Error(`Unsupported tsung load options: ${extra.join(', ')}`);
    if(typeof this.config.scenarioId!=='string'||!this.config.scenarioId)throw new Error('tsung requires scenarioId');
    const settings=mapping(this.config.moduleSettings,'moduleSettings');if(Object.keys(settings).some(k=>!['path','dtd'].includes(k)))throw new Error('Unsupported tsung module option');
    const binary=settings.path??process.env.MINIPERF_TSUNG_PATH??'tsung';if(typeof binary!=='string'||!binary)throw new Error('Invalid tsung executable');this.binary=binary;
    const scenario=mapping(this.config.scenario,'scenario');if(Object.keys(scenario).some(k=>!['script','requests'].includes(k))||scenario.script!==undefined&&scenario.requests!==undefined)throw new Error('Unsupported tsung scenario fields');
    const root=resolve(typeof this.config.artifactsDir==='string'?this.config.artifactsDir:tmpdir());await mkdir(root,{recursive:true});this.dir=await mkdtemp(join(root,'tsung-'));const logs=join(this.dir,'logs');await mkdir(logs);
    if(scenario.script!==undefined){
      if(typeof scenario.script!=='string'||!scenario.script)throw new Error('Invalid tsung XML script');if(this.config.concurrency!==undefined||this.config['hold-for']!==undefined)throw new Error('Native tsung load overrides are unsupported');
      this.file=resolve(typeof this.config.projectDir==='string'?this.config.projectDir:process.cwd(),scenario.script);const source=await readFile(this.file,'utf8');const rootTag=/<tsung\b[^>]*>/i.exec(source)?.[0]??'';
      if(!/\bdumptraffic\s*=\s*["']protocol["']/i.test(rootTag)||!/\bbackend\s*=\s*["']text["']/i.test(rootTag))throw new Error('Native tsung XML must enable dumptraffic="protocol" and backend="text"');
    }else{
      if(!Array.isArray(scenario.requests)||!scenario.requests.length)throw new Error('tsung requires HTTP requests');const arrivals=this.config.concurrency;
      if(typeof arrivals!=='number'||!Number.isSafeInteger(arrivals)||arrivals<1||arrivals>10000)throw new Error('tsung concurrency requires a positive whole number of user arrivals per second');
      if(this.config['hold-for']===undefined)throw new Error('tsung requires hold-for');const duration=durationMs(this.config['hold-for']);if(duration<=0||duration%1000!==0)throw new Error('tsung hold-for must be positive whole seconds');
      const urls=scenario.requests.map(value=>{const item=typeof value==='string'?{url:value}:mapping(value,'request');if(typeof item.url!=='string')throw new Error('tsung request requires URL');if(item.method!==undefined&&(typeof item.method!=='string'||item.method.toUpperCase()!=='GET'))throw new Error('Generated tsung requests support GET only');if(Object.keys(item).some(k=>!['url','method'].includes(k)))throw new Error('Unsupported tsung request fields');const url=new URL(item.url);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash||url.href.includes(';'))throw new Error('Invalid tsung URL');return url;});
      if(urls.some(url=>url.origin!==urls[0].origin))throw new Error('Generated tsung requests require a single origin');
      const target=urls[0];const port=target.port|| (target.protocol==='https:'?'443':'80');const dtd=settings.dtd??process.env.MINIPERF_TSUNG_DTD??'/usr/share/tsung/tsung-1.0.dtd';if(typeof dtd!=='string'||!dtd)throw new Error('Invalid tsung DTD');
      const requests=urls.map(url=>`<request><http url="${xml(url.pathname+url.search)}" method="GET" version="1.1"/></request>`).join('');
      const text=`<?xml version="1.0"?><!DOCTYPE tsung SYSTEM "${xml(dtd)}"><tsung loglevel="notice" version="1.0" dumptraffic="protocol" backend="text"><clients><client host="localhost" use_controller_vm="true"/></clients><servers><server host="${xml(target.hostname)}" port="${port}" type="${target.protocol==='https:'?'ssl':'tcp'}"/></servers><load><arrivalphase phase="1" duration="${duration/1000}" unit="second"><users interarrival="${1/arrivals}" unit="second"/></arrivalphase></load><sessions><session name="miniperf" probability="100" type="ts_http">${requests}</session></sessions></tsung>`;
      this.file=join(this.dir,'generated.xml');await writeFile(this.file,text,{mode:0o600});
    }
    this.args=['-n','-i',randomBytes(4).toString('hex'),'-f',this.file,'-l',logs,'start'];
    if(this.config.captureErrorBodies===true)await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'tsung',message:'Tsung protocol dump has no captured failed-exchange bodies'});
  }
  async startup(context:LifecycleContext){if(context.signal.aborted)throw context.signal.reason??new Error('Run aborted');const out=openSync(join(this.dir,'stdout.log'),'w',0o600),err=openSync(join(this.dir,'stderr.log'),'w',0o600);try{this.child=spawn(this.binary,this.args,{cwd:this.dir,env:{...process.env,HOME:this.dir},stdio:['ignore',out,err],detached:process.platform!=='win32'});this.child.once('error',e=>{this.failure=e;});this.child.once('close',(code,signal)=>{this.code=code;this.signalName=signal;this.done=true;});}finally{closeSync(out);closeSync(err);}}
  async check(context:LifecycleContext){
    if(!this.done)return false;if(this.failure)throw new Error(`Failed to start tsung: ${this.failure.message}`);
    if(!this.drained){this.drained=true;const root=join(this.dir,'logs');const dirs=(await readdir(root,{withFileTypes:true})).filter(x=>x.isDirectory()).map(x=>x.name);if(dirs.length!==1){if(this.code===0)throw new Error(`Expected one tsung log directory, found ${dirs.length}`);}else{
      const parent=join(root,dirs[0]), files=(await readdir(parent)).filter(x=>x.endsWith('.dump'));let count=0;
      for(const name of files){const path=join(parent,name);if((await stat(path)).size>64*1024*1024)throw new Error('tsung protocol dump exceeds 64 MiB limit');const text=await readFile(path,'utf8');if(text&&!text.endsWith('\n'))throw new Error('Incomplete tsung protocol record');
        for(const line of text.split('\n')){if(!line||line.startsWith('#'))continue;const fields=line.split(';');if(fields.length!==13)throw new Error('Invalid tsung protocol record');const timestamp=Math.floor(Number(fields[0])*1000),elapsed=Number(fields[8]),status=Number(fields[6]),bytes=Number(fields[7]);if(!Number.isFinite(timestamp)||!Number.isFinite(elapsed)||elapsed<0||!Number.isFinite(bytes)||!Number.isInteger(status)||status<100||status>599)throw new Error('Invalid tsung protocol values');const failure=status>=400;const unclassified=Boolean(fields[10]||fields[11]);const base={timestamp,timestampMs:timestamp,scenarioId:this.config.scenarioId,...(typeof this.config.scenarioName==='string'&&{scenarioRef:this.config.scenarioName}),executor:'tsung',label:fields[4]+fields[5],sampleKind:'request',elapsedMs:elapsed,bytes,evidenceAvailability:'unavailable'};
          await context.emit(unclassified?{...base,kind:'replay-unclassified',failureObserved:true,outcomeAvailability:'unavailable'}:{...base,kind:'observation',outcome:failure?'failed_error_code':'passed',...(failure?{error:{code:String(status),message:`HTTP ${status}`}}:{})});count++;
        }
      }if(!count&&this.code===0)throw new Error('tsung completed without protocol records');
    }}
    if(this.code!==0)throw new Error(`tsung exited ${this.code??`on ${this.signalName}`}; see ${this.dir}`);return true;
  }
  async postProcess(context:LifecycleContext){if(this.done&&!this.drained&&!context.signal.aborted)await this.check(context);}
  async shutdown(){if(!this.child||this.done||!this.child.pid)return;const child=this.child;try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGTERM');else child.kill('SIGTERM');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}await new Promise<void>(resolve=>{if(this.done)return resolve();const timer=setTimeout(()=>{try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGKILL');else child.kill('SIGKILL');}catch{}},3000);child.once('close',()=>{clearTimeout(timer);resolve();});});}
}
export const tsungExecutor:LifecycleModule={create(config){return new Tsung(mapping(config,'tsung execution'));}};
