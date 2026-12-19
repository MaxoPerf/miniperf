import {parseTlsBinding,tlsListener,tlsWorkerSocket,type SharedTlsBinding,type TlsListener} from './shared-tls.js';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {addAbortListener,once} from 'node:events';
import {fstatSync} from 'node:fs';
import {chmod,mkdtemp,rmdir} from 'node:fs/promises';
import {createConnection,createServer,Socket} from 'node:net';
import {TLSSocket} from 'node:tls';
import {isAbsolute,join,resolve} from 'node:path';
import {SharedOperations} from './shared-operations.js';

export type SharedBinding={path:string;token:string}|SharedTlsBinding|{fd:4};
type Identity={runId:string;runnerId:string;partition:{index:number;count:number}};
type Frame=Record<string,unknown>;
const maxBytes=1024*1024;
const failure=()=>Error('Shared coordinator unavailable or assignment rejected');
const object=(value:unknown):value is Frame=>!!value&&typeof value==='object'&&!Array.isArray(value);
const validToken=(token:unknown):token is string=>typeof token==='string'&&/^[a-f0-9]{64}$/.test(token);
const validPath=(path:unknown):path is string=>typeof path==='string'&&isAbsolute(path)&&!path.includes('\0')&&Buffer.byteLength(path)<=103;

export function validateShared(binding:SharedBinding){
  if(!object(binding))throw failure();
  if('fd' in binding){
    if(binding.fd!==4||Object.keys(binding).length!==1)throw failure();
    return;
  }
  if('tls' in binding){parseTlsBinding(binding);return;}
  if(!validPath(binding.path)||!validToken(binding.token))throw failure();
}

// One ordered duplex stream per worker. No reconnect or replay of uncertain
// increments or dequeues. Limit both individual frames and buffered writes.
function send(socket:Socket,frame:Frame){
  const line=JSON.stringify(frame,(_,value)=>{
    if(value===undefined||typeof value==='number'&&!Number.isFinite(value))throw failure();
    return value;
  })+'\n';
  if(!socket.writable||Buffer.byteLength(line)>maxBytes||socket.writableLength>4*maxBytes)throw failure();
  socket.write(line);
}

function receive(socket:Socket,accept:(frame:Frame)=>void|Promise<void>){
  let pending='';
  socket.on('error',()=>socket.destroy());
  socket.setEncoding('utf8');
  socket.on('data',async(chunk:string)=>{
    try{
      pending+=chunk;
      for(let end;(end=pending.indexOf('\n'))!==-1;){
        const line=pending.slice(0,end);
        if(Buffer.byteLength(line)>=maxBytes)throw failure();
        pending=pending.slice(end+1);
        const frame:unknown=JSON.parse(line);
        if(!object(frame))throw failure();
        // Preserve wire order during async admission, without building an
        // unbounded promise queue or blocking dispatch behind a waiting pop.
        const check=accept(frame);
        if(check){
          socket.pause();
          await check;
          if(!socket.destroyed)socket.resume();
        }
        if(socket.destroyed)return;
      }
      if(Buffer.byteLength(pending)>=maxBytes)throw failure();
    }catch{socket.destroy();}
  });
}

type Phase='join'|'dispatch'|'reply';
type Roster={
  runId:string;
  runnerIds:readonly string[];
  authorize?:(worker:Identity&{digest:string;phase:Phase},signal:AbortSignal)=>boolean|Promise<boolean>;
};
function sharedRun({runId,runnerIds:ids,authorize}:Roster){
  const runnerIds=[...ids];
  if((authorize!==undefined&&typeof authorize!=='function')||runnerIds.length<2||runnerIds.length>10000||
    new Set(runnerIds).size!==runnerIds.length||
    [runId,...runnerIds].some(id=>typeof id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id)))
    throw Error('Expected a unique worker roster for shared state');
  const tokens=runnerIds.map(()=>randomBytes(32).toString('hex'));
  const sockets=new Set<Socket>();
  const workers=new Map<number,Socket>();
  const timers=new Map<Socket,NodeJS.Timeout>();
  const stop=new AbortController();
  let state:SharedOperations|undefined;
  let revision:string|undefined;
  let ready=false;
  function abort(){
    stop.abort();
    for(const socket of sockets)socket.destroy();
    revision=undefined;
    workers.clear();
    state=undefined;
  }
  async function check(index:number,digest:string,phase:Phase){
    stop.signal.throwIfAborted();
    const deadline=new AbortController();
    const timer=setTimeout(()=>deadline.abort(),3000);
    const signal=AbortSignal.any([stop.signal,deadline.signal]);
    const worker={runId,runnerId:runnerIds[index],partition:{index,count:runnerIds.length},digest,phase};
    let cancel:ReturnType<typeof addAbortListener>|undefined;
    try{
      const allowed=await new Promise<boolean>((resolve,reject)=>{
        cancel=addAbortListener(signal,()=>reject(failure()));
        Promise.resolve(authorize!(worker,signal)).then(resolve,reject);
      });
      if(allowed!==true||signal.aborted)throw failure();
    }catch{abort();throw failure();}
    finally{
      clearTimeout(timer);
      cancel?.[Symbol.dispose]();
    }
  }
  function accept(socket:Socket,certIndex?:number){
    if(stop.signal.aborted||sockets.size>=runnerIds.length+16){socket.destroy();return;}
    sockets.add(socket);
    // A worker can retire only its own pending reads. Never replay a completed handoff.
    const waits=new Map<number,AbortController>();
    let slot=-1,digest='';
    let joined=false,finished=false,last=0,inflight=0,seen=-1;
    const timer=setTimeout(()=>socket.destroy(),30000);
    timers.set(socket,timer);
    socket.once('close',()=>{
      timers.delete(socket);
      clearTimeout(timer);
      sockets.delete(socket);
      if(joined&&!finished)abort();
    });
    receive(socket,frame=>{
      if(!joined){
        const {index,token,initial}=frame;
        if(typeof index!=='number'||!Number.isSafeInteger(index)||index<0||index>=runnerIds.length||
          (certIndex!==undefined&&certIndex!==index)||frame.runId!==runId||frame.runnerId!==runnerIds[index]||frame.count!==runnerIds.length||
          workers.has(index)||!validToken(token)||!timingSafeEqual(Buffer.from(token),Buffer.from(tokens[index])))throw failure();
        joined=true;
        if(!object(initial)||!validToken(frame.digest))throw failure();
        const key=JSON.stringify([frame.digest,initial]);
        if(revision!==undefined&&revision!==key)throw failure();
        revision=key;
        state??=new SharedOperations(initial);
        slot=index;
        digest=frame.digest;
        workers.set(index,socket);
        if(workers.size===runnerIds.length){
          const release=()=>{
            if(stop.signal.aborted)throw failure();
            ready=true;
            for(const peer of workers.values()){
              clearTimeout(timers.get(peer));
              send(peer,{id:0,result:null});
            }
          };
          if(authorize)return Promise.all(runnerIds.map((_,i)=>check(i,digest,'join'))).then(release);
          release();
        }
        return;
      }
      if(!ready||finished||!state||frame.id!==++last||(inflight>=10000&&frame.cancelWait===undefined))throw failure();
      const id=last;
      if(frame.done===true&&inflight)throw failure();
      if(authorize)return check(slot,digest,'dispatch').then(()=>dispatch(frame,id));
      dispatch(frame,id);
    });
    function dispatch(frame:Frame,id:number){
      if(!state||socket.destroyed||stop.signal.aborted)throw failure();
      if(frame.cancelWait!==undefined){
        const target=frame.cancelWait;
        if(typeof target!=='number'||!Number.isSafeInteger(target)||target<1||target>=id||Object.keys(frame).length!==2)throw failure();
        waits.get(target)?.abort();
        return; // The original request carries the result or cancellation.
      }
      if(frame.done===true){
        send(socket,{id,result:null});
        finished=true;
        socket.end();
        return;
      }
      // Service reads synchronously so a coalesced batch of requests never
      // queues a full snapshot per user. Writes advance the revision before
      // apply returns. Each socket receives each revision at most once.
      if(object(frame.operation)&&frame.operation.action==='snapshot'&&Object.keys(frame.operation).length===1){
        const marks=seen===state.revision?[]:state.snapshotMarks();
        send(socket,{id,result:seen===state.revision?null:state.snapshot(),...(marks.length&&{sensitive:marks}),
          ...(frame.waitCancellation===true&&{waitCancellation:true})});
        seen=state.revision;
        return;
      }
      inflight++;
      function reply(response:Frame){
        if(authorize)return check(slot,digest,'reply').then(()=>send(socket,response));
        send(socket,response);
      }
      const marks:string[]=[];
      const wait=object(frame.operation)&&frame.operation.timeoutMs!==undefined?new AbortController():undefined;
      if(wait)waits.set(id,wait);
      const signal=wait?AbortSignal.any([stop.signal,wait.signal]):stop.signal;
      state.apply(frame.operation,signal,values=>marks.push(...values)).then(
        result=>reply({id,result,...(marks.length&&{sensitive:marks})}),
        ()=>reply({id,error:true,...(wait?.signal.aborted&&{cancelled:true})}),
      ).catch(()=>socket.destroy()).finally(()=>{waits.delete(id);inflight--;});
    }
  }
  return {tokens:[...tokens],accept,abort};
}

export async function startJourneyTlsCoordinator(options:Roster&TlsListener){
  const {tokens,accept,abort}=sharedRun(options);
  const {server,terminate}=tlsListener(options,tokens.length,accept);
  let closing:Promise<void>|undefined;
  function close(){
    return closing??=(async()=>{
      abort();
      terminate();
      if(server.listening)await new Promise<void>(done=>server.close(()=>done()));
    })();
  }
  try{
    server.listen({host:options.host,port:options.port,exclusive:true});
    await once(server,'listening');
    server.on('error',()=>{abort();terminate();});
    const addr=server.address();
    if(!addr||typeof addr==='string')throw failure();
    return {port:addr.port,tokens,close};
  }catch{await close();throw failure();}
}

export async function startJourneyCoordinator(options:Roster&{directory:string}){
  if(process.platform==='win32')throw Error('Local coordination requires Unix sockets');
  const {tokens,accept,abort}=sharedRun(options);
  const root=await mkdtemp(join(resolve(options.directory),'mp-'));
  const path=join(root,'s');
  const server=createServer(accept);
  let closing:Promise<void>|undefined;
  function close(){
    return closing??=(async()=>{
      abort();
      if(server.listening)await new Promise<void>(done=>server.close(()=>done()));
      await rmdir(root);
    })();
  }
  try{
    if(!validPath(path))throw Error('Use a shorter coordinator directory for Unix sockets');
    server.listen(path);
    await once(server,'listening');
    await chmod(path,0o600);
    server.on('error',abort);
    return {path,tokens,close};
  }catch(error){await close();throw error;}
}

export async function connectShared(binding:SharedBinding,identity:Identity,digest:string,initial:Frame,signal:AbortSignal,
  onSensitive?:(values:string[])=>void){
  validateShared(binding);
  signal.throwIfAborted();
  let socket:Socket;
  try {
    if('fd' in binding){
      if(!fstatSync(binding.fd).isSocket())throw failure();
      socket=new Socket({fd:binding.fd,readable:true,writable:true});
    }else socket='tls' in binding?tlsWorkerSocket(binding):createConnection(binding.path);
  }catch{throw failure();}
  const lost=new AbortController();
  const pending=new Map<number,{snapshot:boolean;resolve:(value:unknown)=>void;reject:(reason:Error)=>void}>();
  let seq=0,done=false;
  let snapshot:Frame|undefined;
  let waitCancellation=false;
  const cancel=addAbortListener(signal,()=>socket.destroy());
  function disconnect(){
    cancel[Symbol.dispose]();
    if(!done)lost.abort(failure());
    for(const waiter of pending.values())waiter.reject(failure());
    pending.clear();
    socket.destroy();
  }
  socket.once('close',disconnect);
  receive(socket,frame=>{
    const id=frame.id;
    if(typeof id!=='number')throw failure();
    const waiter=pending.get(id);
    if(!waiter)throw failure();
    if(frame.error!==true&&(!Object.hasOwn(frame,'result')||
      (waiter.snapshot&&!object(frame.result)&&!(frame.result===null&&snapshot))))throw failure();
    const marks=frame.sensitive??[];
    if(!Array.isArray(marks)||marks.some(mark=>typeof mark!=='string'))throw failure();
    if(marks.length)onSensitive?.(marks as string[]);
    pending.delete(id);
    if(frame.error===true)waiter.reject(frame.cancelled===true
      ?new DOMException('Shared wait exceeded drain grace','TimeoutError'):Error('Shared operation rejected or timed out'));
    else if(waiter.snapshot){
      if(!snapshot)waitCancellation=frame.waitCancellation===true;
      if(object(frame.result))snapshot=frame.result;
      waiter.resolve(snapshot);
    }else waiter.resolve(frame.result);
  });
  async function request(frame:Frame,timeout:number,retire?:AbortSignal){
    const id=seq++;
    const timer=setTimeout(()=>socket.destroy(),timeout);
    let ackTimer:ReturnType<typeof setTimeout>|undefined;
    const cancelWait=retire&&waitCancellation&&addAbortListener(retire,()=>{
      if(signal.aborted||!pending.has(id))return;
      // A stalled coordinator must not extend retirement to the original wait timeout.
      ackTimer=setTimeout(()=>socket.destroy(),10000);
      try{send(socket,{id:seq++,cancelWait:id});}
      catch{socket.destroy();}
    });
    try{
      return await new Promise<unknown>((resolve,reject)=>{
        send(socket,{...frame,id});
        pending.set(id,{resolve,reject,snapshot:object(frame.operation)&&frame.operation.action==='snapshot'});
      });
    }finally{
      clearTimeout(timer);
      clearTimeout(ackTimer);
      if(cancelWait)cancelWait[Symbol.dispose]();
    }
  }
  try{
    // Do not queue a grant or shared defaults for an unverified endpoint.
    if(socket instanceof TLSSocket){
      const handshake=AbortSignal.any([signal,lost.signal,AbortSignal.timeout(10000)]);
      await once(socket,'secureConnect',{signal:handshake}).catch(()=>{throw failure();});
      if(!socket.authorized||handshake.aborted)throw failure();
    }
    await request({runId:identity.runId,runnerId:identity.runnerId,...identity.partition,...('fd' in binding?{}:{token:binding.token}),digest,initial},30000);
  }catch(error){disconnect();throw error;}
  return {
    signal:lost.signal,
    async apply(operation:Frame,retire?:AbortSignal){
      // Check every admission. Only a pending wait can be cancelled after dispatch.
      retire?.throwIfAborted();
      const timeout=Math.min(2147483647,Number(operation.timeoutMs??0)+10000);
      // Negotiate during the initial snapshot so older relays can keep their exact join schema.
      const offer=!snapshot&&operation.action==='snapshot';
      return request({operation,...(offer&&{waitCancellation:true})},timeout,operation.timeoutMs===undefined?undefined:retire);
    },
    async finish(){
      await request({done:true},10000);
      done=true;
      socket.end();
    },
    disconnect,
  };
}
