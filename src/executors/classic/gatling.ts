import {spawn,type ChildProcess} from 'node:child_process';
import {closeSync,existsSync,openSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,relative,resolve,sep} from 'node:path';
import type {LifecycleContext,LifecycleInstance,LifecycleModule} from '@maxoperf/miniperf-sdk';
import {mapping} from '../../plan.js';
import {generateGatlingSimulation,generatedFailure,gatlingPom} from './gatling-generated.js';
import {parseGatlingBinary} from './gatling-log.js';
type Obj=Record<string,unknown>;
class Gatling implements LifecycleInstance {
  private child?:ChildProcess; private done=false;private code:number|null=null;private signalName:NodeJS.Signals|null=null;private childError?:Error;private drained=false;
  private project='';private dir='';private binary='';private className='';private env:NodeJS.ProcessEnv={};private repository?:string;
  constructor(private readonly config:Obj){}
  private generatedProject?:string;
  async prepare(context: LifecycleContext) {
    if (typeof this.config.scenarioId !== 'string' || !this.config.scenarioId) throw new Error('Gatling requires scenarioId');
    const scenario = mapping(this.config.scenario, 'scenario');
    const generated = scenario.script === undefined;
    const accepted = ['executor','scenario','scenarioId','scenario-id','scenario-ref','scenarioName','projectDir','artifactsDir','moduleSettings','captureErrorBodies','delay','start-at'];
    if (generated) accepted.push('concurrency','iterations','ramp-up','hold-for','throughput');
    const unknown = Object.keys(this.config).filter(key => !accepted.includes(key));
    if (unknown.length) throw new Error(`Unsupported native Gatling load options: ${unknown.join(', ')}`);

    const project = resolve(typeof this.config.projectDir === 'string' ? this.config.projectDir : process.cwd());
    let generatedSource: string | undefined;
    if (generated) {
      generatedSource = generateGatlingSimulation(scenario, this.config);
      this.className = 'MiniperfSimulation';
    } else {
      if (Object.keys(scenario).some(key => key !== 'script') || typeof scenario.script !== 'string' || !scenario.script.endsWith('.java'))
        throw new Error('Gatling script mode requires a native Java simulation source');
      const source = resolve(project, scenario.script);
      const rel = relative(join(project,'src/test/java'), source);
      if (rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith(sep))
        throw new Error('Gatling Java simulation must reside in src/test/java');
      const name = basename(source, '.java');
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) throw new Error('Invalid simulation class');
      const contents = await readFile(source, 'utf8');
      const pkg = /^\s*package\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*;/m.exec(contents)?.[1];
      this.className = pkg ? `${pkg}.${name}` : name;
    }

    const settings = mapping(this.config.moduleSettings, 'moduleSettings');
    if (Object.keys(settings).some(key => !['path','java-home','maven-repository'].includes(key)))
      throw new Error('Unsupported Gatling module option');
    const wrapper = join(project, 'mvnw');
    const binary = settings.path ?? process.env.MINIPERF_GATLING_PATH ?? (generated && !existsSync(wrapper) ? 'mvn' : wrapper);
    if (typeof binary !== 'string' || !binary) throw new Error('Invalid Gatling Maven launcher');
    this.binary = generated && /[\\/]/.test(binary) ? resolve(project, binary) : binary;
    const java = settings['java-home'] ?? process.env.MINIPERF_GATLING_JAVA_HOME;
    const repo = settings['maven-repository'] ?? process.env.MINIPERF_GATLING_MAVEN_REPOSITORY;
    if ((java !== undefined && typeof java !== 'string') || (repo !== undefined && typeof repo !== 'string'))
      throw new Error('Invalid Gatling Java or Maven path');
    this.repository = repo ? resolve(project, repo) : undefined;
    this.env = {...process.env, ...(java && {JAVA_HOME:resolve(project, java)}), ...(this.repository && {REPO_HOME:this.repository})};
    const root = resolve(typeof this.config.artifactsDir === 'string' ? this.config.artifactsDir : tmpdir());
    await mkdir(root, {recursive:true});
    this.dir = await mkdtemp(join(root, 'gatling-'));
    this.project = project;
    if (generatedSource !== undefined) {
      this.generatedProject = await mkdtemp(join(tmpdir(), 'miniperf-gatling-'));
      const javaDir = join(this.generatedProject, 'src/test/java');
      const resources = join(this.generatedProject, 'src/test/resources');
      await mkdir(javaDir, {recursive:true});
      await mkdir(resources);
      await writeFile(join(this.generatedProject,'pom.xml'), gatlingPom, {mode:0o600});
      await writeFile(join(resources,'gatling.conf'), 'gatling.data.enableAnalytics = false\n', {mode:0o600});
      await writeFile(join(javaDir,'MiniperfSimulation.java'), generatedSource, {mode:0o600});
      // The bundled wrapper reads .mvn/local-settings.xml relative to its working directory.
      // -f always directs Maven to the private POM and its own target directory.
      this.project = basename(this.binary) === 'mvnw' && this.binary.includes(sep) ? dirname(this.binary) : this.generatedProject;
    }
    if (this.config.captureErrorBodies === true)
      await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'gatling',message:'Gatling native result logs do not contain failed-exchange bodies'});
  }
  async startup(context: LifecycleContext) {
    if (context.signal.aborted) throw context.signal.reason ?? new Error('Run aborted');
    const args = ['-o', ...(this.generatedProject ? ['-f', join(this.generatedProject,'pom.xml')] : []),
      ...(this.repository ? [`-Dmaven.repo.local=${this.repository}`] : []), 'gatling:test',
      `-Dgatling.simulationClass=${this.className}`, `-Dgatling.resultsFolder=${join(this.dir,'results')}`, '-Dgatling.noReports=true'];
    const out = openSync(join(this.dir,'stdout.log'), 'w', 0o600);
    try {
      const err = openSync(join(this.dir,'stderr.log'), 'w', 0o600);
      try {
        this.child = spawn(this.binary, args, {cwd:this.project, env:this.env, stdio:['ignore',out,err], detached:process.platform !== 'win32'});
        this.child.once('error', error => { this.childError = error; });
        this.child.once('close', (code,signal) => { this.code = code; this.signalName = signal; this.done = true; });
      } finally { closeSync(err); }
    } finally { closeSync(out); }
  }
  async check(context:LifecycleContext){
    if(!this.done)return false;if(this.childError)throw new Error(`Failed to start Gatling: ${this.childError.message}`);
    if(!this.drained){this.drained=true;const root=join(this.dir,'results');let children:string[]=[];try{children=(await readdir(root,{withFileTypes:true})).filter(entry=>entry.isDirectory()).map(entry=>entry.name);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
      const logs:string[]=[];for(const child of children){const path=join(root,child,'simulation.log');try{if((await stat(path)).isFile())logs.push(path);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
      if(logs.length!==1){if(this.code===0)throw new Error(`Expected one Gatling simulation log, found ${logs.length}`);}
      else {const size=(await stat(logs[0])).size;if(size>64*1024*1024)throw new Error('Gatling log exceeds 64 MiB limit');const rows=parseGatlingBinary(await readFile(logs[0]));
        if(!rows.length&&this.generatedProject)throw new Error('Generated Gatling simulation produced no request measurements');
        if(!rows.length)await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'gatling',message:'Gatling completed without request observations'});
        for(const row of rows){const base={timestamp:row.timestampMs,timestampMs:row.timestampMs,scenarioId:this.config.scenarioId,...(typeof this.config.scenarioName==='string'&&{scenarioRef:this.config.scenarioName}),executor:'gatling',label:row.label,sampleKind:this.generatedProject?'transaction':'request',elapsedMs:row.elapsedMs,evidenceAvailability:'unavailable',groups:row.groups};
          const failure = this.generatedProject && !row.passed ? generatedFailure(row.message) : undefined;
          if(row.passed) await context.emit({...base,kind:'observation',outcome:'passed'});
          else if(failure) await context.emit({...base,kind:'observation',...failure});
          else await context.emit({...base,kind:'replay-unclassified',failureObserved:true,outcomeAvailability:'unavailable',error:{code:'',message:row.message}});
        }
      }
    }
    if(this.code!==0)throw new Error(`Gatling exited ${this.code??`on ${this.signalName}`}; see ${this.dir}`);return true;
  }
  async postProcess(context:LifecycleContext){
    try{if(this.done&&!this.drained&&!context.signal.aborted)await this.check(context);}
    finally{if(this.generatedProject)await rm(this.generatedProject,{recursive:true,force:true});}
  }
  async shutdown(){if(!this.child||this.done||!this.child.pid)return;const child=this.child;try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGTERM');else child.kill('SIGTERM');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}await new Promise<void>(resolve=>{if(this.done)return resolve();const timer=setTimeout(()=>{try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGKILL');else child.kill('SIGKILL');}catch{}},3000);child.once('close',()=>{clearTimeout(timer);resolve();});});}
}
export const gatlingExecutor:LifecycleModule={create(config){return new Gatling(mapping(config,'Gatling execution'));}};
