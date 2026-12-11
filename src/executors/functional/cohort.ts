import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import type { LifecycleContext, LifecycleModule } from '@maxoperf/miniperf-sdk';
import { CohortController } from '../../control.js';
import { functionalExecutors, selectedPlaywrightModule } from '../functional.js';
import { discoverPlaywright } from './playwright-discovery.js';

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
  return caseCohort(options, cases, id => ({adapter:functionalExecutors.pytest,script:id}));
}

function caseCohort(options: PytestCaseCohortOptions & {captureErrorBodies?:boolean}, cases:string[],
  select:(id:string)=>{adapter:LifecycleModule; script:string; caseId?:string}):CohortController<string> {
  return new CohortController<string>({
    runId:options.runId, sessionId:options.sessionId, runnerId:options.runnerId, scenarioId:options.scenarioId,
    cases, throughputUnit:'cases/s', async execute(id, worker) {
      const {adapter,script,caseId}=select(id);
      const context:LifecycleContext = {...options.context,signal:worker.signal,
        emit:event=>options.context.emit(caseId ? {...event,workerId:worker.workerId,caseId} : event)};
      const module = await adapter.create({scenario:{script},scenarioId:options.scenarioId,scenarioName:options.scenarioRef,
        projectDir:options.projectDir,captureErrorBodies:options.captureErrorBodies,moduleSettings:{command:options.command}},context);
      const abort=()=>{void module.shutdown?.(context);};
      worker.signal.addEventListener('abort',abort,{once:true});
      try {
        worker.signal.throwIfAborted(); await module.prepare?.(context);
        worker.signal.throwIfAborted(); await module.startup?.(context);
        while (!(await module.check(context))) { worker.signal.throwIfAborted(); await new Promise(resolve=>setTimeout(resolve,25)); }
      } finally {
        worker.signal.removeEventListener('abort',abort); await module.shutdown?.(context); await module.postProcess?.(context);
      }
    },
  });
}

/** Adapt explicitly isolated cases to the host lifecycle and its scoped control surface. */
export function isolatedCaseModule(options: Omit<PytestCaseCohortOptions, 'context'> & {executor:'pytest'|'playwright';captureErrorBodies?:boolean;initialConcurrency:number; prepareCommand?:(dir:string, context:LifecycleContext)=>Promise<string>}): import('@maxoperf/miniperf-sdk').LifecycleInstance {
  let cohort: CohortController<string> | undefined;
  let toolDir: string | undefined;
  return {
    async prepare(context) {
      let command = options.command;
      if (options.prepareCommand) {
        toolDir = await mkdtemp(join(tmpdir(), 'miniperf-pytest-'));
        command = await options.prepareCommand(toolDir, context);
      }
      if (options.executor === 'pytest') {
        cohort = await createPytestCaseCohort({...options, command, context});
      } else {
        const cases = await discoverPlaywright(command, options.projectDir, options.script, context.signal);
        const byId = new Map(cases.map(item=>[item.id,item]));
        cohort = caseCohort({...options,command,context}, [...byId.keys()], id => ({
          adapter:selectedPlaywrightModule(byId.get(id)!),script:options.script,caseId:id,
        }));
      }
    },
    async postProcess() { if (toolDir) await rm(toolDir, {recursive:true, force:true}); },
    startup(context) {
      if (!cohort) throw new Error('Case cohort not prepared');
      const active = cohort;
      context.registerControl?.({snapshot:async()=>({...active.snapshot()}),capabilities:[{kind:'concurrency'},{kind:'pause'},{kind:'resume'},{kind:'stop'}],apply:async(command,signal)=>{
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
      const [first] = cohort.failures;
      if (first) throw new Error(`${cohort.snapshot().failed} ${options.executor} case(s) failed: ${first.error instanceof Error ? first.error.message : String(first.error)}`);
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
