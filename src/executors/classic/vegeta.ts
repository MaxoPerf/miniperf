import {spawn,type ChildProcess} from 'node:child_process';
import {closeSync,openSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,stat,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import type {LifecycleContext,LifecycleInstance,LifecycleModule} from '@maxoperf/miniperf-sdk';
import {durationMs,mapping} from '../../plan.js';
type Obj=Record<string,unknown>;
const limit=64*1024*1024;
class Vegeta implements LifecycleInstance {
  private child?:ChildProcess;private done=false;private code:number|null=null;private signalName:NodeJS.Signals|null=null;private failure?:Error;private drained=false;
  private binary='';private dir='';private args:string[]=[];private generated='';private labels=new Map<string,string>();
  constructor(private readonly config:Obj){}
  async prepare(context:LifecycleContext){
    const allowed=['executor','scenario','scenarioId','scenario-id','scenarioName','projectDir','artifactsDir','moduleSettings','captureErrorBodies','delay','start-at','throughput','hold-for'];
    const extra=Object.keys(this.config).filter(k=>!allowed.includes(k));if(extra.length)throw new Error(`Unsupported vegeta load options: ${extra.join(', ')}`);
    if(typeof this.config.scenarioId!=='string'||!this.config.scenarioId)throw new Error('vegeta requires scenarioId');
    const rate=this.config.throughput;if(typeof rate!=='number'||!Number.isSafeInteger(rate)||rate<1||rate>1000000)throw new Error('vegeta requires a positive integer throughput in requests/second');
    if(this.config['hold-for']===undefined)throw new Error('vegeta requires hold-for');const duration=durationMs(this.config['hold-for']);if(duration<=0)throw new Error('vegeta hold-for must be positive');
    const settings=mapping(this.config.moduleSettings,'moduleSettings');if(Object.keys(settings).some(k=>!['path','format'].includes(k)))throw new Error('Unsupported vegeta module option');
    const binary=settings.path??process.env.MINIPERF_VEGETA_PATH??'vegeta';if(typeof binary!=='string'||!binary)throw new Error('Invalid vegeta executable');this.binary=binary;
    const scenario=mapping(this.config.scenario,'scenario');if(Object.keys(scenario).some(k=>!['requests','script'].includes(k))||scenario.requests!==undefined&&scenario.script!==undefined)throw new Error('Unsupported vegeta scenario fields');
    const root=resolve(typeof this.config.artifactsDir==='string'?this.config.artifactsDir:tmpdir());await mkdir(root,{recursive:true});this.dir=await mkdtemp(join(root,'vegeta-'));
    let target:string,format:string;
    if(scenario.script!==undefined){if(typeof scenario.script!=='string'||!scenario.script)throw new Error('Invalid vegeta target file');target=resolve(typeof this.config.projectDir==='string'?this.config.projectDir:process.cwd(),scenario.script);if(!(await stat(target)).isFile())throw new Error('vegeta target must be a file');format=typeof settings.format==='string'?settings.format:'http';if(!['http','json'].includes(format))throw new Error('Unsupported vegeta target format');}
    else {
      if(settings.format!==undefined&&settings.format!=='json')throw new Error('Generated vegeta targets require JSON format');if(!Array.isArray(scenario.requests)||!scenario.requests.length)throw new Error('vegeta requires requests');
      const targets=scenario.requests.map(value=>{const item=typeof value==='string'?{url:value}:mapping(value,'request');if(Object.keys(item).some(k=>!['url','method','headers','body','label'].includes(k))||typeof item.url!=='string')throw new Error('Unsupported vegeta request');const url=new URL(item.url);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('Invalid vegeta URL');const method=item.method??'GET';if(typeof method!=='string'||!/^[A-Za-z]+$/.test(method)||item.body!==undefined&&typeof item.body!=='string')throw new Error('Invalid vegeta method or body');const headers=mapping(item.headers,'headers');for(const [k,v] of Object.entries(headers))if(!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(k)||typeof v!=='string'||/[\r\n]/.test(v))throw new Error('Invalid vegeta header');const label=item.label??url.href;if(typeof label!=='string'||!label)throw new Error('Invalid vegeta label');const prior=this.labels.get(url.href);if(prior&&prior!==label)throw new Error('Identical vegeta URLs cannot have different labels');this.labels.set(url.href,label);return {method:method.toUpperCase(),url:url.href,header:Object.fromEntries(Object.entries(headers).map(([k,v])=>[k,[v]])),...(typeof item.body==='string'?{body:Buffer.from(item.body).toString('base64')}:{})};});
      target=join(this.dir,'targets.jsonl');this.generated=target;await writeFile(target,targets.map(x=>JSON.stringify(x)).join('\n')+'\n',{mode:0o600});format='json';
    }
    this.args=['attack',`-targets=${target}`,`-format=${format}`,`-rate=${rate}/1s`,`-duration=${duration}ms`,'-max-body=0',`-output=${join(this.dir,'results.gob')}`];
    if(this.config.captureErrorBodies===true)await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'vegeta',message:'Vegeta response bodies are disabled; failed-exchange evidence is unavailable'});
  }
  async startup(context:LifecycleContext){if(context.signal.aborted)throw context.signal.reason??new Error('Run aborted');const out=openSync(join(this.dir,'stdout.log'),'w',0o600),err=openSync(join(this.dir,'stderr.log'),'w',0o600);try{this.child=spawn(this.binary,this.args,{cwd:this.dir,stdio:['ignore',out,err],detached:process.platform!=='win32'});this.child.once('error',e=>{this.failure=e;});this.child.once('close',(code,signal)=>{this.code=code;this.signalName=signal;this.done=true;});}finally{closeSync(out);closeSync(err);}}
  async check(context:LifecycleContext){if(!this.done)return false;if(this.failure)throw new Error(`Failed to start vegeta: ${this.failure.message}`);if(!this.drained){this.drained=true;const gob=join(this.dir,'results.gob'),json=join(this.dir,'results.jsonl');try{
      const size=(await stat(gob)).size;if(size>limit)throw new Error('vegeta output exceeds 64 MiB limit');
      const out=openSync(json,'w',0o600);try{await new Promise<void>((resolveDone,reject)=>{const p=spawn(this.binary,['encode','-to=json',gob],{cwd:this.dir,stdio:['ignore',out,'ignore'],signal:context.signal});p.once('error',reject);p.once('close',code=>code===0?resolveDone():reject(new Error(`vegeta encode exited ${code}`)));});}finally{closeSync(out);}
      if((await stat(json)).size>limit)throw new Error('vegeta decoded output exceeds 64 MiB limit');const raw=await readFile(json,'utf8');let count=0;
      for(const line of raw.split('\n')){if(!line.trim())continue;let row:Obj;try{row=mapping(JSON.parse(line),'result');}catch{throw new Error('Invalid vegeta result');}const timestamp=typeof row.timestamp==='string'?Date.parse(row.timestamp):NaN;const latency=typeof row.latency==='number'?row.latency/1e6:NaN;const status=row.code;if(!Number.isFinite(timestamp)||!Number.isFinite(latency)||latency<0||typeof status!=='number'||!Number.isInteger(status)||typeof row.url!=='string'||typeof row.error!=='string')throw new Error('Invalid vegeta result fields');const failed=status<200||status>=400||!!row.error;
        await context.emit({kind:'observation',timestamp,timestampMs:timestamp,scenarioId:this.config.scenarioId,...(typeof this.config.scenarioName==='string'&&{scenarioRef:this.config.scenarioName}),executor:'vegeta',label:this.labels.get(row.url)??row.url,sampleKind:'request',outcome:failed?'failed_error_code':'passed',elapsedMs:latency,evidenceAvailability:'unavailable',...(failed?{error:{code:String(status),message:status?`HTTP ${status}`:'Network failure'}}:{})});count++;
      }if(!count&&this.code===0)throw new Error('vegeta completed without request observations');
    }catch(e){if(this.code===0 || (e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}finally{await Promise.all([gob,json,this.generated].filter(Boolean).map(path=>unlink(path).catch(()=>{})));}}
    if(this.code!==0)throw new Error(`vegeta exited ${this.code??`on ${this.signalName}`}; see ${this.dir}`);return true;}
  async postProcess(context:LifecycleContext){if(this.done&&!this.drained&&!context.signal.aborted)await this.check(context);}
  async shutdown(){if(!this.child||this.done||!this.child.pid)return;const child=this.child;try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGTERM');else child.kill('SIGTERM');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}await new Promise<void>(resolve=>{if(this.done)return resolve();const timer=setTimeout(()=>{try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGKILL');else child.kill('SIGKILL');}catch{}},3000);child.once('close',()=>{clearTimeout(timer);resolve();});});await Promise.all([this.generated,join(this.dir,'results.gob'),join(this.dir,'results.jsonl')].filter(Boolean).map(path=>unlink(path).catch(()=>{})));}
}
export const vegetaExecutor:LifecycleModule={create(config){return new Vegeta(mapping(config,'vegeta execution'));}};
