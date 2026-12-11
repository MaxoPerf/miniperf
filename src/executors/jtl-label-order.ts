import {createReadStream} from 'node:fs';
import {appendFile,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createInterface} from 'node:readline';
import type {SampleEvent} from '@maxoperf/miniperf-sdk';
import {replayGauge,type ReplayGauge} from '../replay-concurrency.js';
import {jtlReportSecond} from './jtl-consolidation.js';

export const jtlDelivery=Symbol('CSV observation delivery');
export const omittedReplayConnect=new WeakSet<SampleEvent>();
export interface JtlEvent extends SampleEvent {
  [jtlDelivery]?:'raw'|'result';
  [replayGauge]?:ReplayGauge;
  [jtlReportSecond]?:number;
}
type Batch={lines:string[]; file?:string};
type Stored=[JtlEvent,ReplayGauge|null,number|null,boolean];

function restore(line:string):JtlEvent {
  const [event,gauge,timestamp,countConnect]=JSON.parse(line) as Stored;
  if(gauge) event[replayGauge]=gauge;
  if(timestamp!==null) event[jtlReportSecond]=timestamp;
  if(countConnect) omittedReplayConnect.add(event);
  event[jtlDelivery]='result';
  return event;
}

/** Release native reader seconds in order and retain input order within each second. */
export class JtlLabelOrder {
  private buckets=new Map<number,Batch>();
  private bytes=0;
  private directory?:string;
  constructor(private readonly memoryLimit=4*1024*1024) {}

  async add(second:number,event:JtlEvent):Promise<void> {
    let bucket=this.buckets.get(second);
    if(!bucket){bucket={lines:[]};this.buckets.set(second,bucket);}
    // Own the result before exposing the raw observation to a reporter.
    const snapshot:Stored=[event,event[replayGauge]??null,event[jtlReportSecond]??null,omittedReplayConnect.has(event)];
    const line=JSON.stringify(snapshot)+'\n';
    bucket.lines.push(line);
    this.bytes+=Buffer.byteLength(line);
    if(this.bytes<=this.memoryLimit) return;
    this.directory??=await mkdtemp(join(tmpdir(),'miniperf-jtl-'));
    for(const [second,batch] of this.buckets) {
      if(!batch.lines.length) continue;
      batch.file??=join(this.directory,String(second));
      await appendFile(batch.file,batch.lines.join(''),{mode:0o600});
      batch.lines=[];
    }
    this.bytes=0;
  }

  async release(before:number, accept:(event:JtlEvent)=>Promise<void>):Promise<void> {
    for(const second of [...this.buckets.keys()].sort((a,b)=>a-b)) {
      if(second>=before) break;
      const bucket=this.buckets.get(second)!;
      if(bucket.file) {
        const input=createReadStream(bucket.file,{encoding:'utf8'});
        try {
          for await(const line of createInterface({input,crlfDelay:Infinity})) await accept(restore(line));
        } finally {input.destroy();}
        await rm(bucket.file);
      }
      for(const line of bucket.lines) {
        this.bytes-=Buffer.byteLength(line);
        await accept(restore(line));
      }
      this.buckets.delete(second);
    }
    if(!this.buckets.size) await this.close();
  }

  async close() {
    this.buckets.clear();this.bytes=0;
    if(this.directory) await rm(this.directory,{recursive:true,force:true});
    this.directory=undefined;
  }
}
