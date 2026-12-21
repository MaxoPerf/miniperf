import {createReadStream} from 'node:fs';
import {lstat,mkdir,mkdtemp,open,readdir,rm,utimes,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import type {SampleEvent} from '@maxoperf/miniperf-sdk';
import {replayGauge,type ReplayGauge} from '../replay-concurrency.js';
import {jtlDelivery,omittedReplayConnect,type JtlEvent} from './jtl-label-order.js';
import {jtlReportSecond} from './jtl-consolidation.js';

/** Largest manifest in memory at once, and the largest manifest overall. Both are positive integers; env values exist so tests can scale them down. */
export function spoolLimits(){
  const read=(name:string,fallback:number)=>{
    const raw=process.env[name];
    if(raw===undefined)return fallback;
    if(!/^[1-9]\d{0,14}$/.test(raw))throw Error(name+' must be a positive integer');
    return Number(raw);
  };
  const memory=read('MINIPERF_MANIFEST_MEMORY_EVENTS',100_000);
  return {memory,total:Math.max(memory,read('MINIPERF_MANIFEST_MAX_EVENTS',10_000_000))};
}

type Stored=[JtlEvent,ReplayGauge|null,number|null,boolean,'raw'|'result'|null];
const encode=(event:JtlEvent)=>JSON.stringify([event,event[replayGauge]??null,event[jtlReportSecond]??null,omittedReplayConnect.has(event),event[jtlDelivery]??null] satisfies Stored)+'\n';
function decode(line:string):SampleEvent{
  const [event,gauge,second,omitted,delivery]=JSON.parse(line) as Stored;
  if(gauge)event[replayGauge]=gauge;
  if(second!==null)event[jtlReportSecond]=second;
  if(omitted)omittedReplayConnect.add(event);
  if(delivery)event[jtlDelivery]=delivery;
  return event;
}

const staleMs=24*60*60*1000;
/** A live import refreshes its directory mtime at least this often so the stale sweep never takes it. */
const heartbeatMs=60*1000;
/** Best effort: remove spill directories a crashed import left behind. Only our own, old, real directories with our name prefix. */
export async function sweepStale(base:string,now=Date.now()){
  try{
    const uid=process.getuid?.();
    for(const name of await readdir(base)){
      if(!name.startsWith('miniperf-manifest-'))continue;
      try{
        const path=join(base,name);
        const info=await lstat(path);
        if(info.isDirectory()&&(uid===undefined||info.uid===uid)&&now-info.mtimeMs>staleMs)await rm(path,{recursive:true,force:true});
      }catch{}
    }
  }catch{}
}

/**
 * Collects manifest events and returns them in timestamp order, ties in arrival order.
 * Up to `memory` events stay in an array. A larger manifest is written as sorted runs in a
 * private temporary directory (mode 0700, files 0600) that belongs to this import alone,
 * then merged lazily, so memory stays bounded by the run count rather than the event count.
 */
export class EventSpool {
  /** Aggregate readers keep replay history in memory and cannot spill. */
  spillable=true;
  count=0;
  private rows:SampleEvent[]=[];
  private runs:string[]=[];
  private directory?:string;
  private touched=0;
  /** `base` is where runs go: MINIPERF_SPILL_DIR, else <project>/.miniperf/tmp (disk-backed), else the OS temp directory. */
  constructor(readonly memory:number,readonly total:number,private readonly project?:string){}

  get pending(){return this.rows.length;}

  get limit(){return this.spillable?this.total:this.memory;}

  async push(event:SampleEvent){
    this.rows.push(event);
    this.count++;
    if(this.spillable&&this.rows.length>=this.memory)await this.spill();
  }

  private async base(){
    const env=process.env.MINIPERF_SPILL_DIR;
    const base=env?resolve(env):this.project?join(resolve(this.project),'.miniperf','tmp'):tmpdir();
    if(env||this.project)await mkdir(base,{recursive:true,mode:0o700});
    // Keep spilled events out of version control; never replace a file the user wrote.
    if(!env&&this.project)await writeFile(join(base,'..','.gitignore'),'*\n',{flag:'wx',mode:0o600}).catch(()=>{});
    await sweepStale(base);
    return base;
  }

  /** Heartbeat: the sweep ages a directory by mtime, and a long merge writes nothing into it. */
  private async touch(){
    const directory=this.directory,now=Date.now();
    if(!directory||now-this.touched<heartbeatMs)return;
    this.touched=now;
    await utimes(directory,new Date(now),new Date(now)).catch(()=>{});
  }

  private async spill(){
    if(!this.rows.length)return;
    this.rows.sort((a,b)=>a.timestamp-b.timestamp);
    this.directory??=await mkdtemp(join(await this.base(),'miniperf-manifest-'));
    const path=join(this.directory,'run-'+this.runs.length);
    const file=await open(path,'wx',0o600);
    try{
      for(let i=0;i<this.rows.length;i+=512)await file.write(this.rows.slice(i,i+512).map(row=>encode(row as JtlEvent)).join(''));
    }finally{await file.close();}
    this.runs.push(path);
    this.rows=[];
    await this.touch();
  }

  /** Sort, then return a factory that yields the ordered events; call it once per pass. */
  async finish():Promise<()=>Iterator<SampleEvent>|AsyncIterator<SampleEvent>>{
    if(!this.runs.length){
      this.rows.sort((a,b)=>a.timestamp-b.timestamp);
      return ()=>this.rows.values();
    }
    await this.spill();
    return ()=>this.merge();
  }

  private async *merge():AsyncGenerator<SampleEvent>{
    this.touched=0;
    const inputs=this.runs.map(path=>{
      const stream=createReadStream(path,{encoding:'utf8'});
      return {stream,lines:createInterface({input:stream,crlfDelay:Infinity})[Symbol.asyncIterator]()};
    });
    const heads:(SampleEvent|undefined)[]=[];
    const advance=async(index:number)=>{
      const next=await inputs[index]!.lines.next();
      heads[index]=next.done?undefined:decode(next.value);
    };
    try{
      for(let i=0;i<inputs.length;i++)await advance(i);
      for(let n=0;;n++){
        if(n%4096===0)await this.touch();
        let best=-1;
        // Strict less-than keeps the earlier run at ties, so arrival order survives.
        for(let i=0;i<heads.length;i++)if(heads[i]&&(best<0||heads[i]!.timestamp<heads[best]!.timestamp))best=i;
        if(best<0)return;
        const event=heads[best]!;
        await advance(best);
        yield event;
      }
    }finally{for(const input of inputs)input.stream.destroy();}
  }

  async cleanup(){
    this.rows=[];this.runs=[];
    const directory=this.directory;
    this.directory=undefined;
    if(directory)await rm(directory,{recursive:true,force:true});
  }
}
