import {createSocket} from 'node:dgram';
import {open,readFile,readdir,readlink} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import type {ChildProcess} from 'node:child_process';

// The stock launch script can wait for a separate JVM. Resolve the advertised
// UDP listener against file descriptors in this specific child tree.
async function ownsListener(pid:number,port:number):Promise<boolean> {
  const tables=await Promise.all(['udp','udp6'].map(name=>readFile(`/proc/${pid}/net/${name}`,'utf8').catch(()=>'')));
  const suffix=':'+port.toString(16).toUpperCase().padStart(4,'0');
  const inodes=new Set(tables.flatMap(table=>table.trim().split('\n').slice(1)).map(line=>line.trim().split(/\s+/))
    .filter(fields=>fields[1]?.endsWith(suffix)).map(fields=>'socket:['+fields[9]+']'));
  if (!inodes.size) return false;
  const visit=[pid],seen=new Set<number>();
  for (const id of visit) {
    if (seen.has(id)) continue;
    if (seen.size>=64) return false;
    seen.add(id);
    const dir=`/proc/${id}/fd`;
    const fds=await readdir(dir).catch(()=>[]);
    for (const fd of fds) inodes.delete(await readlink(`${dir}/${fd}`).catch(()=>''));
    if (!inodes.size) return true;
    const children=await readFile(`/proc/${id}/task/${id}/children`,'utf8').catch(()=>'');
    visit.push(...children.trim().split(/\s+/).filter(Boolean).map(Number));
  }
  return false;
}

export async function shutdownJmeter(child:ChildProcess,stdout:string,closed:Promise<unknown>,termination?:AbortSignal):Promise<boolean> {
  if (process.platform!=='linux' || !child.pid || termination?.aborted) return false;
  const finished=()=>child.exitCode!==null || child.signalCode!==null;
  const file=await open(stdout,'r');
  const buffer=Buffer.alloc(16384);
  let banner;
  try {const {bytesRead}=await file.read(buffer);banner=buffer.toString('utf8',0,bytesRead);}
  finally {await file.close();}
  const match=/^Waiting for possible Shutdown\/StopTestNow\/[^\r\n]+ message on port (\d{1,5})\r?$/m.exec(banner);
  if (!match) return false;
  const port=Number(match[1]);
  if (port<1 || port>65535) return false;
  for (const action of ['Shutdown','StopTestNow']) {
    if (finished()) {await closed;return true;}
    if (!await ownsListener(child.pid,port) || finished() || termination?.aborted) return false;
    const socket=createSocket('udp4');
    try {
      await new Promise<void>((resolve,reject)=>socket.send(action,port,'127.0.0.1',err=>err?reject(err):resolve()));
    } finally {socket.close();}
    const timeout=new AbortController();
    try {
      const stopped=await Promise.race([closed.then(()=>true),delay(5000,false,{signal:termination ? AbortSignal.any([termination,timeout.signal]) : timeout.signal})]);
      if (stopped) return true;
    } finally {timeout.abort();}
  }
  return false;
}
