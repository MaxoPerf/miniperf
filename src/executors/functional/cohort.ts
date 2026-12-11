import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import type { LifecycleContext } from '@maxoperf/miniperf-sdk';
import { CohortController } from '../../control.js';
import { functionalExecutors } from '../functional.js';

export interface PytestCaseCohortOptions {
  script: string; projectDir: string; command: string; isolated: boolean;
  runId: string; sessionId: string; runnerId: string; scenarioId: string; scenarioRef?: string;
  context: LifecycleContext;
}
/** An explicit isolation assertion is required: each case starts a separate pytest process. */
export async function createPytestCaseCohort(options: PytestCaseCohortOptions): Promise<CohortController<string>> {
  if (!options.isolated) throw new Error('Per-case dispatch requires an explicit case isolation guarantee');
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-collect-'));
  let cases: string[];
  try {
    await writeFile(join(dir, 'miniperf_discovery.py'), `import json, os\ndef pytest_collection_finish(session):\n    with open(os.environ['MINIPERF_DISCOVERY'], 'w', encoding='utf-8') as stream: json.dump([str(item.path) + ('::' + item.nodeid.split('::', 1)[1] if '::' in item.nodeid else '') for item in session.items], stream)\n`);
    await new Promise<void>((complete, reject) => {
      const process = spawn(options.command, [resolve(options.projectDir, options.script), '--collect-only', '-q', '-p', 'miniperf_discovery'], {cwd:options.projectDir, env:{...globalThis.process.env,PYTHONPATH:[dir,globalThis.process.env.PYTHONPATH].filter(Boolean).join(delimiter),MINIPERF_DISCOVERY:join(dir,'cases.json')},stdio:'ignore',detached:globalThis.process.platform !== 'win32'});
      let timer: ReturnType<typeof setTimeout> | undefined;
      const abort=()=>{ if (process.pid && globalThis.process.platform !== 'win32') { try { globalThis.process.kill(-process.pid,'SIGTERM'); } catch {} timer=setTimeout(()=>{ try {globalThis.process.kill(-process.pid!,'SIGKILL');} catch {} },3000); } else process.kill('SIGTERM'); }; options.context.signal.addEventListener('abort',abort,{once:true});
      process.once('error', error=>{if(timer)clearTimeout(timer);options.context.signal.removeEventListener('abort',abort);reject(error);});
      process.once('close',code=>{if(timer)clearTimeout(timer);options.context.signal.removeEventListener('abort',abort);code===0?complete():reject(new Error(`pytest discovery exited ${code}`));});
      if(options.context.signal.aborted) abort();
    });
    const parsed: unknown = JSON.parse(await readFile(join(dir,'cases.json'),'utf8'));
    if (!Array.isArray(parsed) || !parsed.length || parsed.some(item=>typeof item!=='string' || !item) || new Set(parsed).size!==parsed.length) throw new Error('pytest discovery returned invalid or duplicate case IDs');
    cases = parsed;
  } finally { await rm(dir,{recursive:true,force:true}); }
  return new CohortController<string>({runId:options.runId,sessionId:options.sessionId,runnerId:options.runnerId,scenarioId:options.scenarioId,cases,throughputUnit:'cases/s',execute:async (item, worker)=>{
    const context:LifecycleContext = {...options.context,signal:worker.signal};
    const module = await functionalExecutors.pytest.create({scenario:{script:item},scenarioId:options.scenarioId,scenarioName:options.scenarioRef,projectDir:options.projectDir,moduleSettings:{command:options.command}},context);
    const abort=()=>{void module.shutdown?.(context);}; worker.signal.addEventListener('abort',abort,{once:true});
    try {
      if (worker.signal.aborted) throw worker.signal.reason;
      await module.prepare?.(context); await module.startup?.(context);
      while (!(await module.check(context))) { if(worker.signal.aborted) throw worker.signal.reason; await new Promise(resolve=>setTimeout(resolve,25)); }
    } finally { worker.signal.removeEventListener('abort',abort); await module.shutdown?.(context); await module.postProcess?.(context); }
  }});
}

/** Adapt explicitly isolated cases to the host lifecycle and its scoped control surface. */
export function isolatedPytestModule(options: Omit<PytestCaseCohortOptions, 'context'> & {initialConcurrency:number; prepareCommand?:(dir:string, context:LifecycleContext)=>Promise<string>}): import('@maxoperf/miniperf-sdk').LifecycleInstance {
  let cohort: CohortController<string> | undefined;
  let toolDir: string | undefined;
  return {
    async prepare(context) {
      let command = options.command;
      if (options.prepareCommand) {
        toolDir = await mkdtemp(join(tmpdir(), 'miniperf-pytest-'));
        command = await options.prepareCommand(toolDir, context);
      }
      cohort = await createPytestCaseCohort({...options, command, context});
    },
    async postProcess() { if (toolDir) await rm(toolDir, {recursive:true, force:true}); },
    startup(context) {
      if (!cohort) throw new Error('Case cohort not prepared');
      const active = cohort;
      context.registerControl?.({capabilities:[{kind:'concurrency'},{kind:'pause'},{kind:'resume'},{kind:'stop'}],apply:async(command,signal)=>{
        if (!['concurrency','pause','resume','stop'].includes(command.kind)) return {status:'rejected',observed:{},reason:'Unsupported case control'};
        const receipt=await active.command({...command,kind:command.kind as 'concurrency'|'pause'|'resume'|'stop'},signal);
        return {status:receipt.status === 'timeout' ? 'partial' : receipt.status,observed:{...receipt.observed},...(receipt.reason ? {reason:receipt.reason} : {})};
      }});
      active.start(options.initialConcurrency);
    },
    async check() {
      if (!cohort) throw new Error('Case cohort not prepared');
      if (!cohort.snapshot().complete) return false;
      await cohort.finished;
      if (cohort.failures.length) throw new Error(`${cohort.failures.length} pytest case(s) failed`);
      return true;
    },
    async shutdown() {
      if (!cohort || cohort.snapshot().complete) return;
      const state=cohort.snapshot();
      await cohort.command({runId:options.runId,sessionId:options.sessionId,revision:state.revision+1,previousRevision:state.revision,correlationId:`shutdown-${state.revision+1}`,kind:'stop',mode:'force',deadlineMs:5000});
      await cohort.finished;
    },
  };
}
