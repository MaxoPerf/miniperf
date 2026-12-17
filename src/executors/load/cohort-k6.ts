import {k6SingleWorkerRequest} from './k6-results.js';
import { recordingEnvironment } from '../../services/proxy-recorder.js';
import {randomBytes,randomUUID} from 'node:crypto';
import {spawn, type ChildProcess} from 'node:child_process';
import {closeSync, openSync} from 'node:fs';
import {mkdir, mkdtemp, open, readFile, writeFile} from 'node:fs/promises';
import {createServer, type Server, type ServerResponse} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Readable} from 'node:stream';
import {StringDecoder} from 'node:string_decoder';
import {setTimeout as sleep} from 'node:timers/promises';
import type {LifecycleContext,LifecycleInstance} from '@maxoperf/miniperf-sdk';
import {CohortController, type WorkerContext} from '../../control.js';
import {errorSignature, reasonPhrase, stableLabelCatalogId} from '../../error-identity.js';
import {redactEvidenceText} from '../../evidence.js';
import {mapping} from '../../plan.js';
import {resolveNativeTool} from '../../native-tools.js';
import {validateCohortControlConfig} from '../../schemas/control-config.js';

type Obj=Record<string,unknown>;
export type CohortRequest={url:string;method:string;body?:string;headers:Record<string,string>;label:string};
type Worker={id:string;partitionId:string;iteration:number;consoleDone?:Promise<void>;child:ChildProcess;close:Promise<{code:number|null;signal:NodeJS.Signals|null}>;file:string;offset:number;pending:string;decoder:StringDecoder;work?:ServerResponse;release?:()=>void;fail?:(e:Error)=>void;retired:boolean;completing?:boolean;closed?:{code:number|null;signal:NodeJS.Signals|null};retiring?:Promise<void>};
const MARKER = 'MP_CAPTURE:';
const PREFIX_BYTES = 262144;
// Executes inside k6. Only the failed native response is examined. The generated engine
// reads HTTP synchronously, so binary mode preserves the bytes available to this producer.
const captureScript = `import encoding from 'k6/encoding';
function boundedBody(value) {
  if (value instanceof ArrayBuffer) return {size:value.byteLength, base64:encoding.b64encode(value.slice(0,${PREFIX_BYTES}))};
  if (typeof value !== 'string') return null;
  let size=0, end=0;
  for (let i=0;i<value.length;i++) {
    const point=value.codePointAt(i);
    size+=point<128 ? 1 : point<2048 ? 2 : point<65536 ? 3 : 4;
    if (point>65535) i++;
    if (size<=${PREFIX_BYTES}) end=i+1;
  }
  return {size,base64:encoding.b64encode(value.slice(0,end))};
}
function boundedHeaders(input) {
  const headers={}; let size=0;
  for (const key of Object.keys(input || {})) {
    const value=Array.isArray(input[key]) ? input[key].join(', ') : String(input[key]);
    size+=key.length+value.length;
    if (size>16384) break;
    headers[key]=value;
  }
  return headers;
}
function capture(result,iteration,index) {
  if (result.status!==0 && result.status<400) return;
  // k6 keeps the initial request even for a response after a redirect.
  const request=result.request && result.request.url===result.url ? result.request : null;
  console.log('${MARKER}'+JSON.stringify({
    iteration,index,timestamp:Date.now(),duration:result.timings.duration,status:result.status,
    message:(result.error || ('Response code: '+result.status)).slice(0,4096),
    method:request ? request.method : '',url:result.url ? result.url.slice(0,16384) : null,
    requestHeaders:boundedHeaders(request && request.headers),responseHeaders:boundedHeaders(result.headers),
    requestBody:boundedBody(request && request.body),responseBody:boundedBody(result.status ? result.body : null)
  }));
}`;
type WireBody = {size:number;base64:string} | null;
type CapturedExchange = {
  iteration:number;index:number;timestamp:number;duration:number;status:number;message:string;method:string;url:string|null;
  requestHeaders:Record<string,string>;responseHeaders:Record<string,string>;requestBody:WireBody;responseBody:WireBody;
};
function capturedSide(headers:Record<string,string>, capture:WireBody) {
  const body=capture===null ? null : Buffer.from(capture.base64,'base64');
  return {headers,body,original_bytes:capture?.size,body_content_type:Object.entries(headers).find(([key])=>key.toLowerCase()==='content-type')?.[1]??null,
    body_availability:body===null?'unavailable':body.length?'captured':'known_empty'};
}
function positive(value:unknown,name:string,max=100000):number {if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1||value>max)throw new Error(`${name} must be a positive integer no greater than ${max}`);return value;}
/** An explicitly selected, finite, generated HTTP workload; each worker owns one persistent k6 process. */
export class CohortK6 implements LifecycleInstance {
  private controller?:CohortController<number>;
  private server?:Server;
  private workers=new Map<string,Worker>();
  private dir='';private origin='';private token=randomBytes(32).toString('hex');private binary='';private env:NodeJS.ProcessEnv={};private context?:LifecycleContext;
  private disableNativeApi=false;
  private requests:CohortRequest[]=[];private iterations=0;private initial=0;private maximum=0;private script='';private stopped=false;private started=false;
  constructor(private readonly config:Obj,private readonly owner:LifecycleContext,private readonly parse:(value:Obj)=>CohortRequest[]){}
  async prepare(context:LifecycleContext):Promise<void>{
    const supported=['executor','scenario','scenarioId','scenario-id','scenarioName','scenario-ref','scenarioRef','artifactStem','projectDir','artifactsDir','moduleSettings','captureErrorBodies','env','runId','sessionId','runnerId','delay','start-at','concurrency','iterations','cohort-control'];
    const unknown=Object.keys(this.config).filter(k=>!supported.includes(k));if(unknown.length)throw Error(`Unsupported cohort execution options: ${unknown.join(', ')}`);
    if(!this.owner.registerCohort)throw Error('k6 cohort mode requires a cohort control registry');
    for(const key of ['scenarioId','runId','sessionId','runnerId'])if(typeof this.config[key]!=='string'||!this.config[key])throw Error(`Cohort requires ${key}`);
    const problems=validateCohortControlConfig({...this.config,executor:'k6'});if(problems.length)throw Error(problems.join('; '));
    const opts=mapping(this.config['cohort-control'],'cohort-control');if(Object.keys(opts).some(k=>k!=='max-vus'))throw Error('Unsupported cohort-control option');
    this.maximum=positive(opts['max-vus'],'max-vus',1000);this.initial=positive(this.config.concurrency??1,'concurrency',this.maximum);this.iterations=positive(this.config.iterations,'iterations');
    this.requests=this.parse(mapping(this.config.scenario,'scenario'));if(this.requests.some(r=>['miniperf-internal','miniperf-boundary'].includes(r.label)))throw Error('Reserved cohort sample label');
    const childEnv:NodeJS.ProcessEnv={...process.env};for(const [key,value] of Object.entries(mapping(this.config.env,'execution env'))){if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)||!['string','number','boolean'].includes(typeof value))throw Error('Invalid execution environment entry');childEnv[key]=String(value);}
    const settings=mapping(this.config.moduleSettings,'moduleSettings');const unknownSettings=Object.keys(settings).filter(k=>!['path','cache-dir','mirror','proxy','downloads-disabled','disable-native-api'].includes(k));if(unknownSettings.length)throw Error(`Unsupported k6 module options: ${unknownSettings.join(', ')}`);
    if (settings['disable-native-api']!==undefined && typeof settings['disable-native-api']!=='boolean') throw Error('disable-native-api must be boolean');
    this.disableNativeApi=settings['disable-native-api']===true;
    const str=(key:string)=>{const value=settings[key];if(value!==undefined&&typeof value!=='string')throw Error(`${key} must be a string`);return value as string|undefined;};
    const tool=await resolveNativeTool('k6',{configuredPath:str('path'),cacheDir:str('cache-dir'),mirror:str('mirror'),proxy:str('proxy'),downloadsDisabled:settings['downloads-disabled']===true,env:childEnv,signal:context.signal});this.binary=tool.path;this.env=recordingEnvironment(context,tool.env);
    const root=typeof this.config.artifactsDir==='string'?this.config.artifactsDir:tmpdir();await mkdir(root,{recursive:true});this.dir=await mkdtemp(join(root,'k6-cohort-'));
    this.script=join(this.dir,'worker.js');
    const capture=this.config.captureErrorBodies===true;
    const workload=this.requests.map((r,index)=>{
      const params={headers:r.headers,tags:{name:r.label},...(capture&&{responseType:'binary'})};
      const call=`http.request(${JSON.stringify(r.method)},${JSON.stringify(r.url)},${JSON.stringify(r.body??null)},${JSON.stringify(params)})`;
      return capture ? `capture(${call},admission.iteration,${index});` : `${call};`;
    }).join('\n');
    await writeFile(this.script,`import http from 'k6/http'; import exec from 'k6/execution';
${capture ? captureScript : ''}
export const options={vus:1,duration:'24h',noCookiesReset:true};
const call=(path)=>http.post(__ENV.MINIPERF_COHORT_ORIGIN+path,JSON.stringify({id:__ENV.MINIPERF_COHORT_ID,token:__ENV.MINIPERF_COHORT_TOKEN}),{tags:{name:path==='/barrier'?'miniperf-boundary':'miniperf-internal'},responseType:'text',timeout:'1h'});
export default function(){
  const work=call('/work');
  if(work.status!==200)throw Error('Cohort admission failed');
  const admission=JSON.parse(work.body);
  if(admission.stop){exec.test.abort('Cohort worker retired');return;}
  ${workload}
  const barrier=call('/barrier');if(barrier.status!==200)throw Error('Cohort boundary failed');
  const done=call('/done');if(done.status!==200)throw Error('Cohort result delivery failed');
}
`,{mode:0o600});
    this.context=context;
    this.controller=new CohortController({runId:String(this.config.runId),sessionId:String(this.config.sessionId),runnerId:String(this.config.runnerId),scenarioId:String(this.config.scenarioId),cases:Array.from({length:this.iterations},(_,i)=>i),maxWorkers:this.maximum,throughputUnit:'iterations/s',execute:async(iteration,worker)=>this.execute(worker,iteration),retire:async worker=>this.retire(worker)});
    context.registerCohort!(this.controller,['concurrency','pause','resume','stop']);
  }
  async startup(context:LifecycleContext):Promise<void>{
    this.context=context;this.server=createServer((req,res)=>{void this.route(req,res).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end();});});
    await new Promise<void>((resolve,reject)=>{this.server!.once('error',reject);this.server!.listen(0,'127.0.0.1',()=>resolve());});
    const address=this.server.address();if(!address||typeof address==='string')throw Error('Cannot start cohort bridge');this.origin=`http://127.0.0.1:${address.port}`;
    this.controller!.start(this.initial);this.started=true;
  }
  private async route(req:import('node:http').IncomingMessage,res:ServerResponse):Promise<void>{
    if(req.method!=='POST'||!['/work','/barrier','/done'].includes(req.url??'')){res.writeHead(404).end();return;}
    let body='';for await(const chunk of req){body+=chunk;if(body.length>4096){res.writeHead(413).end();return;}}
    let data:{id?:string;token?:string};try{data=JSON.parse(body);}catch{res.writeHead(400).end();return;}
    const worker=this.workers.get(data.id??'');if(data.token!==this.token||!worker){res.writeHead(403).end();return;}
    if(req.url==='/barrier'){if(!worker.release){res.writeHead(409).end();return;}res.writeHead(200).end('{}');return;}
    if(req.url==='/work'){
      if(worker.work){res.writeHead(409).end();return;}
      if(worker.retired){res.writeHead(200).end('{"stop":true}');return;}
      worker.work=res;res.on('close',()=>{if(worker.work===res)worker.work=undefined;});if(worker.release){worker.work=undefined;res.writeHead(200).end(JSON.stringify({stop:false,iteration:worker.iteration}));}return;
    }
    if(!worker.release||worker.completing){res.writeHead(409).end();return;}
    worker.completing=true;
    try{await this.flushWorker(worker,this.requests.length);res.writeHead(200).end('{}');const done=worker.release;worker.release=undefined;worker.fail=undefined;done();}
    catch(error){res.writeHead(500).end();const fail=worker.fail;worker.release=undefined;worker.fail=undefined;fail?.(error instanceof Error?error:new Error('Cohort results failed'));}
    finally{worker.completing=false;}
  }
  private async execute(ctx:WorkerContext,iteration:number):Promise<void>{
    let worker=ctx.state.worker as Worker|undefined;
    if(!worker){
      const id=ctx.workerId,file=join(this.dir,`${Buffer.from(id).toString('base64url')}.jsonl`),stdoutPath=join(this.dir,`${Buffer.from(id).toString('base64url')}.stdout`),stdout=openSync(stdoutPath,'w',0o600),stderr=openSync(join(this.dir,`${Buffer.from(id).toString('base64url')}.stderr`),'w',0o600);
      // k6 gives K6_CONSOLE_OUTPUT precedence even over an empty command-line value.
      // Capture must bind console markers to the private pipe before the script executes.
      const capture=this.config.captureErrorBodies===true;
      let child:ChildProcess;try{child=spawn(this.binary,['run','--quiet',...(this.disableNativeApi?['--address','']:[]),...(this.env.K6_NO_USAGE_REPORT==='true'?['--no-usage-report']:[]),...(capture?['--console-output','','--log-output','stdout','--log-format','raw']:[]),'--out',`json=${file}`,this.script],{cwd:typeof this.config.projectDir==='string'?this.config.projectDir:process.cwd(),env:{...this.env,...(capture&&{K6_CONSOLE_OUTPUT:''}),MINIPERF_COHORT_ID:id,MINIPERF_COHORT_TOKEN:this.token,MINIPERF_COHORT_ORIGIN:this.origin},stdio:['ignore',capture?'pipe':stdout,stderr]});}finally{closeSync(stdout);closeSync(stderr);}
      let launchError:Error|undefined;child.once('error',error=>{launchError=error;});
      const close=new Promise<{code:number|null;signal:NodeJS.Signals|null}>(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
      worker={id,partitionId:randomUUID(),iteration,child,close,file,offset:0,pending:'',decoder:new StringDecoder('utf8'),retired:false};this.workers.set(id,worker);ctx.state.worker=worker;
      if (capture) {
        worker.consoleDone=this.consumeConsole(worker,child.stdout!,stdoutPath).catch(error=>{this.context!.reportFailure(error);});
      }
      void close.then(({code,signal})=>{worker!.closed={code,signal};if(worker!.fail){worker!.fail(launchError??new Error(`k6 cohort worker exited ${code??signal}`));worker!.fail=undefined;worker!.release=undefined;}});
    }
    const active=worker;active.iteration=iteration;
    if(active.closed){const error=new Error(`k6 cohort worker exited ${active.closed.code??active.closed.signal}`);this.context?.reportFailure(error);throw error;}
    try{await new Promise<void>((resolve,reject)=>{
      if(active.release){reject(Error('Concurrent cohort admission for one worker'));return;}
      active.release=resolve;active.fail=reject;
      const abort=()=>{try{active.child.kill('SIGKILL');}catch{};reject(ctx.signal.reason??Error('Cohort worker aborted'));};
      if(ctx.signal.aborted){abort();return;}ctx.signal.addEventListener('abort',abort,{once:true});
      const done=active.release;active.release=()=>{ctx.signal.removeEventListener('abort',abort);done();};
      const fail=active.fail;active.fail=error=>{ctx.signal.removeEventListener('abort',abort);fail(error);};
      if(active.work){const response=active.work;active.work=undefined;response.writeHead(200).end(JSON.stringify({stop:false,iteration}));}
    });}catch(error){if(!ctx.signal.aborted)this.context?.reportFailure(error);throw error;}
  }
  // Each native process has one consumer for its entire life. A resize never reopens its
  // stream. Retirement waits for EOF, including an exchange produced just before exit.
  private async consumeConsole(worker:Worker, input:Readable, path:string):Promise<void> {
    const log=await open(path,'a');
    const diagnostic=(message:string)=>this.context!.emit({kind:'diagnostic',timestamp:Date.now(),executor:'k6',workerId:worker.id,message});
    let pending='',discard=false;
    input.setEncoding('utf8');
    try {
      for await (const chunk of input) {
        const parts=String(chunk).split('\n');
        for (const [index,part] of parts.entries()) {
          if (!discard) pending+=part;
          if (pending.length>2*1024*1024) { pending='';discard=true;await diagnostic('Oversized k6 console record omitted'); }
          if (index===parts.length-1) break;
          if (!discard) {
            if (pending.startsWith(MARKER)) await this.emitExchange(worker,JSON.parse(pending.slice(MARKER.length)) as CapturedExchange);
            else await log.writeFile(pending+'\n');
          }
          pending='';discard=false;
        }
      }
      if (pending.startsWith(MARKER)) await diagnostic('Incomplete k6 exchange at worker exit');
      else if (pending) await log.writeFile(pending);
    } finally { await log.close(); }
  }
  private async emitExchange(worker:Worker, data:CapturedExchange):Promise<void> {
    const request=this.requests[data.index];
    if (!request || !Number.isSafeInteger(data.iteration) || data.iteration<0 || data.iteration>worker.iteration) throw Error('Invalid k6 exchange attribution');
    const label=redactEvidenceText(request.label);
    const code=String(data.status);
    await this.context!.emit({kind:'failed-exchange',timestamp:data.timestamp,workerId:worker.id,iteration:data.iteration,requestIndex:data.index,
      evidence:{scenario_id:this.config.scenarioId,scenario_ref:this.config['scenario-ref']??this.config.scenarioRef??this.config.scenarioName??this.config.scenarioId,
        executor:'k6',label_id:stableLabelCatalogId(label),sample_label:label,timestamp:data.timestamp,duration_ms:data.duration,
        response_code:code,response_message:reasonPhrase(code,data.message),error_key:errorSignature(code,reasonPhrase(code,data.message)),capture_source:'k6-generated-http',
        request:{...capturedSide(data.requestHeaders,data.requestBody),method:data.method,url:data.url},
        response:{...capturedSide(data.responseHeaders,data.responseBody),status:data.status>=100?data.status:null}}});
  }
  private async flushWorker(worker:Worker,expected:number):Promise<void>{
    let count=0, boundarySeen=false;const until=Date.now()+15000;
    while(!boundarySeen){
      if(Date.now()>until)throw Error('Timed out waiting for native k6 samples');
      let file;try{file=await open(worker.file,'r');}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT'){await sleep(20);continue;}throw e;}
      try{const size=(await file.stat()).size;if(size<worker.offset)throw Error('Cohort output truncated');const bytes=Buffer.allocUnsafe(Math.min(64*1024,Math.max(1,size-worker.offset)));while(worker.offset<size){const {bytesRead}=await file.read(bytes,0,Math.min(bytes.length,size-worker.offset),worker.offset);if(!bytesRead)break;worker.offset+=bytesRead;worker.pending+=worker.decoder.write(bytes.subarray(0,bytesRead));let boundary;while((boundary=worker.pending.indexOf('\n'))>=0){const line=worker.pending.slice(0,boundary);worker.pending=worker.pending.slice(boundary+1);if(!line)continue;const event=JSON.parse(line);if(event.type!=='Point'||event.metric!=='http_req_duration')continue;if(event.data?.tags?.name==='miniperf-boundary'){boundarySeen=true;continue;}if(event.data?.tags?.name==='miniperf-internal')continue;if(boundarySeen)throw Error('Unexpected native sample after cohort boundary');const sample=k6SingleWorkerRequest(event.data,worker.partitionId);
        await this.context!.emit({...sample,scenarioId:this.config.scenarioId,scenarioRef:this.config['scenario-ref']??this.config.scenarioRef??this.config.scenarioName??this.config.scenarioId,executor:'k6',workerId:worker.id,iteration:worker.iteration});count++;}}}finally{await file.close();}
      if(!boundarySeen)await sleep(20);
    }
    if(count<expected)throw Error('Native cohort iteration omitted request samples');
  }
  private async retire(ctx:WorkerContext):Promise<void>{
    const worker=ctx.state.worker as Worker|undefined;if(!worker)return;
    if(!worker.retiring)worker.retiring=(async()=>{worker.retired=true;if(ctx.signal.aborted){try{worker.child.kill('SIGKILL');}catch{}}else if(worker.work){const response=worker.work;worker.work=undefined;response.writeHead(200).end('{"stop":true}');}const result=await worker.close;await worker.consoleDone;if(!ctx.signal.aborted&&result.code!==108&&result.code!==0)this.context?.reportFailure(Error(`Retiring k6 worker failed: ${result.code??result.signal}`));this.workers.delete(worker.id);})();
    await worker.retiring;
  }
  async check():Promise<boolean>{return !!this.controller?.snapshot().complete && this.workers.size===0;}
  async shutdown():Promise<void>{
    if(this.stopped)return;this.stopped=true;
    if(this.started&&this.controller&&!this.controller.snapshot().complete){const snap=this.controller.snapshot();await this.controller.command({runId:snap.runId,sessionId:snap.sessionId,revision:snap.revision+1,previousRevision:snap.revision,correlationId:`shutdown-${randomBytes(8).toString('hex')}`,kind:'stop',mode:'force',deadlineMs:5000});}
    if(this.started&&this.controller)await this.controller.finished;
    if(this.server?.listening){this.server.closeAllConnections();await new Promise<void>(resolve=>this.server!.close(()=>resolve()));}
  }
}
