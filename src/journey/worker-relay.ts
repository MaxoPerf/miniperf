import {addAbortListener} from 'node:events';
import type {Socket} from 'node:net';
import {parseTlsBinding,tlsWorkerSocket,type SharedTlsBinding} from './shared-tls.js';

type Identity={runId:string;runnerId:string;partition:{index:number;count:number}};

/** Own one child socket and one authenticated connection. Never reconnect an
 * uncertain dequeue or increment. The grant and TLS key stay in the supervisor. */
export function relayJourneyWorker(child:Socket,credentials:SharedTlsBinding,identity:Identity,signal:AbortSignal){
  const binding=parseTlsBinding(credentials);
  const {runId,runnerId,partition:{index,count}}=identity;
  const valid=(id:string)=>typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id);
  if(!valid(runId)||!valid(runnerId)||!Number.isInteger(index)||!Number.isInteger(count)||
     index<0||index>=count||count<2||count>10000||child.destroyed||signal.aborted)
    throw Error('Invalid shared coordinator assignment');
  let upstream:Socket|undefined;
  const cancel=addAbortListener(signal,close);
  const deadline=setTimeout(close,30000);
  const chunks:Buffer[]=[];
  let length=0,closed=false;
  function close(){
    if(closed)return;
    closed=true;
    clearTimeout(deadline);
    cancel[Symbol.dispose]();
    chunks.length=0;
    child.destroy();
    upstream?.destroy();
  }
  child.once('error',close);
  child.once('close',close);
  child.on('data',hello);
  function hello(chunk:Buffer){
    try{
      // No pipelining before the authenticated roster acknowledgement.
      length+=chunk.length;
      if(!Buffer.isBuffer(chunk)||length>1024*1024)return close();
      chunks.push(chunk);
      const end=chunk.indexOf(10);
      if(end<0)return;
      if(end!==chunk.length-1)return close();
      child.pause();
      child.off('data',hello);
      const frame=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
      chunks.length=0;
      if(frame.id!==0||frame.runId!==runId||frame.runnerId!==runnerId||frame.index!==index||frame.count!==count||
         Object.keys(frame).length!==7||typeof frame.digest!=='string'||!/^[a-f0-9]{64}$/.test(frame.digest)||
         !frame.initial||typeof frame.initial!=='object'||Array.isArray(frame.initial))return close();
      const request=JSON.stringify({...frame,token:binding.token})+'\n';
      if(Buffer.byteLength(request)>1024*1024)return close();
      const peer=upstream=tlsWorkerSocket(binding);
      peer.once('error',close);
      peer.once('close',()=>{if(!peer.readableEnded)close();});
      peer.once('secureConnect',()=>{
        if(closed||!peer.authorized)return close();
        clearTimeout(deadline);
        peer.write(request);
        peer.pipe(child);
        child.pipe(peer);
      });
    }catch{close();}
  }
  return {close};
}
