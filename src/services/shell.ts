import {stopChild} from '../stop-child.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { resolve, join } from 'node:path';
import type { LifecycleContext, LifecycleInstance } from '@maxoperf/miniperf-sdk';

export interface ShellOptions {projectDir: string; artifactsDir: string; moduleSettings?: Record<string, unknown>; explicitUserConfig: boolean; terminationSignal?: AbortSignal; stopReason: () => {exitCode:number; message?:string}; output: (line:string)=>void}
type Stage = 'prepare'|'startup'|'check'|'shutdown'|'post-process';
type TaskConfig = {command:string; background:boolean; ignoreFailure:boolean; cwd:string; env:NodeJS.ProcessEnv; out?:string; err?:string};
type Task = {config:TaskConfig; process?:ChildProcess; done?:Promise<{code:number|null; signal:NodeJS.Signals|null}>; failure?:Error; stopping?:boolean; stop?:Promise<void>};
const object = (v:unknown): v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function environment(value:unknown): NodeJS.ProcessEnv {
  if (value === undefined) return {};
  if (!object(value)) throw new TypeError('shell environment must be a mapping');
  return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, String(v)]));
}
function reserve(directory:string, prefix:string, suffix:string):number {
  for (let n=0;;n++) { try {return openSync(join(directory,`${prefix}${n ? `-${n}` : ''}${suffix}`),'wx',0o600);} catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err; } }
}
export function createShellService(spec:Record<string,unknown>, options:ShellOptions):LifecycleInstance {
  if (!options.explicitUserConfig) throw new Error('Shell commands require an explicitly authored local configuration');
  const settings = options.moduleSettings ?? {};
  const stages:Stage[] = ['prepare','startup','check','shutdown','post-process'];
  const tasks = Object.fromEntries(stages.map(stage => [stage, (Array.isArray(spec[stage]) ? spec[stage] : spec[stage] === undefined ? [] : [spec[stage]]).map((value):Task => {
    const cfg = typeof value === 'string' ? {command:value} : value;
    if (!object(cfg) || typeof cfg.command !== 'string' || !cfg.command.trim()) throw new TypeError(`Invalid ${stage} shell command`);
    if (cfg.background !== undefined && typeof cfg.background !== 'boolean') throw new TypeError('background must be boolean');
    if (cfg['ignore-failure'] !== undefined && typeof cfg['ignore-failure'] !== 'boolean') throw new TypeError('ignore-failure must be boolean');
    for (const key of ['cwd','out','err']) if (cfg[key] !== undefined && cfg[key] !== null && typeof cfg[key] !== 'string') throw new TypeError(`${key} must be a path`);
    const cwdValue = cfg.cwd ?? settings['default-cwd'];
    if (cwdValue !== undefined && typeof cwdValue !== 'string') throw new TypeError('default-cwd must be a path');
    const cwd = cwdValue === 'artifacts-dir' ? options.artifactsDir : resolve(options.projectDir, cwdValue ?? '.');
    return {config:{command:cfg.command, background:cfg.background === true, ignoreFailure:cfg['ignore-failure'] === true, cwd, env:{...environment(settings.env),...environment(cfg.env), MINIPERF_ARTIFACTS_DIR:options.artifactsDir}, ...(typeof cfg.out === 'string' && cfg.out ? {out:resolve(options.projectDir,cfg.out)} : {}), ...(typeof cfg.err === 'string' && cfg.err ? {err:resolve(options.projectDir,cfg.err)} : {})}};
  })])) as Record<Stage,Task[]>;
  let runSignal:AbortSignal | undefined;
  const fail = (task:Task) => { if (task.failure && !task.config.ignoreFailure && !task.stopping) throw task.failure; };
  async function start(task:Task, stage:Stage, index:number):Promise<void> {
    // A foreground check command runs again on every poll; every other command starts once.
    const {process:child} = task;
    if (stage === 'check' && !task.config.background && !task.stopping && child && (child.exitCode !== null || child.signalCode !== null)) task.process = task.done = task.failure = undefined;
    if (task.process) { fail(task); return; }
    const cfg = task.config, fds:number[] = [];
    try {
      const output = (file:string|undefined, suffix:string) => {
        if (file) { const fd=openSync(file,'a',0o600); fds.push(fd); return fd; }
        if (cfg.background) {const fd=reserve(options.artifactsDir,`shellexec_${stage}_${index}`,suffix); fds.push(fd); return fd;}
        return 'pipe' as const;
      };
      const out=output(cfg.out,'.out'), err=output(cfg.err,'.err');
      const child = spawn(cfg.command, {shell:true, cwd:cfg.cwd, env:{...process.env,...cfg.env}, detached:process.platform !== 'win32', stdio:['ignore',out,err]});
      task.process=child;
      child.stdout?.on('data', chunk => options.output(String(chunk)));
      child.stderr?.on('data', chunk => options.output(String(chunk)));
      task.done = new Promise((resolveDone) => {
        child.once('error', error => {task.failure = error; resolveDone({code:null,signal:null});});
        child.once('close', (code,signal) => {if (code !== 0 && !task.stopping) task.failure = new Error(`Shell ${stage} command exited ${code ?? signal}`); resolveDone({code,signal});});
      });
      if (!cfg.background) {
        const signal = stage === 'shutdown' || stage === 'post-process' ? options.terminationSignal : runSignal;
        if (signal) {
          const cancelled = new Promise<never>((_, reject) => {
            const abort = () => { void stop(task).then(() => reject(signal.reason ?? new Error('Shell command aborted')), reject); };
            if (signal.aborted) abort(); else signal.addEventListener('abort', abort, {once:true});
            void task.done!.then(() => signal.removeEventListener('abort', abort));
          });
          await Promise.race([task.done, cancelled]);
          if (signal.aborted) throw signal.reason ?? new Error('Shell command aborted');
        } else await task.done;
        fail(task);
      }
    } finally {for (const fd of fds) closeSync(fd);}
  }
  async function stop(task:Task):Promise<void> {
    if (!task.process || !task.done) return;
    if (task.process.exitCode === null && task.process.signalCode === null) {
      task.stopping=true;
      task.stop ??= stopChild(task.process,task.done,2000);
      await task.stop;
    } else await task.done;
    fail(task);
  }
  const run = async (stage:Stage) => { for (const [i,task] of tasks[stage].entries()) {
    if (stage === 'shutdown' || stage === 'post-process') {
      if (options.terminationSignal?.aborted) return;
      const reason=options.stopReason(); task.config.env.MINIPERF_EXIT_CODE=String(reason.exitCode); task.config.env.MINIPERF_STOPPING_REASON=reason.message ?? 'None';
    }
    await start(task,stage,i);
  }};
  return {
    async prepare(context) {runSignal=context.signal; await run('prepare');}, async startup(context) {runSignal=context.signal; await run('startup');},
    async check(_context:LifecycleContext) {await run('check'); for (const stage of ['prepare','startup','check'] as Stage[]) for (const task of tasks[stage]) fail(task); return false;},
    async shutdown() {let first:unknown; try {await run('shutdown');} catch(e) {first=e;} for (const stage of ['check','startup'] as Stage[]) for (const task of tasks[stage]) try {await stop(task);} catch(e) {first ??= e;} if (first) throw first;},
    async postProcess() {let first:unknown; for (const stage of ['shutdown','check','startup','prepare'] as Stage[]) for (const task of tasks[stage]) try {await stop(task);} catch(e) {first ??= e;} try {await run('post-process');} catch(e) {first ??= e;} for (const task of tasks['post-process']) try {await stop(task);} catch(e) {first ??= e;} if (first) throw first;},
  };
}
