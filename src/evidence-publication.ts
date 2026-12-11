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

  constructor(private readonly path:string,private readonly interval:number,private readonly snapshot:()=>ErrorBodyItem[],
    private readonly stats:{publications:number;publishFailures:number}) {
    if (!Number.isSafeInteger(interval) || interval<0 || interval>2147483647) throw new RangeError('Invalid evidence publication interval');
  }
  assertOpen():void { if (this.closed) throw new Error('Evidence store is closed'); }
  changed():void { this.revision++; this.schedule(); }
  private tmp():string { return join(dirname(this.path),`.${basename(this.path)}.${randomUUID()}.tmp`); }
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

  private replace(tmp:string, revision:number):void {
    // An explicit synchronous flush may have already published a newer version while
    // this asynchronous writer was persisting its immutable view.
    if (revision<=this.published) return;
    renameSync(tmp,this.path);
    this.published=revision;
    this.stats.publications++;
    this.warned=false;
  }
  private async writeCurrent():Promise<void> {
    const revision=this.revision;
    if (this.published===revision) return;
    // Snapshot before the first await. Subsequent record() calls replace entire slots.
    const rows=this.snapshot(),tmp=this.tmp();
    const file=await open(tmp,'wx',0o600);
    try {
      try { await file.writeFile(encode(rows));await file.sync(); }
      finally { await file.close(); }
      this.replace(tmp,revision);
    } finally { await rm(tmp,{force:true}); }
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
        const tmp=this.tmp(),file=openSync(tmp,'wx',0o600);
        try {
          try { for (const chunk of encode(this.snapshot())) writeFileSync(file,chunk);fsyncSync(file); }
          finally {closeSync(file);}
          this.replace(tmp,this.revision);
        } finally {rmSync(tmp,{force:true});}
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
