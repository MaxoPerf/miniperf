import {execFile,spawn,type ChildProcess} from 'node:child_process';
import {mkdtemp,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {join,resolve} from 'node:path';
import type {LifecycleContext,LifecycleInstance,LifecycleModule} from '@maxoperf/miniperf-sdk';
import {durationMs,mapping} from '../../plan.js';
import {emitFailedExchange} from '../load/failed-exchange.js';
import {vegetaRows,vegetaObservation} from '../import-vegeta.js';
import {vegetaCaptureBytes,vegetaExchange} from './vegeta-evidence.js';
import {resolveVegeta} from '../../prerequisites/vegeta.js';
import {VegetaCohort} from './vegeta-cohort.js';
import {validateCohortControlConfig} from '../../schemas/control-config.js';
type Obj=Record<string,unknown>;
const limit=64*1024*1024;
const encode=promisify(execFile);
function targetUrl(value:unknown,field:string,base?:URL) {
  if(typeof value!=='string'||!value.trim()||/[\x00-\x1f\x7f]/.test(value)||!URL.canParse(value,base))
    throw Error('Invalid vegeta '+field);
  if((!base||/^[a-z][a-z0-9+.-]*:/i.test(value.trim()))&&!/^https?:\/\/[^/\\?#]/i.test(value.trim()))
    throw Error('Invalid vegeta '+field);
  const url=new URL(value,base);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)
    throw Error('Invalid vegeta '+field);
  return url;
}

function targetHeaders(input:unknown) {
  const headers=new Map<string,string[]>();
  for(const [name,value] of Object.entries(mapping(input,'vegeta headers'))) {
    if(!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)||typeof value!=='string'||/[\x00-\x08\x0a-\x1f\x7f]/.test(value))
      throw Error('Invalid vegeta header');
    // Match Go's canonical HTTP field names, including for request overrides.
    const key=name.toLowerCase().replace(/(^|-)[a-z]/g,part=>part.toUpperCase());
    headers.set(key,[value]);
  }
  return headers;
}

function generatedTargets(scenario:Obj,labels:Map<string,string>) {
  if(!Array.isArray(scenario.requests)||!scenario.requests.length)throw Error('vegeta requires requests');
  const address=scenario['default-address'];
  const base=address===undefined?undefined:targetUrl(address,'default-address');
  const shared=targetHeaders(scenario.headers);
  let origin=base?.origin;
  const targets=scenario.requests.map(value=>{
    const item=typeof value==='string'?{url:value}:mapping(value,'request');
    if(Object.keys(item).some(k=>!['url','method','headers','body','label'].includes(k)))
      throw Error('Unsupported vegeta request');
    const url=targetUrl(item.url,'URL',base);
    origin??=url.origin;
    if(shared.size&&!base&&url.origin!==origin)
      throw Error('Vegeta shared headers across multiple origins require a default-address');
    const method=item.method??'GET';
    if(typeof method!=='string'||!/^[A-Za-z]+$/.test(method)||item.body!==undefined&&typeof item.body!=='string')
      throw Error('Invalid vegeta method or body');
    const headers=new Map(url.origin===origin?shared:undefined);
    for(const [key,values] of targetHeaders(item.headers))headers.set(key,values);
    const label=item.label??url.href;
    if(typeof label!=='string'||!label)throw Error('Invalid vegeta label');
    const prior=labels.get(url.href);
    if(prior&&prior!==label)throw Error('Identical vegeta URLs cannot have different labels');
    labels.set(url.href,label);
    return JSON.stringify({method:method.toUpperCase(),url:url.href,header:Object.fromEntries(headers),
      ...(typeof item.body==='string'?{body:Buffer.from(item.body).toString('base64')}:{})});
  });
  // Vegeta cannot scope custom headers on redirects. Report the first response.
  return {targets,redirectArgs:shared.size?['-redirects=-1']:[]};
}

class Vegeta implements LifecycleInstance {
  private child?:ChildProcess;private done=false;private code:number|null=null;private signalName:NodeJS.Signals|null=null;private failure?:Error;private drained=false;
  private binary='';private dir='';private args:string[]=[];private labels=new Map<string,string>();
  private cohort?:VegetaCohort;
  private nativeCwd?:string;
  constructor(private readonly config:Obj){}
  async prepare(context:LifecycleContext){
    const controlled=this.config['cohort-control']!==undefined;
    const allowed=['executor','scenario','scenarioId','scenario-id','scenario-ref','artifactStem','scenarioName','projectDir','artifactsDir','moduleSettings','captureErrorBodies','delay','start-at','throughput','hold-for'];
    if(controlled) {
      allowed.push('cohort-control','concurrency','iterations','runId','sessionId','runnerId');
      const invalid=validateCohortControlConfig({...this.config,executor:'vegeta'});
      if(invalid.length)throw Error(invalid.join('; '));
      if(!context.registerCohort)throw Error('Vegeta cohort mode requires a control registry');
    }
    const extra=Object.keys(this.config).filter(k=>!allowed.includes(k));if(extra.length)throw new Error(`Unsupported vegeta load options: ${extra.join(', ')}`);
    if(typeof this.config.scenarioId!=='string'||!this.config.scenarioId)throw new Error('vegeta requires scenarioId');
    const rate=this.config.throughput;if(typeof rate!=='number'||!Number.isSafeInteger(rate)||rate<1||rate>1000000)throw new Error('vegeta requires a positive integer throughput in requests/second');
    const duration=controlled?0:durationMs(this.config['hold-for']);
    if(!controlled && duration<=0)throw new Error('vegeta requires a positive hold-for');
    const settings=mapping(this.config.moduleSettings,'moduleSettings');if(Object.keys(settings).some(k=>!['path','format','cache-dir','mirror','proxy','downloads-disabled'].includes(k)))throw new Error('Unsupported vegeta module option');
    const project=resolve(typeof this.config.projectDir==='string'?this.config.projectDir:process.cwd());
    const scenario=mapping(this.config.scenario,'scenario');
    const fields=scenario.script===undefined?['requests','default-address','headers']:['script'];
    if(Object.keys(scenario).some(k=>!fields.includes(k)))throw Error('Unsupported vegeta scenario fields');
    this.dir=await mkdtemp(join(tmpdir(),'miniperf-vegeta-'));
    try {
      let target:string,format:string,redirectArgs:string[]=[],cohortTargets:string[]|undefined;
      if(scenario.script!==undefined) {
        if(typeof scenario.script!=='string'||!scenario.script)throw new Error('Invalid vegeta target file');
        target=resolve(project,scenario.script);
        if(!(await stat(target)).isFile())throw new Error('vegeta target must be a file');
        if(settings.format!==undefined&&settings.format!=='http'&&settings.format!=='json')
          throw new Error('Unsupported vegeta target format');
        format=settings.format??'http';
        // Native HTTP targets resolve @body files against the attack's working directory.
        // Generated targets and Gob output stay in the private directory.
        this.nativeCwd=project;
      } else {
        if(settings.format!==undefined&&settings.format!=='json')throw new Error('Generated vegeta targets require JSON format');
        const generated=generatedTargets(scenario,this.labels);
        redirectArgs=generated.redirectArgs;
        const {targets}=generated;
        if(controlled)cohortTargets=targets;
        target=join(this.dir,'targets.jsonl');
        if(!controlled)await writeFile(target,targets.join('\n')+'\n',{mode:0o600});
        format='json';
      }
      this.binary=(await resolveVegeta(settings,project,context.signal)).path;
      if(cohortTargets) {
        this.cohort=new VegetaCohort(this.config,this.binary,this.dir,cohortTargets,redirectArgs,context,(ctx,row)=>this.emitRow(ctx,row));
        return;
      }
      this.args=['attack',...redirectArgs,`-targets=${target}`,`-format=${format}`,`-rate=${rate}/1s`,`-duration=${duration}ms`,`-max-body=${this.config.captureErrorBodies===true?vegetaCaptureBytes:0}`,`-output=${join(this.dir,'results.gob')}`];
    } catch (error) {await this.clean();throw error;}
  }
  async startup(context:LifecycleContext) {
    context.signal.throwIfAborted();
    if(this.cohort){this.cohort.start();return;}
    this.child=spawn(this.binary,this.args,{cwd:this.nativeCwd??this.dir,stdio:'ignore',detached:process.platform!=='win32'});
    this.child.once('error',error=>{this.failure=error;});
    this.child.once('close',(code,signal)=>{this.code=code;this.signalName=signal;this.done=true;});
  }
  private async clean() {
    if (this.dir) await rm(this.dir,{recursive:true,force:true});
  }
  async check(context:LifecycleContext) {
    if(this.cohort)return this.cohort.check();
    const gob=join(this.dir,'results.gob');
    const size=await stat(gob).then(file=>file.size,error=>{if(error.code!=='ENOENT')throw error;return 0;});
    if(size>limit)throw new Error('vegeta output exceeds 64 MiB limit');
    if(!this.done)return false;
    if(this.failure)throw new Error(`Failed to start vegeta: ${this.failure.message}`);
    if(!this.drained){
      this.drained=true;
      try {
        if(size) {
          let raw:Buffer;
          try {
            ({stdout:raw}=await encode(this.binary,['encode','-to=json',gob],{
              cwd:this.dir,signal:context.signal,killSignal:'SIGKILL',maxBuffer:limit,encoding:'buffer',
            }));
          } catch(error) {
            context.signal.throwIfAborted();
            if ((error as NodeJS.ErrnoException).code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
              throw new Error('vegeta decoded output exceeds 64 MiB limit');
            throw new Error('vegeta could not decode native results');
          }
          let count=0;
          for(const row of vegetaRows(raw)) {
            await this.emitRow(context,row);
            count++;
          }
          if(!count && this.code===0)throw new Error('vegeta completed without request observations');
        } else if(this.code===0)throw new Error('vegeta completed without request observations');
      } finally {await this.clean();}
    }
    if(this.code!==0)throw new Error(`vegeta exited ${this.code??('on '+this.signalName)}`);
    return true;
  }
  private async emitRow(context:LifecycleContext,row:Obj) {
    const scenarioRef=typeof this.config.scenarioName==='string'?this.config.scenarioName:undefined;
    const sample=vegetaObservation(row,String(this.config.scenarioId),scenarioRef,this.labels);
    const exchange=sample.error && this.config.captureErrorBodies===true ? vegetaExchange(row,{
      timestamp:sample.timestamp,duration:sample.elapsedMs,label:sample.label,
      status:Number(sample.error.code),message:sample.error.message,
    }) : null;
    if(exchange)sample.evidenceAvailability='available';
    await context.emit(sample);
    if(exchange)await emitFailedExchange(context,{scenarioId:sample.scenarioId,scenarioRef,executor:'vegeta'},exchange);
  }
  async postProcess(context:LifecycleContext){
    try {
      if(this.done&&!this.drained) {
        if(!context.signal.aborted)await this.check(context);
        // An interrupted run still reports the requests vegeta completed. The stop itself
        // already decides the verdict, so the killed process is not a second failure.
        else await this.check({...context,signal:AbortSignal.timeout(10_000)}).catch(error=>context.emit({
          kind:'diagnostic',timestamp:Date.now(),executor:'vegeta',message:`Interrupted vegeta results: ${(error as Error).message}`}));
      }
    } finally {await this.clean();}
  }
  async shutdown(context:LifecycleContext){
    if(this.cohort){try{await this.cohort.close();}finally{await this.clean();}return;}
    const child=this.child;
    try {
      if (!child?.pid || this.done) return;
      const kill=(signal:NodeJS.Signals)=>{
        try {if(process.platform!=='win32')process.kill(-child.pid!,signal);else child.kill(signal);}
        catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}
      };
      kill('SIGTERM');
      await new Promise<void>(complete=>{
        if(this.done)return complete();
        const timer=setTimeout(()=>kill('SIGKILL'),3000);
        child.once('close',()=>{clearTimeout(timer);complete();});
      });
    } finally {if(!child || this.drained)await this.clean();}
  }
}
export const vegetaExecutor:LifecycleModule={create(config){return new Vegeta(mapping(config,'vegeta execution'));}};
