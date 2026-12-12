import {randomUUID} from 'node:crypto';
import {spawn,type ChildProcess} from 'node:child_process';
import {closeSync,openSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import type {LifecycleContext,LifecycleInstance,LifecycleModule} from '@maxoperf/miniperf-sdk';
import {durationMs,mapping} from '../../plan.js';
type Obj=Record<string,unknown>;
const positive=(v:unknown,fallback:number,label:string)=>{const n=v??fallback;if(typeof n!=='number'||!Number.isSafeInteger(n)||n<1||n>1000000)throw new Error(`${label} must be a positive integer`);return n;};
// A fresh home can make the native configuration helper print two lines on stdout
// before the first CSV record. Unrecognized output still fails the result reader.
export function siegeReportLines(output: string, home: string | undefined): string[] {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
  if (home && lines[0] === `New configuration template added to ${home}/.siege` &&
      lines[1] === 'Run siege -C to view the current settings in that file') {
    return lines.slice(2);
  }
  return lines;
}
class Siege implements LifecycleInstance {
  private child?:ChildProcess;private done=false;private code:number|null=null;private signalName:NodeJS.Signals|null=null;private failure?:Error;private drained=false;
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
    const binary=settings.path??process.env.MINIPERF_SIEGE_PATH??'siege';if(typeof binary!=='string'||!binary)throw new Error('Invalid siege executable');this.binary=binary;
    const concurrency=positive(this.config.concurrency,1,'concurrency');if(this.config.iterations===undefined&&this.config['hold-for']===undefined)throw new Error('siege requires iterations or hold-for');
    const duration=this.config['hold-for']===undefined?undefined:durationMs(this.config['hold-for']);if(duration!==undefined&&duration<=0)throw new Error('siege hold-for must be positive');
    const root=resolve(typeof this.config.artifactsDir==='string'?this.config.artifactsDir:tmpdir());await mkdir(root,{recursive:true});this.dir=await mkdtemp(join(root,'siege-'));
    this.concurrency=concurrency;
    let rc=join(this.dir,'siegerc');
    if(this.config['rc-file']!==undefined){
      const path=this.config['rc-file'];
      if(typeof path!=='string'||!path.trim())throw new Error('Invalid siege rc-file');
      rc=resolve(project,path);
      if(!(await stat(rc)).isFile())throw new Error('siege rc-file must be a file');
    }else await writeFile(rc,'verbose = true\ncsv = true\ntimestamp = false\nfullurl = true\ndisplay-id = true\nshow-logfile = false\nlogging = false\n',{mode:0o600});
    let file:string;
    if(typeof scenario.script==='string'){file=resolve(project,scenario.script);if(!(await stat(file)).isFile())throw new Error('siege URL file must be a file');}
    else {
      if(!Array.isArray(scenario.requests)||!scenario.requests.length)throw new Error('siege requires URL requests');
      const variables=Object.entries(mapping(scenario.variables,'variables')).map(([name,value])=>{
        if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)||!['string','number','boolean'].includes(typeof value)||/[\r\n\0]/.test(String(value)))
          throw new Error('Invalid siege variable');
        return name+'='+value;
      });
      const urls=scenario.requests.map(value=>{const item=typeof value==='string'?{url:value}:mapping(value,'request');if(Object.keys(item).some(k=>k!=='url')||typeof item.url!=='string')throw new Error('Unsupported siege request fields');const url=new URL(item.url);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||/[\r\n]/.test(item.url))throw new Error('Invalid siege URL');return item.url;});
      file=join(this.dir,'urls.txt');await writeFile(file,[...variables,...urls].join('\n')+'\n',{mode:0o600});
    }
    const headers=mapping(scenario.headers,'headers');for(const [k,v] of Object.entries(headers))if(!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(k)||typeof v!=='string'||/[\r\n]/.test(v))throw new Error('Invalid siege header');
    const delay=scenario['think-time']===undefined?0:durationMs(scenario['think-time']);
    this.args=['--concurrent',String(concurrency),...(this.config.iterations!==undefined?['--reps',String(positive(this.config.iterations,1,'iterations'))]:['--time',`${Math.ceil(duration!/1000)}S`]),...(delay>0?['--delay',String(delay/1000)]:['--benchmark']),'--file',file,...Object.entries(headers).flatMap(([k,v])=>['--header',`${k}: ${v}`]),...extraArgs];
    this.env={...process.env,SIEGERC:rc,TZ:'UTC'};
    if(this.config.captureErrorBodies===true)await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'siege',message:'Siege output does not contain failed-exchange bodies'});
  }
  async startup(context:LifecycleContext){if(context.signal.aborted)throw context.signal.reason??new Error('Run aborted');const out=openSync(join(this.dir,'stdout.log'),'w',0o600),err=openSync(join(this.dir,'stderr.log'),'w',0o600);try{this.child=spawn(this.binary,this.args,{cwd:this.dir,env:this.env,stdio:['ignore',out,err],detached:process.platform!=='win32'});this.child.once('error',e=>{this.failure=e;});this.child.once('close',(code,signal)=>{this.code=code;this.signalName=signal;this.done=true;});}finally{closeSync(out);closeSync(err);}}
  async check(context:LifecycleContext){
    if(!this.done)return false;if(this.failure)throw new Error(`Failed to start siege: ${this.failure.message}`);
    if(!this.drained){this.drained=true;const path=join(this.dir,'stdout.log');if((await stat(path)).size>64*1024*1024)throw new Error('siege output exceeds 64 MiB limit');const lines=siegeReportLines(await readFile(path,'utf8'),this.env.HOME);let seen=0;
      for(const line of lines){if(!line.trim())continue;const match=/^\s*\d+,HTTP\/[^,]+,(\d{3}),\s*([\d.]+),\s*(\d+),(.+),\d+,(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\s*$/.exec(line);if(!match)throw new Error('Unrecognized siege CSV result');const status=Number(match[1]),elapsed=Number(match[2])*1000,bytes=Number(match[3]),timestamp=Date.parse(match[5].replace(' ','T')+'Z');if(!Number.isFinite(elapsed)||!Number.isFinite(timestamp))throw new Error('Invalid siege result');const failure=status>=400;await context.emit({kind:'observation',timestamp,timestampMs:timestamp,scenarioId:this.config.scenarioId,...(typeof this.config.scenarioName==='string'&&{scenarioRef:this.config.scenarioName}),executor:'siege',label:match[4],sampleKind:'transaction',outcome:failure?'failed_error_code':'passed',responseCode:String(status),elapsedMs:elapsed,bytes,concurrency:this.concurrency,partitionId:this.partitionId,timingResolutionMs:10,evidenceAvailability:'unavailable',...(failure?{error:{code:String(status),message:`HTTP ${status}`}}:{})});seen++;}
      if(!seen&&this.code===0)throw new Error('siege completed without per-request result records');
    }
    if(this.code!==0)throw new Error(`siege exited ${this.code??`on ${this.signalName}`}; see ${this.dir}`);return true;
  }
  async postProcess(context:LifecycleContext){if(this.done&&!this.drained&&!context.signal.aborted)await this.check(context);}
  async shutdown(){if(!this.child||this.done||!this.child.pid)return;const child=this.child;try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGTERM');else child.kill('SIGTERM');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}await new Promise<void>(resolve=>{if(this.done)return resolve();const timer=setTimeout(()=>{try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGKILL');else child.kill('SIGKILL');}catch{}},3000);child.once('close',()=>{clearTimeout(timer);resolve();});});}
}
export const siegeExecutor:LifecycleModule={create(config){return new Siege(mapping(config,'siege execution'));}};
