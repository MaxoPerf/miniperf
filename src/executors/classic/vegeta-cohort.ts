import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import type {LifecycleContext} from '@maxoperf/miniperf-sdk';
import {CohortController,type WorkerContext} from '../../control.js';
import {mapping} from '../../plan.js';
import {vegetaCaptureBytes} from './vegeta-evidence.js';

type Row=Record<string,unknown>;
const run=promisify(execFile);
const recordLimit=2*1024*1024;

/** The finite admission queue owns the scenario rate. Each admitted target runs
 * to EOF in native Vegeta with one worker, including native timing and redirects. */
export class VegetaCohort {
  private readonly controller:CohortController<number>;
  private readonly initial:number;
  private readonly attackScope:string;
  private started=false;
  constructor(config:Row,private binary:string,private dir:string,private targets:string[],private redirectArgs:string[],
              private context:LifecycleContext,private emitRow:(ctx:LifecycleContext,row:Row)=>Promise<void>) {
    const {runId,sessionId,runnerId,scenarioId}=config;
    if(typeof runId!=='string' || typeof sessionId!=='string' || typeof runnerId!=='string' || typeof scenarioId!=='string')
      throw Error('Vegeta cohort requires run, session, runner and scenario identities');
    this.attackScope=JSON.stringify([runId,sessionId]);
    this.initial=Number(config.concurrency ?? 1);
    const maxWorkers=Number(mapping(config['cohort-control'],'cohort-control')['max-vus'] ?? 1);
    const maxBody=config.captureErrorBodies===true?vegetaCaptureBytes:0;
    this.controller=new CohortController({runId,sessionId,runnerId,scenarioId,maxWorkers,initialRate:Number(config.throughput),
      throughputUnit:'requests/s',cases:Array.from({length:Number(config.iterations)},(_,i)=>i),
      execute:async(index,worker)=>{
        try {await this.request(index,worker,maxBody);}
        catch(error){if(!worker.signal.aborted)this.context.reportFailure(error);throw error;}
      }});
    context.registerCohort!(this.controller,['concurrency']);
  }
  start(){this.controller.start(this.initial);this.started=true;}
  check(){return this.controller.snapshot().complete;}
  async close() {
    if(!this.started || this.check())return;
    const state=this.controller.snapshot();
    await this.controller.command({kind:'stop',mode:'force',runId:state.runId,sessionId:state.sessionId,
      correlationId:'vegeta-shutdown-'+state.revision,revision:state.revision+1,previousRevision:state.revision});
    await this.controller.finished;
  }

  private async request(index:number,worker:WorkerContext,maxBody:number) {
    const target=join(this.dir,index+'.jsonl'),gob=join(this.dir,index+'.gob');
    const name='miniperf-'+createHash('sha256').update(this.attackScope).update(worker.workerId).digest('hex').slice(0,24);
    const options={cwd:this.dir,signal:worker.signal,killSignal:'SIGKILL' as const,maxBuffer:recordLimit};
    try {
      await writeFile(target,this.targets[index%this.targets.length]+'\n',{mode:0o600});
      // Preload the target. Vegeta starts measuring before a lazy target read,
      // so waiting on a paced stdin here would contaminate native latency.
      await run(this.binary,['attack',...this.redirectArgs,'-format=json','-lazy','-workers=1','-max-workers=1','-rate=0',
        '-name='+name,'-max-body='+maxBody,'-targets='+target,'-output='+gob],options).catch(()=>{
        worker.signal.throwIfAborted();throw Error('Vegeta single-request attack failed');
      });
      if((await stat(gob)).size>recordLimit)throw Error('Vegeta single-request result exceeded the size limit');
      const {stdout}=await run(this.binary,['encode','-to=json',gob],options).catch(()=>{
        worker.signal.throwIfAborted();throw Error('Vegeta could not decode the bounded single-request result');
      });
      let rows:Row[];
      try {rows=stdout.trim().split('\n').map(line=>mapping(JSON.parse(line),'vegeta result'));}
      catch {throw Error('Invalid Vegeta single-request result');}
      const [row,eof]=rows;
      if(rows.length!==2 || row.attack!==name || row.seq!==0 || !row.url || eof.attack!==name || eof.seq!==1 ||
          eof.error!=='no targets to attack' || eof.code!==0 || eof.url!=='' || eof.method!=='')
        throw Error('Vegeta did not return one request and the native end-of-targets record');
      await this.emitRow({...this.context,emit:event=>this.context.emit({...event,workerId:worker.workerId,iteration:index})},row);
    } finally {await Promise.all([rm(target,{force:true}),rm(gob,{force:true})]);}
  }
}
