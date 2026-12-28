import {masksItsFiles} from '../load/mask-files.js';
import {randomUUID} from 'node:crypto';
import {ensureClassic} from '../../installers/runtimes.js';
import {spawn,type ChildProcess} from 'node:child_process';
import {closeSync,openSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import type {LifecycleContext,LifecycleInstance,LifecycleModule} from '@maxoperf/miniperf-sdk';
import {siegeSamples} from '../import-siege.js';
export {siegeReportLines} from '../import-siege.js';
import {durationMs,mapping} from '../../plan.js';
type Obj=Record<string,unknown>;
// Siege cancels its threads when the time is over. Over HTTPS that can lock it up for good, and then it ignores SIGINT too.
const endGraceMs=10_000;
const positive=(v:unknown,fallback:number,label:string)=>{const n=v===undefined?fallback:v;if(typeof n!=='number'||!Number.isSafeInteger(n)||n<1||n>1000000)throw new Error(`${label} must be a positive integer`);return n;};
// Raw whitespace in a Siege URL file separates the URL from a native
// method and payload. Reserve that syntax for explicit script files.
const unsafeUrlText=/[\s\\\p{Cc}]/u;
function siegeUrl(item:Obj):string {
  if(Object.keys(item).some(k=>!['url','method','label'].includes(k)))
    throw new Error('Unsupported siege request fields');
  if(item.method!==undefined && (typeof item.method!=='string'||item.method.toUpperCase()!=='GET'))
    throw new Error('Unsupported siege request method. Use GET or provide a native Siege URL file.');
  if(item.label!==undefined && (typeof item.label!=='string'||!item.label.trim()))
    throw new Error('Invalid siege request label');
  const target=item.url;
  if(typeof target!=='string'||unsafeUrlText.test(target)||!/^https?:\/\/[^/]/i.test(target))
    throw new Error('Invalid siege URL');
  const url=URL.parse(target);
  if(!url||url.username||url.password)throw new Error('Invalid siege URL');
  return target;
}
class Siege implements LifecycleInstance {
  private child?:ChildProcess;private done=false;private code:number|null=null;private signalName:NodeJS.Signals|null=null;private failure?:Error;private drained=false;
  private planMs=0;private deadline=Infinity;private stuck=false;
  private readonly partitionId=randomUUID();
  private concurrency=1;
  private binary='';private dir='';private args:string[]=[];private env:NodeJS.ProcessEnv={};
  constructor(private readonly config:Obj){}
  async prepare(context:LifecycleContext){
    const allowed=['executor','scenario','scenarioId','scenario-id','scenarioName','projectDir','artifactsDir','moduleSettings','captureErrorBodies','delay','start-at','concurrency','iterations','hold-for','rc-file'];
    const extra=Object.keys(this.config).filter(k=>!allowed.includes(k));if(extra.length)throw new Error(`Unsupported siege execution fields: ${extra.join(', ')}`);
    if(typeof this.config.scenarioId!=='string'||!this.config.scenarioId)throw new Error('siege requires scenarioId');
    const scenario=mapping(this.config.scenario,'scenario');const unknown=Object.keys(scenario).filter(k=>!['script','requests','headers','think-time','variables'].includes(k));if(unknown.length)throw new Error(`Unsupported siege scenario fields: ${unknown.join(', ')}`);
    if(scenario.script!==undefined && (typeof scenario.script!=='string'||!scenario.script))throw new Error('Invalid siege URL file');
    const settings=mapping(this.config.moduleSettings,'moduleSettings');if(Object.keys(settings).some(k=>k!=='path'&&k!=='cmdline'))throw new Error('Unsupported siege module option');
    if(settings.cmdline!==undefined&&(typeof settings.cmdline!=='string'||/[\0\r\n]/.test(settings.cmdline)))throw new Error('Invalid siege cmdline');
    const extraArgs=settings.cmdline?settings.cmdline.split(' '):[];
    const project=typeof this.config.projectDir==='string'?this.config.projectDir:process.cwd();
    const binary=settings.path??process.env.MINIPERF_SIEGE_PATH??(await ensureClassic('siege',{signal:context.signal})).binary;if(typeof binary!=='string'||!binary)throw new Error('Invalid siege executable');this.binary=binary;
    const concurrency=positive(this.config.concurrency,1,'concurrency');
    const hold=this.config['hold-for'];
    if(hold==='')throw new Error('Invalid siege hold-for');
    const duration=durationMs(hold);
    if(this.config.iterations===undefined && !duration)
      throw new Error('siege requires iterations or a positive hold-for');
    const limit=this.config.iterations===undefined
      ? ['--time',`${Math.ceil(duration/1000)}S`]
      : ['--reps',String(positive(this.config.iterations,1,'iterations'))];
    if(this.config.iterations===undefined)this.planMs=Math.ceil(duration/1000)*1000;
    const root=resolve(typeof this.config.artifactsDir==='string'?this.config.artifactsDir:tmpdir());await mkdir(root,{recursive:true});this.dir=await mkdtemp(join(root,'siege-'));
    this.concurrency=concurrency;
    let rc=join(this.dir,'siegerc');
    if(this.config['rc-file']!==undefined){
      const path=this.config['rc-file'];
      if(typeof path!=='string'||!path.trim())throw new Error('Invalid siege rc-file');
      rc=resolve(project,path);
      if(!(await stat(rc)).isFile())throw new Error('siege rc-file must be a file');
    }else await writeFile(rc,'verbose = true\nprotocol = HTTP/1.1\ncsv = true\ntimestamp = false\nfullurl = true\ndisplay-id = true\nshow-logfile = false\nlogging = false\n',{mode:0o600});
    let file:string;
    if(typeof scenario.script==='string'){file=resolve(project,scenario.script);if(!(await stat(file)).isFile())throw new Error('siege URL file must be a file');}
    else {
      if(!Array.isArray(scenario.requests)||!scenario.requests.length)throw new Error('siege requires URL requests');
      const variables=Object.entries(mapping(scenario.variables,'variables')).map(([name,value])=>{
        if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)||!['string','number','boolean'].includes(typeof value)||unsafeUrlText.test(String(value)))
          throw new Error('Invalid siege variable');
        return name+'='+value;
      });
      const requests=scenario.requests.map(value=>typeof value==='string'?{url:value}:mapping(value,'siege request'));
      const urls=requests.map(siegeUrl);
      if(requests.some(item=>'label' in item))
        await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'siege',severity:'warning',
          message:'Siege uses observed URLs as labels. Request labels are ignored.'});
      file=join(this.dir,'urls.txt');await writeFile(file,[...variables,...urls].join('\n')+'\n',{mode:0o600});
    }
    const headers=mapping(scenario.headers,'headers');for(const [k,v] of Object.entries(headers))if(!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(k)||typeof v!=='string'||/[\r\n]/.test(v))throw new Error('Invalid siege header');
    const delay=scenario['think-time']===undefined?0:durationMs(scenario['think-time']);
    this.args=['--concurrent',String(concurrency),...limit,...(delay>0?['--delay',String(delay/1000)]:['--benchmark']),'--file',file,...Object.entries(headers).flatMap(([k,v])=>['--header',`${k}: ${v}`]),...extraArgs];
    // Siege keeps its cookie jar in ~/.siege. A settings file of the user may name $(HOME), so the home changes only without one.
    this.env={...process.env,SIEGERC:rc,TZ:'UTC',...(this.config['rc-file']===undefined&&{HOME:this.dir})};
    if(this.config.captureErrorBodies===true)await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'siege',message:'Siege output does not contain failed-exchange bodies'});
  }
  async startup(context:LifecycleContext){if(context.signal.aborted)throw context.signal.reason??new Error('Run aborted');const out=openSync(join(this.dir,'stdout.log'),'w',0o600),err=openSync(join(this.dir,'stderr.log'),'w',0o600);try{this.child=spawn(this.binary,this.args,{cwd:this.dir,env:this.env,stdio:['ignore',out,err],detached:process.platform!=='win32'});if(this.planMs)this.deadline=performance.now()+this.planMs+endGraceMs;this.child.once('error',e=>{this.failure=e;});this.child.once('close',(code,signal)=>{this.code=code;this.signalName=signal;this.done=true;});}finally{closeSync(out);closeSync(err);}}
  async check(context:LifecycleContext){
    if(!this.done){
      if(!this.stuck&&this.child?.pid&&performance.now()>this.deadline){this.stuck=true;this.kill('SIGKILL');}
      return false;
    }
    if(this.failure)throw new Error(`Failed to start siege: ${this.failure.message}`);
    if(!this.drained){
      this.drained=true;
      const path=join(this.dir,'stdout.log');
      if((await stat(path)).size>64*1024*1024)throw new Error('siege output exceeds 64 MiB limit');
      const ref=typeof this.config.scenarioName==='string'?this.config.scenarioName:undefined;
      let seen=0;
      let data=await readFile(path);
      // A killed Siege leaves its last row half written.
      if(this.signalName==='SIGKILL')data=data.subarray(0,data.lastIndexOf(10)+1);
      for(const row of siegeSamples(data,this.config.scenarioId as string,ref,this.env.HOME)){
        context.signal.throwIfAborted();
        await context.emit({...row,concurrency:this.concurrency,partitionId:this.partitionId});
        seen++;
      }
      if(this.stuck){
        const late=`Siege did not end ${endGraceMs/1000} seconds after its planned time, so MiniPerf stopped it`;
        if(!seen)throw new Error(`${late}. It had not saved any results; see ${this.dir}`);
        await context.emit({kind:'diagnostic',severity:'warning',timestamp:Date.now(),executor:'siege',message:`${late}. Its last requests (up to 4 KB of results) can be missing.`});
      }
      if(!seen&&this.code===0)throw new Error('siege completed without per-request result records');
    }
    if(this.code!==0&&!this.stuck)throw new Error(`siege exited ${this.code??`on ${this.signalName}`}; see ${this.dir}`);return true;
  }
  async postProcess(context:LifecycleContext){
    if(!this.done||this.drained)return;
    if(!context.signal.aborted){await this.check(context);return;}
    // An interrupted run still reports the requests siege completed. The stop itself already decides
    // the verdict, so the stopped process is not a second failure.
    await this.check({...context,signal:AbortSignal.timeout(10_000)}).catch(error=>context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'siege',message:`Interrupted siege results: ${(error as Error).message}`}));
  }
  private kill(signal:NodeJS.Signals){try{if(process.platform!=='win32')process.kill(-this.child!.pid!,signal);else this.child!.kill(signal);}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}}
  // Siege flushes its buffered result rows on SIGINT; SIGTERM discards them.
  async shutdown(){if(!this.child||this.done||!this.child.pid)return;const child=this.child;this.kill('SIGINT');await new Promise<void>(resolve=>{if(this.done)return resolve();const timer=setTimeout(()=>{try{this.kill('SIGKILL');}catch{}},3000);child.once('close',()=>{clearTimeout(timer);resolve();});});}
}
export const siegeExecutor:LifecycleModule={create(config){const engine=new Siege(mapping(config,'siege execution'));return masksItsFiles(engine,()=>engine['dir']);}};
