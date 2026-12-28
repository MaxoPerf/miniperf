import {open,type FileHandle} from 'node:fs/promises';

/** One step of one user, as a live view reads it. */
export interface StepEvent {
  v:1;ts:number;user:string;iteration:number;transaction:string;step:string;label:string;
  state:'started'|'passed'|'failed'|'skipped';elapsedMs?:number;message?:string;
  /** The address of a `go` step as the test gives it, without a user name and password, and with secrets masked. */
  url?:string;
}

/**
 * Appends one JSON object per line. Threads of one run each open the file, and a batch is one write, so lines
 * stay whole. A failed write is kept and thrown when the run closes the writer.
 */
export function stepEventWriter(path:string) {
  let file:Promise<FileHandle>|undefined,pending='',writing=Promise.resolve(),failure:unknown,timer:ReturnType<typeof setInterval>|undefined;
  function flush() {
    if(!pending)return writing;
    const batch=pending;
    pending='';
    return writing=writing.then(async()=>{await (await (file??=open(path,'a',0o600))).writeFile(batch);})
      .catch(error=>{failure??=error;});
  }
  return {
    event(event:StepEvent) {
      pending+=JSON.stringify(event)+'\n';
      if(pending.length>=32768)void flush();
      else timer??=setInterval(()=>void flush(),250).unref();
    },
    async close() {
      clearInterval(timer);
      await flush();
      await (await file)?.close();
      if(failure!==undefined)throw failure;
    },
  };
}
