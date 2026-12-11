import {randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,openSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {open,rm} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import type {ErrorBodyItem} from './schemas/index.js';

// Materialized roles can repeat the same retained body. Serialize a small batch at a time
// so publication does not allocate another copy of the complete JSON document.
function* encode(rows: readonly ErrorBodyItem[]): Generator<string> {
  let batch='[';
  for (const [index,row] of rows.entries()) {
    batch+=(index?',':'')+JSON.stringify(row);
    if (batch.length>=64*1024) { yield batch; batch=''; }
  }
  yield batch+']';
}

export type EvidenceFile = {path:string; rows:ErrorBodyItem[]};
type StagedFile = {path:string; tmp:string};

export class EvidencePublication {
  private revision=0;
  private published=-1;
  private durable=-1;
  private nextAttempt=0;
  private timer?:NodeJS.Timeout;
  private active?:Promise<void>;
  private final?:Promise<void>;
  private closed=false;
  private warned=false;

  constructor(private readonly path:string,private readonly interval:number,private readonly snapshot:()=>EvidenceFile[],
    private readonly stats:{publications:number;publishFailures:number}) {
    if (!Number.isSafeInteger(interval) || interval<0 || interval>2147483647) throw new RangeError('Invalid evidence publication interval');
  }
  assertOpen():void { if (this.closed) throw new Error('Evidence store is closed'); }
  changed():void { this.revision++; this.schedule(); }
  private tmp(path:string):string { return join(dirname(path),`.${basename(path)}.${randomUUID()}.tmp`); }
  private cancelTimer():void { if (this.timer) clearTimeout(this.timer); this.timer=undefined; }
  private schedule():void {
    if (!this.interval || this.closed || this.active || this.timer || this.published===this.revision) return;
    this.timer=setTimeout(()=>{
      this.timer=undefined;
      this.nextAttempt=performance.now()+this.interval;
      this.active=this.writeCurrent().catch((error:Error)=>{
        this.stats.publishFailures++;
        if (!this.warned) {
          this.warned=true;
          const cause=(error as NodeJS.ErrnoException).code ?? error.name;
          process.emitWarning(`Live failed-exchange snapshot could not be published (${cause}); retrying`,{code:'MINIPERF_EVIDENCE_PUBLISH'});
        }
      }).finally(()=>{this.active=undefined;this.schedule();});
    },Math.max(0,this.nextAttempt-performance.now()));
    this.timer.unref();
  }

  private replace(files:StagedFile[], revision:number):void {
    // An explicit synchronous flush may have already published a newer version while
    // this asynchronous writer was persisting its immutable view.
    if (revision<=this.published) return;
    // The historical filename appears first so a sidecar always has a companion.
    for (const {tmp,path} of files) renameSync(tmp,path);
    this.published=revision;
    this.stats.publications++;
    this.warned=false;
  }
  private async writeCurrent():Promise<void> {
    const revision=this.revision;
    if (this.published===revision) return;
    // Snapshot before the first await. Subsequent record() calls replace entire slots.
    const files:StagedFile[]=[];
    try {
      for (const {path,rows} of this.snapshot()) {
        const tmp=this.tmp(path), file=await open(tmp,'wx',0o600);
        files.push({path,tmp});
        try { await file.writeFile(encode(rows)); await file.sync(); }
        finally { await file.close(); }
      }
      this.replace(files,revision);
    } finally { await Promise.all(files.map(({tmp})=>rm(tmp,{force:true}))); }
  }
  private syncDirectory():void {
    if (this.durable===this.published) return;
    if (process.platform!=='win32') {
      const directory=openSync(dirname(this.path),'r');
      try { fsyncSync(directory); } finally {closeSync(directory);}
    }
    this.durable=this.published;
  }

  /** Preserve the synchronous SDK checkpoint, including writes during live publication. */
  flush():void {
    this.cancelTimer();
    try {
      if (this.published!==this.revision) {
        const files:StagedFile[]=[];
        try {
          for (const {path,rows} of this.snapshot()) {
            const tmp=this.tmp(path),file=openSync(tmp,'wx',0o600);
            files.push({path,tmp});
            try { for (const chunk of encode(rows)) writeFileSync(file,chunk); fsyncSync(file); }
            finally { closeSync(file); }
          }
          this.replace(files,this.revision);
        } finally { for (const {tmp} of files) rmSync(tmp,{force:true}); }
      }
      this.syncDirectory();
    } catch (error) {this.stats.publishFailures++;this.schedule();throw error;}
  }

  /** Seal the ring, wait for the in-flight write, and force the newest snapshot to disk. */
  finish():Promise<void> {
    this.closed=true;
    this.cancelTimer();
    return this.final??=(async()=>{
      await this.active;
      await this.writeCurrent();
      this.syncDirectory();
    })().catch(error=>{
      this.stats.publishFailures++;
      this.final=undefined;
      throw error;
    });
  }
}
