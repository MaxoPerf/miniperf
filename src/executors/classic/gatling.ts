import {spawn,type ChildProcess} from 'node:child_process';
import {closeSync,openSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,readdir,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join,relative,resolve,sep} from 'node:path';
import type {LifecycleContext,LifecycleInstance,LifecycleModule} from '@maxoperf/miniperf-sdk';
import {mapping} from '../../plan.js';
import {parseGatlingBinary} from './gatling-log.js';
type Obj=Record<string,unknown>;
class Gatling implements LifecycleInstance {
  private child?:ChildProcess; private done=false;private code:number|null=null;private signalName:NodeJS.Signals|null=null;private childError?:Error;private drained=false;
  private project='';private dir='';private binary='';private className='';private env:NodeJS.ProcessEnv={};private repository?:string;
  constructor(private readonly config:Obj){}
  async prepare(context:LifecycleContext){
    const accepted=['executor','scenario','scenarioId','scenario-id','scenarioName','projectDir','artifactsDir','moduleSettings','captureErrorBodies','delay','start-at'];
    const unknown=Object.keys(this.config).filter(k=>!accepted.includes(k));if(unknown.length)throw new Error(`Unsupported native Gatling load options: ${unknown.join(', ')}`);
    if(typeof this.config.scenarioId!=='string'||!this.config.scenarioId)throw new Error('Gatling requires scenarioId');
    const scenario=mapping(this.config.scenario,'scenario');if(Object.keys(scenario).some(k=>k!=='script')||typeof scenario.script!=='string'||!scenario.script.endsWith('.java'))throw new Error('Gatling requires a native Java simulation source; generated, Scala and JAR modes are unavailable');
    this.project=resolve(typeof this.config.projectDir==='string'?this.config.projectDir:process.cwd());const source=resolve(this.project,scenario.script);const rel=relative(join(this.project,'src/test/java'),source);
    if(rel==='..'||rel.startsWith(`..${sep}`)||rel.startsWith(sep))throw new Error('Gatling Java simulation must reside in src/test/java');
    const contents=await readFile(source,'utf8');const name=basename(source,'.java');if(!/^[A-Za-z_$][\w$]*$/.test(name))throw new Error('Invalid simulation class');const pkg=/^\s*package\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*;/m.exec(contents)?.[1];this.className=pkg?`${pkg}.${name}`:name;
    const settings=mapping(this.config.moduleSettings,'moduleSettings');if(Object.keys(settings).some(k=>!['path','java-home','maven-repository'].includes(k)))throw new Error('Unsupported Gatling module option');
    const binary=settings.path??process.env.MINIPERF_GATLING_PATH??join(this.project,'mvnw');if(typeof binary!=='string'||!binary)throw new Error('Invalid Gatling Maven launcher');this.binary=binary;
    const java=settings['java-home']??process.env.MINIPERF_GATLING_JAVA_HOME;const repo=settings['maven-repository']??process.env.MINIPERF_GATLING_MAVEN_REPOSITORY;
    if(java!==undefined&&typeof java!=='string'||repo!==undefined&&typeof repo!=='string')throw new Error('Invalid Gatling Java or Maven path');
    this.repository=repo as string|undefined;this.env={...process.env,...(java?{JAVA_HOME:java as string}:{}),...(repo?{REPO_HOME:repo as string}:{})};
    const root=resolve(typeof this.config.artifactsDir==='string'?this.config.artifactsDir:tmpdir());await mkdir(root,{recursive:true});this.dir=await mkdtemp(join(root,'gatling-'));
    if(this.config.captureErrorBodies===true)await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'gatling',message:'Gatling native result logs do not contain failed-exchange bodies'});
  }
  async startup(context:LifecycleContext){
    if(context.signal.aborted)throw context.signal.reason??new Error('Run aborted');
    const out=openSync(join(this.dir,'stdout.log'),'w',0o600),err=openSync(join(this.dir,'stderr.log'),'w',0o600);
    try{this.child=spawn(this.binary,['-o',...(this.repository?[`-Dmaven.repo.local=${this.repository}`]:[]),'gatling:test',`-Dgatling.simulationClass=${this.className}`,`-Dgatling.resultsFolder=${join(this.dir,'results')}`,'-Dgatling.noReports=true'],{cwd:this.project,env:this.env,stdio:['ignore',out,err],detached:process.platform!=='win32'});this.child.once('error',e=>{this.childError=e;});this.child.once('close',(code,signal)=>{this.code=code;this.signalName=signal;this.done=true;});}
    finally{closeSync(out);closeSync(err);}
  }
  async check(context:LifecycleContext){
    if(!this.done)return false;if(this.childError)throw new Error(`Failed to start Gatling: ${this.childError.message}`);
    if(!this.drained){this.drained=true;const root=join(this.dir,'results');let children:string[]=[];try{children=(await readdir(root,{withFileTypes:true})).filter(entry=>entry.isDirectory()).map(entry=>entry.name);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
      const logs:string[]=[];for(const child of children){const path=join(root,child,'simulation.log');try{if((await stat(path)).isFile())logs.push(path);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
      if(logs.length!==1){if(this.code===0)throw new Error(`Expected one Gatling simulation log, found ${logs.length}`);}
      else {const size=(await stat(logs[0])).size;if(size>64*1024*1024)throw new Error('Gatling log exceeds 64 MiB limit');const rows=parseGatlingBinary(await readFile(logs[0]));
        if(!rows.length)await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'gatling',message:'Gatling completed without request observations'});
        for(const row of rows){const base={timestamp:row.timestampMs,timestampMs:row.timestampMs,scenarioId:this.config.scenarioId,...(typeof this.config.scenarioName==='string'&&{scenarioRef:this.config.scenarioName}),executor:'gatling',label:row.label,sampleKind:'request',elapsedMs:row.elapsedMs,evidenceAvailability:'unavailable',groups:row.groups};
          await context.emit(row.passed?{...base,kind:'observation',outcome:'passed'}:{...base,kind:'replay-unclassified',failureObserved:true,outcomeAvailability:'unavailable',error:{code:'',message:row.message}});
        }
      }
    }
    if(this.code!==0)throw new Error(`Gatling exited ${this.code??`on ${this.signalName}`}; see ${this.dir}`);return true;
  }
  async postProcess(context:LifecycleContext){if(this.done&&!this.drained&&!context.signal.aborted)await this.check(context);}
  async shutdown(){if(!this.child||this.done||!this.child.pid)return;const child=this.child;try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGTERM');else child.kill('SIGTERM');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}await new Promise<void>(resolve=>{if(this.done)return resolve();const timer=setTimeout(()=>{try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGKILL');else child.kill('SIGKILL');}catch{}},3000);child.once('close',()=>{clearTimeout(timer);resolve();});});}
}
export const gatlingExecutor:LifecycleModule={create(config){return new Gatling(mapping(config,'Gatling execution'));}};
