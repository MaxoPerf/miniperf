import { open } from 'node:fs/promises';
import { join } from 'node:path';

/** Retain the native process status through scheduler cleanup without parsing CLI text. */
export class K6Exit extends Error {
  constructor(readonly code:number, readonly scenarioId:string, readonly directory:string, readonly portableFailure=false) {
    super(`k6 exited ${code}; see ${directory}`);
  }
}

// k6 reports the same code for init, setup, iterations and teardown. Only the
// iteration diagnostic ends in a JS frame. Unknown phase must not make an
// early abort tolerable when another worker continues.
async function outsideIteration(directory:string):Promise<boolean> {
  const file=await open(join(directory,'stderr.log'),'r');
  try {
    const size=(await file.stat()).size;
    const tail=Buffer.alloc(Math.min(size,64*1024));
    const {bytesRead}=await file.read(tail,0,tail.length,size-tail.length);
    const lines=tail.toString('utf8',0,bytesRead).split('\n');
    if(size>tail.length) lines.shift();
    for(const line of lines.reverse()){
      const match=/^time="[^"]+" level=(?:error|fatal) msg="((?:[^"\\]|\\.)*)"(.*)$/.exec(line);
      if(!match || /\ssource=console\b/.test(match[2])) continue;
      if(match[1].startsWith('could not initialize')) return true;
      if(!match[1].startsWith('test aborted')) continue;
      const at = match[1].lastIndexOf(' at ');
      if (at < 0) return true;
      const frame = match[1].slice(at+4);
      const position = frame.slice(frame.lastIndexOf(' (')+1);
      return match[2].includes('hint="error while initializing') ||
        !/^\(?(?:\S+:\d+:\d+\(\d+\)|native)\)?$/.test(position);
    }
    return true;
  } finally { await file.close(); }
}

/** Private worker IPC. No user-authored text or filesystem paths cross this boundary. */
export async function reportK6Exit(error:K6Exit) {
  if(!process.send || !process.connected) return;
  const message={
    type:'miniperf.k6.exit.v1',scenarioId:error.scenarioId,code:error.code,
    ...(error.code===99 && error.portableFailure && {portableFailure:true}),
    ...(error.code===108 && {outsideIteration:await outsideIteration(error.directory).catch(()=>true)}),
  };
  await new Promise<void>(resolve=>{
    try {
      process.send!(message, (failure:Error|null)=>{
        if(failure) process.stderr.write('Could not deliver the k6 exit status to the worker.\n');
        resolve();
      });
    } catch {
      process.stderr.write('Could not deliver the k6 exit status to the worker.\n');
      resolve();
    }
  });
}
