import {execFile,type ChildProcess} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

const host={
  platform:process.platform,
  taskkill:(pid:number)=>new Promise<void>((resolve,reject)=>{
    execFile('taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,timeout:5000},error=>error?reject(error):resolve());
  }),
};

/** POSIX callers launch the child as leader of a dedicated process group. */
export async function stopChild(child:ChildProcess, closed:Promise<unknown>, graceMs:number, system=host):Promise<void> {
  const pid=child.pid;
  if (!pid) { await closed; return; }
  if (system.platform==='win32') {
    if (child.exitCode===null && child.signalCode===null) {
      // Windows signals reach only the direct child. End its tree while the parent links still exist.
      await system.taskkill(pid).catch(()=>child.kill('SIGKILL'));
    }
    // Orphans of an exited launcher can hold the pipes open and stall `close`.
    const timer=setTimeout(()=>{for(const pipe of [child.stdin,child.stdout,child.stderr])pipe?.destroy();},graceMs);
    try { await closed; } finally { clearTimeout(timer); }
    return;
  }
  // A launcher can exit while a worker in its group still holds stdout open.
  // Waiting for close before signalling that group would deadlock cancellation.
  const group=-pid;
  function signalGroup(signal:NodeJS.Signals|0) {
    try { return process.kill(group,signal); }
    catch (error) { if ((error as NodeJS.ErrnoException).code==='ESRCH') return false; throw error; }
  }
  if (signalGroup('SIGTERM')) {
    // A shell launcher can close before its JVM or other workers finish.
    const deadline=performance.now()+graceMs;
    while (signalGroup(0)) {
      if (performance.now()>=deadline) { signalGroup('SIGKILL'); break; }
      await delay(25);
    }
  }
  await closed;
}
