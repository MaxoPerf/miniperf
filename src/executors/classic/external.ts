import {spawn,type ChildProcess} from 'node:child_process';
import {closeSync,openSync} from 'node:fs';
import {mkdir,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import type {LifecycleContext,LifecycleInstance,LifecycleModule} from '@maxoperf/miniperf-sdk';
import {mapping} from '../../plan.js';
type Obj=Record<string,unknown>;
function parseCommand(value:string):string[]{
  const args:string[]=[];let current='',quote='',started=false;
  for(let i=0;i<value.length;i++) {const c=value[i];
    if(quote){if(c===quote){quote='';started=true;}else if(c==='\\'&&quote==='"'){const n=value[++i];if(n===undefined)throw new Error('Invalid command escape');current+=n;}else current+=c;}
    else if(c==='"'||c==="'"){quote=c;started=true;}
    else if(/\s/.test(c)){if(started){args.push(current);current='';started=false;}}
    else if(/[;|&<>`$\r\n]/.test(c))throw new Error('Shell syntax is not supported in external commands');
    else if(c==='\\'){const n=value[++i];if(n===undefined)throw new Error('Invalid command escape');current+=n;started=true;}
    else{current+=c;started=true;}
  }
  if(quote)throw new Error('Unclosed command quote');if(started)args.push(current);if(!args.length||!args[0])throw new Error('external requires a command');return args;
}
class External implements LifecycleInstance {
  private child?:ChildProcess;private done=false;private code:number|null=null;private signalName:NodeJS.Signals|null=null;private failure?:Error;private reported=false;
  private dir='';private project='';private args:string[]=[];
  constructor(private readonly config:Obj){}
  async prepare(context:LifecycleContext){
    const allowed=['executor','scenario','scenarioId','scenario-id','scenarioName','projectDir','artifactsDir','moduleSettings','captureErrorBodies','delay','start-at','iterations','cmdline'];const extra=Object.keys(this.config).filter(k=>!allowed.includes(k));if(extra.length)throw new Error(`Unsupported external options: ${extra.join(', ')}`);
    if(typeof this.config.scenarioId!=='string'||!this.config.scenarioId)throw new Error('external requires scenarioId');if(this.config.iterations!==undefined&&this.config.iterations!==1)throw new Error('external currently supports one command invocation');
    const scenario=mapping(this.config.scenario,'scenario');if(Object.keys(scenario).length)throw new Error('external does not accept a scenario');const settings=mapping(this.config.moduleSettings,'moduleSettings');if(Object.keys(settings).length)throw new Error('Unsupported external module options');
    if(typeof this.config.cmdline!=='string'||this.config.cmdline.length>65536)throw new Error('external requires cmdline');this.args=parseCommand(this.config.cmdline);
    this.project=resolve(typeof this.config.projectDir==='string'?this.config.projectDir:process.cwd());const root=resolve(typeof this.config.artifactsDir==='string'?this.config.artifactsDir:tmpdir());await mkdir(root,{recursive:true});this.dir=await mkdtemp(join(root,'external-'));
    if(this.config.captureErrorBodies===true)await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'external',message:'External command cannot provide failed-exchange evidence'});
  }
  async startup(context:LifecycleContext){if(context.signal.aborted)throw context.signal.reason??new Error('Run aborted');const out=openSync(join(this.dir,'stdout.log'),'w',0o600),err=openSync(join(this.dir,'stderr.log'),'w',0o600);try{this.child=spawn(this.args[0],this.args.slice(1),{cwd:this.project,stdio:['ignore',out,err],detached:process.platform!=='win32'});this.child.once('error',e=>{this.failure=e;});this.child.once('close',(code,signal)=>{this.code=code;this.signalName=signal;this.done=true;});}finally{closeSync(out);closeSync(err);}}
  async check(context:LifecycleContext){if(!this.done)return false;if(this.failure)throw new Error(`Failed to start external command: ${this.failure.message}`);if(!this.reported){this.reported=true;await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'external',message:'External command completed; per-request samples and outcomes are unavailable'});}if(this.code!==0)throw new Error(`external command exited ${this.code??`on ${this.signalName}`}; see ${this.dir}`);return true;}
  async shutdown(){if(!this.child||this.done||!this.child.pid)return;const child=this.child;try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGTERM');else child.kill('SIGTERM');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}await new Promise<void>(resolve=>{if(this.done)return resolve();const timer=setTimeout(()=>{try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGKILL');else child.kill('SIGKILL');}catch{}},3000);child.once('close',()=>{clearTimeout(timer);resolve();});});}
}
export const externalExecutor:LifecycleModule={create(config){return new External(mapping(config,'external execution'));}};
