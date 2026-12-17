import { timingSafeEqual } from 'node:crypto';
import { chmod, lstat, unlink } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { dirname, isAbsolute } from 'node:path';
import { TextDecoder } from 'node:util';
import type { ControlCommand } from '../control.js';
import type { ActiveControlRegistry } from './registry.js';

const MAX_FRAME = 64 * 1024;
export interface ControlIpcOptions {path:string;token:string;runId:string;runnerId:string;requestTimeoutMs?:number}
/** Caller owns a private directory and removes control secrets from the process environment. */
export async function serveControlIpc(registry:ActiveControlRegistry, options:ControlIpcOptions):Promise<{close():Promise<void>}> {
  const timeout=options.requestTimeoutMs ?? 10000;
  if (!isAbsolute(options.path) || !options.runId || !options.runnerId || typeof options.token !== 'string' || Buffer.byteLength(options.token)<16 || !Number.isInteger(timeout) || timeout<1 || timeout>30000) throw new Error('Invalid control socket configuration');
  const parent=await lstat(dirname(options.path));
  if (!parent.isDirectory() || (parent.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && parent.uid !== process.getuid())) throw new Error('Control socket directory must be private and owned by this user');
  try { await lstat(options.path); throw new Error('Control socket path already exists'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const expected=Buffer.from(options.token); const sockets=new Set<Socket>();
  const server=createServer(socket=>{
    if (sockets.size >= 64) { socket.destroy(); return; }
    sockets.add(socket); let buffer=Buffer.alloc(0); let handled=false; let sent=false;
    const abort=new AbortController();
    const send=(value:unknown)=>{
      if(sent || socket.destroyed) return; sent=true;
      let text=JSON.stringify(value)+'\n'; if(Buffer.byteLength(text)>MAX_FRAME) text=JSON.stringify({error:'Response exceeds size limit'})+'\n';
      socket.end(text);
    };
    const timer=setTimeout(()=>{abort.abort();send({error:'Request deadline exceeded'});},timeout + 250);
    socket.on('error',()=>{});
    socket.on('close',()=>{clearTimeout(timer);abort.abort();sockets.delete(socket);});
    socket.on('data',chunk=>{
      if (handled) return;
      buffer=Buffer.concat([buffer,chunk]);
      if(buffer.length>MAX_FRAME){handled=true;send({error:'Request exceeds size limit'});return;}
      const end=buffer.indexOf(10); if(end<0)return; handled=true;
      if(end!==buffer.length-1){send({error:'Only one request frame is allowed'});return;}
      void (async()=>{
        let request:Record<string,unknown>;
        try { const parsed:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,end))); if(!parsed || typeof parsed!=='object' || Array.isArray(parsed)) throw new Error(); request=parsed as Record<string,unknown>; }
        catch {send({error:'Invalid request'});return;}
        const id=typeof request.id==='string' && request.id.length<=128 ? request.id : undefined;
        const token=typeof request.token==='string'?Buffer.from(request.token):Buffer.alloc(0);
        if(token.length!==expected.length || !timingSafeEqual(token,expected)){send({id,error:'Unauthorized'});return;}
        if(!id){send({error:'Request ID is required'});return;}
        if(request.op==='targets') {
          try { await registry.refreshRevisions(); await registry.refreshSnapshots(Math.min(timeout,1000)); const targets=registry.targets().filter(target=>target.runId===options.runId && target.runnerId===options.runnerId); send({id,targets}); }
          catch {send({id,error:'Control targets unavailable'});} return;
        }
        if(request.op!=='command' || typeof request.actorId!=='string' || !request.command || typeof request.command!=='object' || Array.isArray(request.command)){send({id,error:'Invalid operation'});return;}
        const target=registry.targets().find(item=>item.actorId===request.actorId && item.runId===options.runId && item.runnerId===options.runnerId);
        const command=request.command as ControlCommand;
        if(!target || (request.registrationId!==undefined && request.registrationId!==target.registrationId) || command.runId!==options.runId || command.sessionId!==target.sessionId || command.selector?.runnerId && command.selector.runnerId!==options.runnerId){send({id,error:'Control scope does not match'});return;}
        if(typeof command.kind!=='string' || !['concurrency','pause','resume','stop','throughput','properties','config-file'].includes(command.kind)){send({id,error:'Unsupported control operation'});return;}
        if(command.deadlineMs!==undefined && (!Number.isFinite(command.deadlineMs) || command.deadlineMs<0 || command.deadlineMs>timeout)){send({id,error:'Invalid command deadline'});return;}
        const bounded={...command,deadlineMs:command.deadlineMs ?? timeout};
        try {const receipt=await registry.command(request.actorId,bounded,abort.signal);send({id,receipt});}
        catch {send({id,error:'Control operation failed'});}
      })();
    });
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.path,()=>{server.off('error',reject);resolve();});});
  try { await chmod(options.path,0o600); }
  catch(error) {server.close();await unlink(options.path).catch(()=>{});throw error;}
  const owned=await lstat(options.path); let closing:Promise<void>|undefined;
  return {close(){
    if(closing)return closing;
    closing=(async()=>{
      for(const socket of sockets) socket.destroy();
      await new Promise<void>(resolve=>server.close(()=>resolve()));
      try {const current=await lstat(options.path);if(current.isSocket() && current.ino===owned.ino && current.dev===owned.dev) await unlink(options.path);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    })(); return closing;
  }};
}
