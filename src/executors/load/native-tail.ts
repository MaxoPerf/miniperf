import {constants} from 'node:fs';
import {open,type FileHandle} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';

/** Return the bytes appended to a native result file since the previous call. */
export function appendedBytes(path:string,signal:AbortSignal){
  let offset=0;
  const buffer=Buffer.alloc(65536);
  return async(consume:(chunk:Buffer)=>unknown)=>{
    let file:FileHandle;
    try{file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
    try{
      if(!(await file.stat()).isFile())throw Error('Invalid native result file');
      for(;;){
        signal.throwIfAborted();
        const {bytesRead}=await file.read(buffer,0,buffer.length,offset);
        if(!bytesRead)return;
        offset+=bytesRead;
        await consume(buffer.subarray(0,bytesRead));
      }
    }finally{await file.close();}
  };
}

/** Poll results while a native program runs. A reading error waits for the
 *  program, so the caller can judge the exit code first and no process is left. */
export async function whileRunning(running:Promise<number>,poll:()=>Promise<unknown>){
  const finished=new AbortController();
  const done=running.finally(()=>finished.abort());
  done.catch(()=>{});
  let error:unknown;
  while(!finished.signal.aborted&&!error){
    try{
      await delay(200,undefined,{signal:finished.signal});
      await poll();
    }catch(e){if(!finished.signal.aborted)error=e;}
  }
  return {code:await done,error};
}
