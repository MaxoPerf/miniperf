import { access, appendFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LifecycleInstance } from '@maxoperf/miniperf-sdk';
import { pollRampPeer, type RampChange } from './jmx-rampup-peer.js';

type Goal = {target:number; at:number};
export function* rampGoals(initial:number, change:RampChange, nowSeconds:number):Generator<Goal> {
  if(!change.concurrency) return;
  const duration=change.ramp_up_duration*60;
  const delta=change.concurrency-initial;
  const steps=duration ? change.ramp_up_steps || Math.max(Math.abs(delta),1) : 1;
  const lower=Math.floor(nowSeconds);
  const start=nowSeconds-lower===0.5 ? lower+lower%2 : Math.round(nowSeconds);
  let previous=initial;
  for(let i=0;i<steps;i++) {
    const target=initial+Math.floor(delta/steps*(i+1)+0.5);
    if(target!==previous) yield {target,at:start+duration/steps*i};
    previous=target;
  }
}
type Binding = {file:string; current:number; pending:Promise<void>};
type Session = {bindings:Binding[]; target?:number};
const sessions=new WeakMap<AbortSignal,Session>();

// A run-owned JMeter init file watches one numeric setting. Authored plans can
// consume the same two global properties as the reference without a shell listener.
const initScript = `
import org.apache.jmeter.util.JMeterUtils;
import java.io.File;
import java.io.BufferedReader;
import java.io.FileReader;
File targetFile = new File(JMeterUtils.getProperty("miniperf.rampup.file"));
void watchRamp() {
    String previous = "";
    while (true) {
        if (targetFile.isFile()) {
            BufferedReader reader = new BufferedReader(new FileReader(targetFile));
            String target;
            try { target = reader.readLine(); } finally { reader.close(); }
            if (target != null && !target.equals(previous) && target.matches("[0-9]{1,10}")) {
                JMeterUtils.setProperty("BM_CTG_Steps", "1");
                JMeterUtils.setProperty("BM_CTG_TargetLevel", target);
                previous = target;
            }
        }
        Thread.sleep(100);
    }
}
worker = new Thread(new Runnable() { public void run() { watchRamp(); } }, "miniperf-rampup");
worker.setDaemon(true);
worker.start();
new File(targetFile.getPath() + ".ready").createNewFile();
`;
async function setTarget(binding:Binding, target:number) {
  binding.pending=binding.pending.then(async()=>{
    await writeFile(binding.file+'.next',String(target),{mode:0o600});
    await rename(binding.file+'.next',binding.file);
  });
  await binding.pending;
}
export async function bindRampJmeter(signal:AbortSignal, directory:string) {
  const session=sessions.get(signal);
  if(!session) return;
  const binding:Binding={file:join(directory,'rampup-target'),current:0,pending:Promise.resolve()};
  const init=join(directory,'rampup-init.bsh');
  await writeFile(init,initScript,{mode:0o600});
  session.bindings.push(binding);
  if(session.target!==undefined) await setTarget(binding,session.target);
  return {args:[`-Jbeanshell.init.file=${init}`,`-Jminiperf.rampup.file=${binding.file}`],
    async verify() {
      try {await access(binding.file+'.ready');}
      catch {throw new Error('JMeter ramp-up init file did not start in the native process');}
    },
    observe(value:unknown) {const n=Number(value); if(Number.isSafeInteger(n) && n>=0) binding.current=n;}};
}
export function createJmxRampup(settings:Record<string,unknown>, artifactsDir:string, output:(message:string)=>void):LifecycleInstance {
  const session:Session={bindings:[]};
  const host=settings.rampup_addr??'localhost', port=settings.rampup_port??6000, key=settings.rampup_pass??'blazemeter';
  let peerStopped=false;
  let active:AbortSignal|undefined, nextPoll=0, plan:Generator<Goal>|undefined, next:Goal|undefined;
  const stop=new AbortController();
  return {
    prepare(context) {
      if(!settings.enabled) return;
      if(!['localhost','127.0.0.1','::1'].includes(String(host)) || !Number.isSafeInteger(port) || Number(port)<1 || Number(port)>65535 || typeof key!=='string') throw new Error('Invalid local JMeter ramp-up control settings');
      if(sessions.has(context.signal)) throw new Error('JMeter ramp-up service already configured');
      sessions.set(context.signal,session);
      active=context.signal;
    },
    async check() {
      if(!active || peerStopped || performance.now()<nextPoll) return false;
      nextPoll=performance.now()+500;
      let change:RampChange|null;
      try {
        change=await pollRampPeer(host==='localhost'?'127.0.0.1':String(host),Number(port),String(key),AbortSignal.any([active,stop.signal]));
        if(change && (change.concurrency>100000 || change.ramp_up_steps>100000)) throw new Error('JMeter ramp-up command exceeds 100000 users or steps');
      } catch(error) {
        peerStopped=true;
        const message=error instanceof Error ? error.message : 'JMeter ramp-up control peer failed';
        output(message);
        await appendFile(join(artifactsDir,'rampup.err'),message+'\n',{mode:0o600});
        return false;
      }
      if(change) {
        plan=rampGoals(session.bindings[0]?.current??0,change,Date.now()/1000);
        next=plan.next().value;
      }
      let due:Goal|undefined;
      const now=Date.now()/1000;
      while(next && next.at<now) {due=next; next=plan!.next().value;}
      if(due) {
        session.target=due.target;
        for(const binding of session.bindings) await setTarget(binding,due.target);
        const log=`JMeter ramp-up target ${due.target} delivered to ${session.bindings.length} local executor(s)`;
        output(log);
        await appendFile(join(artifactsDir,'rampup.out'),log+'\n',{mode:0o600});
      }
      return false;
    },
    shutdown() {stop.abort(); if(active) sessions.delete(active);},
  };
}
