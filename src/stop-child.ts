import type {ChildProcess} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

/** POSIX callers launch the child as leader of a dedicated process group. */
export async function stopChild(child:ChildProcess, closed:Promise<unknown>, graceMs:number):Promise<void> {
  const pid=child.pid;
  if (!pid || child.exitCode!==null || child.signalCode!==null) { await closed; return; }
  if (process.platform==='win32') {
    child.kill('SIGTERM');
    const timer=setTimeout(()=>child.kill('SIGKILL'),graceMs);
    try { await closed; } finally { clearTimeout(timer); }
    return;
  }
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
