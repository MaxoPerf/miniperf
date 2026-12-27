import {masksItsFiles} from '../load/mask-files.js';
import {gatlingGroups, type GatlingGroups} from './gatling-groups.js';
import {ensureRuntime,managedMaven} from '../../installers/runtimes.js';
import {downloadsDisabled} from '../../native-tools.js';
import {spawn,type ChildProcess} from 'node:child_process';
import {closeSync,constants,existsSync,openSync,writeFileSync} from 'node:fs';
import {mkdir,mkdtemp,open,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,relative,resolve,sep} from 'node:path';
import type {LifecycleContext,LifecycleInstance,LifecycleModule} from '@maxoperf/miniperf-sdk';
import {mapping} from '../../plan.js';
import {generateGatlingSimulation,koFailure,gatlingPom} from './gatling-generated.js';
import {stageGatlingFeeders} from './gatling-feeders.js';
import {legacyArgs,parseGatling395} from './gatling-legacy.js';
import {stageJars,nativeInputFailure,nativeInputPom,selectedSimulation} from './gatling-classpath.js';
import {GatlingEvidence,stageKoLogging} from './gatling-evidence.js';
import {portableGatling,stagePortableGatling,emitPortableGatling,type GatlingBudget} from './gatling-portable.js';
import {GatlingTextLog,gatlingBinaryReader,type GatlingRequest} from './gatling-log.js';
import {platformResults} from '../../result-profile.js';
type Obj=Record<string,unknown>;
class Gatling implements LifecycleInstance {
  private child?:ChildProcess; private done=false;private code:number|null=null;private signalName:NodeJS.Signals|null=null;private childError?:Error;private drained=false;
  private project='';private dir='';private binary='';private className='';private env:NodeJS.ProcessEnv={};private repository?:string;
  constructor(private readonly config:Obj){}
  private stagedProject?:string;
  private generated = false;
  private groups?: GatlingGroups;
  private budget?:GatlingBudget;
  private legacy?:string[];
  private evidence?: GatlingEvidence;
  private bufferSize?:number;
  private interrupted=false;
  private maven?:string[];private online=false;
  private liveRows=0;private offset=0;private livePath?:string;private nextRead=0;
  private textReader?:GatlingTextLog;private binaryReader?:ReturnType<typeof gatlingBinaryReader>;
  private async emitRows(context:LifecycleContext,rows:GatlingRequest[]){
    for(const row of rows){const base={timestamp:row.timestampMs,timestampMs:row.timestampMs,scenarioId:this.config.scenarioId,...(typeof this.config.scenarioName==='string'&&{scenarioRef:this.config.scenarioName}),executor:'gatling',label:row.label,sampleKind:this.generated||this.groups==='transactions'?'transaction':'request',elapsedMs:row.elapsedMs,evidenceAvailability:'unavailable',groups:row.groups,...(row.users!==undefined&&row.users>0&&{concurrency:row.users,partitionId:'users'})};
      if(row.passed) await context.emit({...base,kind:'observation',outcome:'passed'});
      else await context.emit({...base,kind:'observation',failureObserved:true,...koFailure(row.message)});
    }
  }
  /** Rows the tool has finished writing are reported while it runs, once each. */
  private async stream(context:LifecycleContext){
    if(!this.livePath){
      const root=join(this.dir,'results');
      const dirs=(await readdir(root,{withFileTypes:true}).catch(e=>{if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;return [];})).filter(entry=>entry.isDirectory());
      if(dirs.length!==1)return;
      this.livePath=join(root,dirs[0].name,'simulation.log');
    }
    const file=await open(this.livePath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK).catch(e=>{if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;});
    if(!file)return;
    try{
      const info=await file.stat();
      if(!info.isFile()||info.size<this.offset||info.size>64*1024*1024)throw new Error('Invalid live Gatling simulation log');
      if(this.legacy){
        this.textReader??=new GatlingTextLog('3.9.5',this.groups);
        if(info.size===this.offset)return;
        const buffer=Buffer.alloc(info.size-this.offset);
        const {bytesRead}=await file.read(buffer,0,buffer.length,this.offset);
        const end=buffer.subarray(0,bytesRead).lastIndexOf(10)+1;
        if(!end)return;
        for(const line of new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,end)).split(/\r?\n/)){
          const row=line?this.textReader.read(line):undefined;
          if(row){await this.emitRows(context,[row]);this.liveRows++;}
        }
        this.offset+=end;
      }else{
        if(Date.now()<this.nextRead||!info.size)return;
        this.nextRead=Date.now()+1000;
        this.binaryReader??=gatlingBinaryReader(this.groups);
        const rows=this.binaryReader(await file.readFile(),true);
        await this.emitRows(context,rows);
        this.liveRows+=rows.length;
      }
    }finally{await file.close();}
  }
  async prepare(context: LifecycleContext) {
    if (typeof this.config.scenarioId !== 'string' || !this.config.scenarioId) throw new Error('Gatling requires scenarioId');
    const scenario = mapping(this.config.scenario, 'scenario');
    const generated = scenario.script === undefined;
    this.generated = generated;
    this.groups = gatlingGroups(scenario) ?? (generated || !platformResults() ? undefined : 'transactions');
    if (generated && this.groups) throw Error('gatling-groups requires an authored simulation');
    const accepted = ['executor','scenario','scenarioId','scenario-id','scenario-ref','scenarioName','scenarioCatalog','fileSearchPaths','projectDir','artifactsDir','moduleSettings','captureErrorBodies','env','delay','start-at'];
    const requests = this.config['load-source'] === 'yaml';
    if (this.config['load-source'] !== undefined) {
      if (!requests || !generated || Object.hasOwn(scenario,'steps'))
        throw Error('Gatling load-source: yaml requires a generated request list without steps or script');
      accepted.push('load-source');
    }
    const portable = requests || Object.hasOwn(scenario,'steps');
    if (portable) accepted.push('artifactStem');
    if (generated) accepted.push('concurrency','iterations','ramp-up','hold-for','throughput');
    const unknown = Object.keys(this.config).filter(key => !accepted.includes(key));
    if (unknown.length) throw new Error(`Unsupported native Gatling load options: ${unknown.join(', ')}`);

    const settings = mapping(this.config.moduleSettings, 'moduleSettings');
    const fixed = portable ? await portableGatling(this.config,scenario,settings) : undefined;
    const project = resolve(typeof this.config.projectDir === 'string' ? this.config.projectDir : process.cwd());
    let standaloneInput: string | undefined;
    if (generated) {
      this.className = fixed ? 'MiniPerfSimulation' : 'MiniperfSimulation';
    } else {
      const unknown = Object.keys(scenario).filter(key => !['script','simulation','additional-classpath','properties','gatling-groups','gatlingGroups'].includes(key));
      if (unknown.length) throw new Error(`Unsupported native Gatling scenario options: ${unknown.join(', ')}`);
      if (typeof scenario.script !== 'string' || !scenario.script) throw new Error('Gatling script requires a file or directory path');
      const source = resolve(project, scenario.script);
      const selected = selectedSimulation(scenario.simulation);
      const input = await stat(source);
      if (input.isDirectory() || (input.isFile() && (source.toLowerCase().endsWith('.jar') || source.endsWith('.scala')))) {
        standaloneInput = source;
        this.className = selected ?? '';
      } else {
        if (!input.isFile() || !source.endsWith('.java')) throw new Error('Gatling requires a source directory, compiled JAR, Scala source, or native Maven Java simulation');
        const rel = relative(join(project,'src/test/java'), source);
        if (rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith(sep))
          throw new Error('Gatling Java simulation must reside in src/test/java');
        const name = basename(source, '.java');
        if (!/^[A-Za-z_$][\w$]*$/.test(name)) throw new Error('Invalid simulation class');
        const contents = await readFile(source, 'utf8');
        const pkg = /^\s*package\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*;/m.exec(contents)?.[1];
        this.className = pkg ? `${pkg}.${name}` : name;
        if (selected !== undefined && selected !== this.className) throw new Error('Gatling simulation does not match the Java source');
      }
    }

    if (!standaloneInput && (scenario['additional-classpath'] !== undefined || settings['additional-classpath'] !== undefined))
      throw new Error('Gatling additional-classpath requires a compiled JAR, Scala source or a source directory');
    if (Object.keys(settings).some(key => !['version','path','java-home','maven-repository','additional-classpath','miniperf-read-body-files','properties'].includes(key)))
      throw new Error('Unsupported Gatling module option');
    const legacy = settings.version === '3.9.5';
    if(settings.version!==undefined && !legacy && settings.version!=='3.13.5')throw Error('Supported Gatling versions are 3.9.5 and 3.13.5');
    if(legacy && (!standaloneInput?.toLowerCase().endsWith('.jar') || !(await stat(standaloneInput)).isFile()))
      throw Error('Gatling 3.9.5 requires a compiled simulation JAR');
    if(legacy && settings['maven-repository']!==undefined) throw Error('Gatling 3.9.5 uses its distribution libraries directly');
    for (const source of [settings.properties,scenario.properties]) {
      const properties=mapping(source,'Gatling properties');
      for (const [key,value] of Object.entries(properties)) {
        if (key !== 'gatling.data.file.bufferSize') throw new Error(`Unsupported Gatling property: ${key}`);
        const bytes=typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
        if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes<=0 || bytes>2147483647)
          throw new TypeError('gatling.data.file.bufferSize must be a positive 32-bit integer');
        this.bufferSize=bytes;
      }
    }
    const readBodyFiles = settings['miniperf-read-body-files'] ?? false;
    if (typeof readBodyFiles !== 'boolean') throw new Error('Gatling miniperf-read-body-files must be a boolean');
    const wrapper = join(project, 'mvnw');
    const staged = generated || standaloneInput !== undefined;
    const binary = fixed?.binary ?? settings.path ?? process.env.MINIPERF_GATLING_PATH ?? (staged && !existsSync(wrapper) ? 'mvn' : wrapper);
    if (typeof binary !== 'string' || !binary) throw new Error('Invalid Gatling Maven launcher');
    this.binary = staged && /[\\/]/.test(binary) ? resolve(project, binary) : binary;
    const java = settings['java-home'] ?? process.env.MINIPERF_GATLING_JAVA_HOME;
    const repo = fixed?.repository ?? settings['maven-repository'] ?? process.env.MINIPERF_GATLING_MAVEN_REPOSITORY;
    if ((java !== undefined && typeof java !== 'string') || (repo !== undefined && typeof repo !== 'string'))
      throw new Error('Invalid Gatling Java or Maven path');
    this.repository = repo ? resolve(project, repo) : undefined;
    this.env = fixed?.env ?? {...process.env, ...(java && {JAVA_HOME:resolve(project, java)}), ...(this.repository && {REPO_HOME:this.repository})};
    // A JDK (Maven compiles the simulation) that is neither configured nor on PATH comes from the MiniPerf cache.
    if (!java && !this.env.JAVA_HOME) await ensureRuntime('java', {env:this.env, signal:context.signal});
    for (const [key,value] of Object.entries(mapping(this.config.env,'execution env'))) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || !['string','number','boolean'].includes(typeof value))
        throw new Error('Invalid execution environment entry');
      this.env[key] = String(value);
    }
    const root = resolve(typeof this.config.artifactsDir === 'string' ? this.config.artifactsDir : tmpdir());
    await mkdir(root, {recursive:true});
    this.dir = await mkdtemp(join(root, 'gatling-'));
    this.project = project;
    const dynamic = fixed && (scenario['data-sources'] !== undefined || fixed.files['MiniPerfCorrelation.java'] !== undefined);
    if (staged) {
      this.stagedProject = await mkdtemp(join(tmpdir(), 'miniperf-gatling-'));
      let pom = gatlingPom;
      if (fixed) {
        // Maven and its forked Gatling JVM otherwise use /tmp even when
        // TMPDIR points to the worker's only writable mount.
        if (/["\r\n]/.test(this.stagedProject)) throw Error('Unsupported Gatling staging directory');
        this.env.JAVA_TOOL_OPTIONS = '-Djava.io.tmpdir="' + this.stagedProject + '"';
        this.budget = fixed.budget;
        const capture = this.config.captureErrorBodies === true && !dynamic;
        if (await stagePortableGatling(this.stagedProject,fixed.files,capture ? project : undefined)) {
          this.env.MINIPERF_GATLING_CAPTURE_DIR = this.stagedProject;
          this.evidence = new GatlingEvidence(this.stagedProject,{executor:'gatling',scenarioId:this.config.scenarioId,
            scenarioRef:fixed.budget.name},fixed.budget.ids);
        }
      } else if (legacy && standaloneInput) {
        const jars=await stageJars([standaloneInput],project,this.stagedProject,scenario,settings,context.signal);
        this.legacy=await legacyArgs(project,settings.path ?? process.env.MINIPERF_GATLING_PATH,this.stagedProject,jars,this.className,join(this.dir,'results'),this.bufferSize ?? 128);
        this.binary=java ? resolve(project,java,'bin','java') : 'java';
      } else if (standaloneInput !== undefined) {
        pom = await nativeInputPom(standaloneInput, project, this.stagedProject, scenario, settings, context.signal);
      } else {
        const javaDir = join(this.stagedProject, 'src/test/java');
        const resources = join(this.stagedProject, 'src/test/resources');
        await mkdir(javaDir, {recursive:true});
        await mkdir(resources);
        await writeFile(join(resources,'gatling.conf'), 'gatling.data.enableAnalytics = false\n', {mode:0o600});
        if (this.config.captureErrorBodies === true && await stageKoLogging(project, resources, this.env)) {
          this.env.MINIPERF_GATLING_CAPTURE_DIR = this.stagedProject;
          this.evidence = new GatlingEvidence(this.stagedProject,{executor:'gatling',scenarioId:this.config.scenarioId,
            scenarioRef:typeof this.config.scenarioName === 'string' ? this.config.scenarioName : undefined});
        }
        const feeders = await stageGatlingFeeders(scenario['data-sources'], project, resources, context.signal);
        const searchPaths = this.config.fileSearchPaths ?? [];
        if (!Array.isArray(searchPaths) || searchPaths.some(dir => typeof dir !== 'string')) throw new Error('Invalid Gatling file search paths');
        const {properties: _properties,...workload} = scenario;
        const source = await generateGatlingSimulation(workload, this.config, feeders, {
          enabled:readBodyFiles, resources, searchPaths:[process.cwd(), project, ...searchPaths], signal:context.signal,
        });
        await writeFile(join(javaDir,'MiniperfSimulation.java'), source, {mode:0o600});
      }
      if(!legacy)await writeFile(join(this.stagedProject,'pom.xml'), pom, {mode:0o600});
      // The bundled wrapper reads .mvn/local-settings.xml relative to its working directory.
      // -f always directs Maven to the private POM and its own target directory.
      this.project = basename(this.binary) === 'mvnw' && this.binary.includes(sep) ? dirname(this.binary) : this.stagedProject;
    }
    // Without Maven on PATH (and no project wrapper) the pinned Maven comes from the MiniPerf cache.
    if (this.binary === 'mvn' && !this.legacy) {
      const maven = await managedMaven(this.env, this.project, context.signal);
      if (maven) {
        this.binary = maven.binary; this.maven = maven.args;
        // Its own repository (unless the settings name one) is filled online on the first run; later runs are offline again.
        if (!this.repository) { this.repository = maven.repository; this.online = !existsSync(join(maven.repository,'.miniperf-ready')) && !downloadsDisabled(this.env); }
      }
    }
    if (this.config.captureErrorBodies === true && !this.evidence)
      await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'gatling',message:dynamic ? 'Gatling failed-exchange capture unavailable for CSV or correlated requests to protect dynamic values' : generated ? 'Gatling failed-exchange capture unavailable with custom JVM logging' : 'Gatling native result logs do not contain failed-exchange bodies for authored simulations'});
  }
  async startup(context: LifecycleContext) {
    if (context.signal.aborted) throw context.signal.reason ?? new Error('Run aborted');
    const args = this.legacy ?? [...(this.online ? [] : ['-o']), ...(this.stagedProject ? ['-B', '-f', join(this.stagedProject,'pom.xml')] : []),
      ...(this.repository ? [`-Dmaven.repo.local=${this.repository}`] : []), 'gatling:test',
      ...(this.bufferSize !== undefined ? [`-Dgatling.data.file.bufferSize=${this.bufferSize}`] : []),
      ...(this.className ? [`-Dgatling.simulationClass=${this.className}`] : []), `-Dgatling.resultsFolder=${join(this.dir,'results')}`, '-Dgatling.noReports=true'];
    const out = openSync(join(this.dir,'stdout.log'), 'w', 0o600);
    try {
      const err = openSync(join(this.dir,'stderr.log'), 'w', 0o600);
      try {
        this.child = spawn(this.binary, [...(this.maven ?? []), ...args], {cwd:this.project, env:this.env, stdio:['ignore',out,err], detached:process.platform !== 'win32'});
        this.child.once('error', error => { this.childError = error; });
        this.child.once('close', (code,signal) => { this.code = code; this.signalName = signal; this.done = true; if (code === 0 && this.online) try { writeFileSync(join(this.repository!,'.miniperf-ready'), ''); } catch { /* the next run fills it again */ } });
      } finally { closeSync(err); }
    } finally { closeSync(out); }
  }
  async check(context:LifecycleContext){
    await this.evidence?.drain(context);
    if(!this.budget&&!this.done)await this.stream(context);
    if(!this.done)return false;if(this.childError)throw new Error(`Failed to start Gatling: ${this.childError.message}`);
    if(!this.drained){this.drained=true;const root=join(this.dir,'results');let children:string[]=[];try{children=(await readdir(root,{withFileTypes:true})).filter(entry=>entry.isDirectory()).map(entry=>entry.name);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
      const logs:string[]=[];for(const child of children){const path=join(root,child,'simulation.log');try{if((await stat(path)).isFile())logs.push(path);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
      if(logs.length!==1){if(this.code===0)throw new Error(`Expected one Gatling simulation log, found ${logs.length}`);}
      else {const size=(await stat(logs[0])).size;if(size>64*1024*1024)throw new Error('Gatling log exceeds 64 MiB limit');const rows=this.legacy ? parseGatling395(await readFile(logs[0]), this.groups)
          // A killed JVM leaves its last buffered record half written.
          : gatlingBinaryReader(this.groups)(await readFile(logs[0]), this.interrupted);
        if(this.liveRows>rows.length||(this.liveRows&&this.livePath!==logs[0]))throw new Error('Gatling simulation log changed during execution');
        if(!rows.length&&this.generated)throw new Error('Generated Gatling simulation produced no request measurements');
        if(!rows.length)await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'gatling',message:'Gatling completed without request observations'});
        if(this.budget) await emitPortableGatling(context,String(this.config.scenarioId),this.budget,rows);
        else await this.emitRows(context,rows.slice(this.liveRows));
      }
    }
    if(this.code!==0) {
      const inputFailure = this.stagedProject ? await nativeInputFailure(this.dir,this.className,this.generated) : undefined;
      throw new Error(`${inputFailure ?? `Gatling exited ${this.code??`on ${this.signalName}`}`}; see ${this.dir}`);
    }
    return true;
  }
  async postProcess(context:LifecycleContext){
    try{
      if(this.done&&!this.drained){
        if(!context.signal.aborted)await this.check(context);
        // An interrupted run still reports the requests Gatling wrote to its log.
        else await (this.interrupted=true,this.check({...context,signal:AbortSignal.timeout(10_000)})).catch(error=>context.emit({
          kind:'diagnostic',timestamp:Date.now(),executor:'gatling',message:`Interrupted Gatling results: ${(error as Error).message}`}));
      }
    }
    finally{if(this.stagedProject)await rm(this.stagedProject,{recursive:true,force:true});}
  }
  async shutdown(){if(!this.child||this.done||!this.child.pid)return;const child=this.child;try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGTERM');else child.kill('SIGTERM');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}await new Promise<void>(resolve=>{if(this.done)return resolve();const timer=setTimeout(()=>{try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGKILL');else child.kill('SIGKILL');}catch{}},3000);child.once('close',()=>{clearTimeout(timer);resolve();});});}
}
export const gatlingExecutor:LifecycleModule={create(config){const engine=new Gatling(mapping(config,'Gatling execution'));return masksItsFiles(engine,()=>engine['dir']);}};
