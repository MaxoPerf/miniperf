import {masksItsFiles} from '../load/mask-files.js';
import {execFile,spawn,type ChildProcess} from 'node:child_process';
import {classicVersions} from '../../installers/classic.js';
import {ensureClassic} from '../../installers/runtimes.js';
import {closeSync,openSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,readdir,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {SaxesParser} from 'saxes';
import {randomBytes,randomUUID} from 'node:crypto';
import type {LifecycleContext,LifecycleInstance,LifecycleModule} from '@maxoperf/miniperf-sdk';
import {tsungProtocolRecords} from '../import-tsung.js';
import {durationMs,mapping} from '../../plan.js';
type Obj=Record<string,unknown>;
const xml=(value:string)=>value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
function seconds(value:unknown,field:string){
  const ms=durationMs(value);
  if(!Number.isSafeInteger(ms)||ms<0||ms%1000)throw Error('tsung '+field+' requires whole seconds');
  return ms/1000;
}

function thinkTime(item:Obj,fallback=0){
  if(Object.hasOwn(item,'think-time')&&Object.hasOwn(item,'thinkTime'))
    throw Error('Use only one tsung thinkTime or think-time setting');
  const value=Object.hasOwn(item,'thinkTime')?item.thinkTime:item['think-time'];
  return value===undefined?fallback:seconds(value,'think-time');
}

function loadPhase(config:Obj) {
  const arrivals=config.concurrency===undefined?1:config.concurrency;
  if(typeof arrivals!=='number'||!Number.isSafeInteger(arrivals)||arrivals<1||arrivals>10000)
    throw Error('tsung concurrency requires 1 to 10000 user arrivals per second');
  const duration=seconds(config['hold-for'],'hold-for');
  if(!duration)throw Error('tsung requires a positive hold-for');
  // At the limit Tsung 1.8 stops without writing its last two seconds of records. After the last
  // session it needs about six seconds to end by itself, and then it writes all of them. Users arrive
  // for `duration`; ten more seconds let short sessions end that way. A ramp-up only extends the limit.
  const limit=config['ramp-up']===undefined?'':` duration="${duration+seconds(config['ramp-up'],'ramp-up')+10}" unit="second"`;
  return `<load${limit}><arrivalphase phase="1" duration="${duration}" unit="second"><users interarrival="${1/arrivals}" unit="second"/></arrivalphase></load>`;
}

// Locate structural boundaries, preserving DTD, comments and native session data.
function nativePlan(source:string,phase?:string) {
  const parser=new SaxesParser();
  let depth=0,start=-1,end=-1,insert=-1;
  let local=false,clients=0;
  parser.on('error',()=>{throw Error('Invalid native tsung XML');});
  parser.on('xmldecl',decl=>{
    if(phase&&decl.encoding&&!/^utf-8$/i.test(decl.encoding))throw Error('tsung overrides require UTF-8 XML');
  });
  parser.on('opentag',tag=>{
    if(depth===0){
      local=tag.attributes.dumptraffic==='protocol_local';
      if(tag.name!=='tsung'||(!local&&tag.attributes.dumptraffic!=='protocol')||tag.attributes.backend!=='text')
        throw Error('Native tsung XML requires dumptraffic="protocol" or "protocol_local" and backend="text"');
    }
    // Remote clients would leave their local dumps outside our artifact directory.
    if(local&&tag.name==='client'){
      clients++;
      const {host,type,use_controller_vm}=tag.attributes;
      if(host!=='localhost'||use_controller_vm!=='true'||(type!==undefined&&type!=='machine'))
        throw Error('Tsung protocol_local requires a localhost client with use_controller_vm="true"');
    }
    if(depth===1&&tag.name==='load'){
      if(start!==-1)throw Error('Duplicate tsung load section');
      start=source.lastIndexOf('<',parser.position-1);
    }
    depth++;
  });
  parser.on('closetag',tag=>{
    depth--;
    if(depth!==1)return;
    if(tag.name==='load')end=parser.position;
    if(tag.name==='servers'||(tag.name==='monitoring'&&insert!==-1))insert=parser.position;
  });
  parser.write(source).close();
  if(local&&clients!==1)throw Error('Tsung protocol_local requires exactly one controller client');
  if(!phase)return source;
  if(insert===-1)throw Error('Native tsung load override requires servers');
  return source.slice(0,start===-1?insert:start)+phase+source.slice(end===-1?insert:end);
}

function headers(input:unknown) {
  const fields=new Map<string,string>();
  for(const [name,value] of Object.entries(mapping(input,'tsung headers'))){
    const key=name.toLowerCase();
    if(!/^[a-z0-9!#$%&'*+.^_|~-]+$/i.test(name)||fields.has(key)||
      ['host','content-length','transfer-encoding'].includes(key)||
      typeof value!=='string'||!/^[\x20-\x7e]*$/.test(value))
      throw Error('Invalid or duplicate tsung header');
    fields.set(key,`<http_header name="${xml(name)}" value="${xml(value)}"/>`);
  }
  return fields;
}

async function generatedPlan(scenario:Obj,phase:string,dtd:unknown,dir:string) {
  const bodies:string[]=[];
  if(typeof dtd!=='string'||!dtd)throw Error('Invalid tsung DTD');
  if(!Array.isArray(scenario.requests)||!scenario.requests.length)throw Error('tsung requires HTTP requests');
  const defaults=headers(scenario.headers);
  const pause=thinkTime(scenario);
  let origin:string|undefined;
  const requests=scenario.requests.map(value=>{
    const item=typeof value==='string'?{url:value}:mapping(value,'tsung request');
    if(Object.keys(item).some(k=>!['url','label','method','headers','body','think-time','thinkTime'].includes(k)))
      throw Error('Unsupported tsung request fields');
    if(typeof item.url!=='string'||!URL.canParse(item.url))throw Error('Invalid tsung URL');
    const url=new URL(item.url);
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash||url.href.includes(';'))
      throw Error('Invalid tsung URL');
    origin??=url.origin;
    if(origin!==url.origin)throw Error('Generated tsung requests require a single origin');
    const method=item.method===undefined?'GET':typeof item.method==='string'?item.method.toUpperCase():'';
    if(!['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(method))throw Error('Unsupported tsung method');
    let contents='';
    if(item.body!==undefined){
      if(!['POST','PUT','PATCH','DELETE'].includes(method)||typeof item.body!=='string'||
        /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(item.body)||/[\ud800-\udfff]/u.test(item.body))
        throw Error('tsung requires a text body for POST, PUT, PATCH or DELETE');
      // Tsung's inline attribute collapses whitespace and interprets code
      // points as bytes. A private body file preserves the authored UTF-8.
      const path=join(dir,'body-'+bodies.length+'.txt');
      bodies.push(item.body);
      contents=` contents_from_file="${xml(path)}"`;
    }
    const fields=new Map([...defaults,...headers(item.headers)]);
    const think=thinkTime(item,pause);
    return `<request><http url="${xml(url.pathname+url.search)}" method="${method}" version="1.1"${contents}>${[...fields.values()].join('')}</http></request>`+
      (think?`<thinktime value="${think}" random="false"/>`:'');
  }).join('');
  for(const [index,body] of bodies.entries())
    await writeFile(join(dir,'body-'+index+'.txt'),body,{mode:0o600,flag:'wx'});
  const target=new URL(origin!),port=target.port||(target.protocol==='https:'?'443':'80');
  // In Tsung 1.8 protocol goes through ts_mon_cache's 500ms periodic flush.
  // Shutdown waits only 510ms and terminate does not flush pending rows.
  // Our sole client runs on the controller, so write directly to its local dump.
  return `<?xml version="1.0"?><!DOCTYPE tsung SYSTEM "${xml(dtd)}"><tsung loglevel="notice" version="1.0" dumptraffic="protocol_local" backend="text"><clients><client host="localhost" use_controller_vm="true"/></clients><servers><server host="${xml(target.hostname)}" port="${port}" type="${target.protocol==='https:'?'ssl':'tcp'}"/></servers>${phase}<sessions><session name="miniperf" probability="100" type="ts_http">${requests}</session></sessions></tsung>`;
}

// Tsung's second users column is the observed peak. It is not the arrival rate.
async function userStats(path:string) {
  const info=await stat(path).catch(error=>{if(error.code!=='ENOENT')throw error;});
  const peaks:{through:number;users:number}[]=[];
  const totals=new Map<string,number>();
  const responses=()=>[...totals.values()].reduce((sum,n)=>sum+n,0);
  let started:number|undefined,errors=false;
  if(!info)return {peaks,started,errors,responses:0};
  if(info.size>64*1024*1024)throw Error('tsung statistics exceed 64 MiB limit');
  let through=0;
  for(const line of (await readFile(path,'utf8')).split(/\r?\n/)){
    const dump=/^# stats: dump at (\d+)$/.exec(line);
    if(dump)through=Number(dump[1])*1000+999;
    // users_count reports the interval delta and the cumulative number started.
    const total=/^stats: users_count \d+ (\d+)$/.exec(line);
    if(total)started=Number(total[1]);
    // The second column of a status line is the number of responses so far. A 1xx line comes before the real one.
    const status=/^stats: ([2-5]\d\d) \d+ (\d+)$/.exec(line);
    if(status)totals.set(status[1],Number(status[2]));
    if(/^stats: error_(?:abort_max_|inet_|send |timeout |unknown)/.test(line))errors=true;
    const users=/^stats: users \d+ (\d+)$/.exec(line);
    if(users&&through&&Number.isSafeInteger(through)&&Number.isSafeInteger(Number(users[1])))
      peaks.push({through,users:Number(users[1])});
  }
  return {peaks,started,errors,responses:responses()};
}

/** What the bash script `tsung -n -i ID -f FILE -l LOGS start` passes to Erlang. MiniPerf starts its own copy this way: Windows has no bash, and the script fails in a folder with a space. */
export function erlangArguments(root:string,id:string,file:string,logs:string):string[]{
  const text=(value:string)=>`"${value.replaceAll('\\','/')}"`;
  const modules=(name:string)=>join(root,'lib','tsung',`${name}-${classicVersions.tsung}`,'ebin');
  const settings={web_gui:'false',keep_web_gui:'false',smp_disable:'true',debug_level:'5',warm_time:'1',exclude_tag:'""',config_file:text(file),log_dir:text(`${logs}/`),mon_file:'"tsung.log"'};
  return ['-smp','auto','+A','8','+K','true','-noshell','-proto_dist','inet_tcp','-sname',`tsung_controller_${id}`,'-setcookie',`tsung_${id}`,'+P','250000',
    '-kernel','inet_dist_listen_min','64000','-kernel','inet_dist_listen_max','65500','-s','tsung_controller','-pa',modules('tsung'),'-pa',modules('tsung_controller'),
    '-ssl','session_cb','ts_ssl_session_cache','-ssl','session_lifetime','600','-sasl','sasl_error_logger','false',
    ...Object.entries(settings).flatMap(([name,value])=>['-tsung_controller',name,value])];
}
class Tsung implements LifecycleInstance {
  private child?:ChildProcess;private done=false;private code:number|null=null;private signalName:NodeJS.Signals|null=null;private failure?:Error;private drained=false;
  private requestsPerUser?:number;private home?:string;
  private binary='';private dir='';private file='';private args:string[]=[];
  constructor(private readonly config:Obj){}
  async prepare(context:LifecycleContext){
    const allowed=['executor','scenario','scenarioId','scenario-id','scenarioName','projectDir','artifactsDir','moduleSettings','captureErrorBodies','delay','start-at','concurrency','hold-for','ramp-up'];
    const extra=Object.keys(this.config).filter(k=>!allowed.includes(k));if(extra.length)throw new Error(`Unsupported tsung load options: ${extra.join(', ')}`);
    if(typeof this.config.scenarioId!=='string'||!this.config.scenarioId)throw new Error('tsung requires scenarioId');
    const settings=mapping(this.config.moduleSettings,'moduleSettings');if(Object.keys(settings).some(k=>!['path','dtd'].includes(k)))throw new Error('Unsupported tsung module option');
    const chosen=settings.path??process.env.MINIPERF_TSUNG_PATH;
    const own=chosen===undefined?await ensureClassic('tsung',{signal:context.signal}):undefined;
    const binary=chosen??own!.binary;if(typeof binary!=='string'||!binary)throw new Error('Invalid tsung executable');this.binary=binary;
    const home=own?.managed?join(own.binary,'..','..',...(process.platform==='win32'?['..']:[])):undefined;
    const scenario=mapping(this.config.scenario,'scenario');
    const native=scenario.script!==undefined;
    const allowedFields=native?['script']:['requests','headers','think-time','thinkTime'];
    if(Object.keys(scenario).some(k=>!allowedFields.includes(k)))throw Error('Unsupported tsung scenario fields');
    const root=resolve(typeof this.config.artifactsDir==='string'?this.config.artifactsDir:tmpdir());await mkdir(root,{recursive:true});this.dir=await mkdtemp(join(root,'tsung-'));const logs=join(this.dir,'logs');await mkdir(logs);
    const override=this.config['ramp-up']!==undefined||this.config.concurrency!==undefined||this.config['hold-for']!==undefined;
    let generated:string|undefined;
    if(native){
      if(typeof scenario.script!=='string'||!scenario.script)throw Error('Invalid tsung XML script');
      this.file=resolve(typeof this.config.projectDir==='string'?this.config.projectDir:process.cwd(),scenario.script);
      const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await readFile(this.file));
      const text=nativePlan(source,override?loadPhase(this.config):undefined);
      if(override)generated=text;
    }else{
      generated=await generatedPlan(scenario,loadPhase(this.config),settings.dtd??process.env.MINIPERF_TSUNG_DTD??(home?join(home,'share','tsung','tsung-1.0.dtd').replaceAll('\\','/'):'/usr/share/tsung/tsung-1.0.dtd'),this.dir);
    }
    if(!native&&Array.isArray(scenario.requests))this.requestsPerUser=scenario.requests.length;
    if(generated!==undefined){
      this.file=join(this.dir,'generated.xml');await writeFile(this.file,generated,{mode:0o600});
    }
    const id=randomBytes(4).toString('hex');
    this.home=home;
    if(home)this.binary=join(home,'erlang','bin',process.platform==='win32'?'erl.exe':'erl');
    this.args=home?erlangArguments(home,id,this.file,logs):['-n','-i',id,'-f',this.file,'-l',logs,'start'];
    if(this.config.captureErrorBodies===true)await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'tsung',message:'Tsung protocol dump has no captured failed-exchange bodies'});
  }
  async startup(context:LifecycleContext){if(context.signal.aborted)throw context.signal.reason??new Error('Run aborted');const out=openSync(join(this.dir,'stdout.log'),'w',0o600),err=openSync(join(this.dir,'stderr.log'),'w',0o600);try{this.child=spawn(this.binary,this.args,{cwd:this.dir,env:{...process.env,HOME:this.dir},stdio:['ignore',out,err],detached:process.platform!=='win32'});this.child.once('error',e=>{this.failure=e;});this.child.once('close',(code,signal)=>{this.code=code;this.signalName=signal;void this.stopNames().then(()=>{this.done=true;});});}finally{closeSync(out);closeSync(err);}}
  /** On Windows the name server of Erlang (epmd) outlives the run and keeps this folder and the output of MiniPerf open. It refuses to stop while another run uses it. */
  private async stopNames(){
    if(process.platform!=='win32'||!this.home)return;
    const root=join(this.home,'erlang'),version=(await readdir(root).catch(()=>[])).find(name=>name.startsWith('erts-'));
    if(version)await new Promise<void>(resolve=>{execFile(join(root,version,'bin','epmd.exe'),['-kill'],{timeout:10_000},()=>resolve());});
  }
  async check(context:LifecycleContext){
    if(!this.done)return false;if(this.failure)throw new Error(`Failed to start tsung: ${this.failure.message}`);
    if(!this.drained){this.drained=true;const root=join(this.dir,'logs');const dirs=(await readdir(root,{withFileTypes:true})).filter(x=>x.isDirectory()).map(x=>x.name);if(dirs.length!==1){if(this.code===0)throw new Error(`Expected one tsung log directory, found ${dirs.length}`);}else{
      const parent=join(root,dirs[0]), files=(await readdir(parent)).filter(x=>x.endsWith('.dump'));let count=0,answered=0;
      const scenarioRef=typeof this.config.scenarioName==='string'?this.config.scenarioName:undefined;
      const {peaks,started,errors,responses}=await userStats(join(parent,'tsung.log')),partitionId=randomUUID();
      for(const name of files){
        const path=join(parent,name);
        if((await stat(path)).size>64*1024*1024)throw new Error('tsung protocol dump exceeds 64 MiB limit');
        for(const sample of tsungProtocolRecords(await readFile(path),this.config.scenarioId as string,scenarioRef)){
          context.signal.throwIfAborted();
          // Concurrent requests may finish out of start-time order.
          const at=sample.timestampMs as number;
          let lo=0,hi=peaks.length;
          while(lo<hi){
            const mid=Math.floor((lo+hi)/2);
            if(peaks[mid].through<at)lo=mid+1;
            else hi=mid;
          }
          await context.emit(lo<peaks.length?{...sample,partitionId,concurrency:peaks[lo].users}:sample);
          count++;
          if(sample.responseCode!==undefined)answered++;
        }
      }
      // Only generated HTTP sessions have a known, unconditional request sequence.
      if(this.code===0&&this.requestsPerUser!==undefined&&started!==undefined){
        const expected=started*this.requestsPerUser;
        if(expected!==count&&(errors||this.config['ramp-up']===undefined))throw Error(`Tsung expected ${expected} protocol records for generated sessions, found ${count}`);
      }
      if(responses>answered)await context.emit({kind:'diagnostic',severity:'warning',timestamp:Date.now(),executor:'tsung',
        message:`Tsung received at least ${responses-answered} more responses than it saved, so requests are missing from the results. It can lose its last two seconds when it is stopped or reaches a time limit.${this.config['ramp-up']===undefined?'':' The limit of this run is 10 seconds after hold-for and ramp-up.'}`});
      if(!count&&this.code===0)throw new Error('tsung completed without protocol records');
    }}
    if(this.code!==0)throw new Error(`tsung exited ${this.code??`on ${this.signalName}`}; see ${this.dir}`);return true;
  }
  async postProcess(context:LifecycleContext){
    if(!this.done||this.drained)return;
    if(!context.signal.aborted){await this.check(context);return;}
    // An interrupted run still reports the requests tsung completed. The stop itself already decides
    // the verdict, so the stopped process is not a second failure.
    await this.check({...context,signal:AbortSignal.timeout(10_000)}).catch(error=>context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'tsung',message:`Interrupted tsung results: ${(error as Error).message}`}));
  }
  async shutdown(){if(!this.child||this.done||!this.child.pid)return;const child=this.child;try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGTERM');else child.kill('SIGTERM');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}await new Promise<void>(resolve=>{if(this.done)return resolve();const timer=setTimeout(()=>{try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGKILL');else child.kill('SIGKILL');}catch{}},3000);child.once('close',()=>{clearTimeout(timer);resolve();});});}
}
export const tsungExecutor:LifecycleModule={create(config){const engine=new Tsung(mapping(config,'tsung execution'));return masksItsFiles(engine,()=>engine['dir']);}};
