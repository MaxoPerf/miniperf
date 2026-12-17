import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LifecycleContext, LifecycleModule } from '@maxoperf/miniperf-sdk';
import { CohortController } from '../../control.js';
import { selectedPytestModule, selectedPlaywrightModule, selectedMochaModule } from '../functional.js';
import { discoverPytest, type PytestFramework } from './pytest-discovery.js';
import { discoverMocha } from './mocha-discovery.js';
import { discoverPlaywright } from './playwright-discovery.js';

export interface PytestCaseCohortOptions {
  scenario?:Record<string,unknown>; script: string; projectDir: string; command: string; isolated: boolean;
  runId: string; sessionId: string; runnerId: string; scenarioId: string; scenarioRef?: string;
  context: LifecycleContext; executor?: PytestFramework; captureErrorBodies?: boolean;
}
/** An explicit isolation assertion is required: each case starts a separate pytest process. */
export async function createPytestCaseCohort(options: PytestCaseCohortOptions): Promise<CohortController<string>> {
  if (!options.isolated) throw new Error('Per-case dispatch requires an explicit case isolation guarantee');
  const framework = options.executor ?? 'pytest';
  const cases = await discoverPytest(options.command,options.projectDir,options.script,framework,options.context.signal);
  const byId = new Map(cases.map(item=>[item.id,item]));
  return caseCohort(options,[...byId.keys()], id => ({
    adapter:selectedPytestModule(framework,byId.get(id)!),script:options.script,
  }));
}

function caseCohort(options: Omit<PytestCaseCohortOptions,'executor'>, cases:string[],
  select:(id:string)=>{adapter:LifecycleModule; script:string}):CohortController<string> {
  return new CohortController<string>({
    runId:options.runId, sessionId:options.sessionId, runnerId:options.runnerId, scenarioId:options.scenarioId,
    cases, throughputUnit:'cases/s', async execute(id, worker) {
      const {adapter,script}=select(id);
      const context:LifecycleContext = {...options.context,signal:worker.signal,
        emit:event=>options.context.emit({...event,workerId:worker.workerId,caseId:id})};
      const module = await adapter.create({scenario:{...options.scenario,script},scenarioId:options.scenarioId,scenarioName:options.scenarioRef,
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
export function isolatedCaseModule(options: Omit<PytestCaseCohortOptions, 'context'|'executor'> & {executor:PytestFramework|'playwright'|'mocha';initialConcurrency:number; prepareCommand?:(dir:string, context:LifecycleContext)=>Promise<string>}): import('@maxoperf/miniperf-sdk').LifecycleInstance {
  let cohort: CohortController<string> | undefined;
  const capabilities = ['concurrency','pause','resume','stop'] as const;
  let registeredCohort = false;
  let toolDir: string | undefined;
  return {
    async prepare(context) {
      let command = options.command;
      if (options.prepareCommand) {
        toolDir = await mkdtemp(join(tmpdir(), 'miniperf-pytest-'));
        command = await options.prepareCommand(toolDir, context);
      }
      if (options.executor === 'mocha') {
        const cases = await discoverMocha(command, options.projectDir, options.script, context.signal);
        const byId = new Map(cases.map(item => [item.id,item]));
        cohort = caseCohort({...options,command,context}, [...byId.keys()], id => ({
          adapter:selectedMochaModule(byId.get(id)!), script:options.script,
        }));
      } else if (options.executor !== 'playwright') {
        cohort = await createPytestCaseCohort({...options, executor:options.executor, command, context});
      } else {
        const cases = await discoverPlaywright(command, options.projectDir, options.script, context.signal);
        const byId = new Map(cases.map(item=>[item.id,item]));
        cohort = caseCohort({...options,command,context}, [...byId.keys()], id => ({
          adapter:selectedPlaywrightModule(byId.get(id)!),script:options.script,
        }));
      }
      if (context.registerCohort) {
        context.registerCohort(cohort,capabilities);
        registeredCohort = true;
      }
    },
    async postProcess() { if (toolDir) await rm(toolDir, {recursive:true, force:true}); },
    startup(context) {
      if (!cohort) throw new Error('Case cohort not prepared');
      const active = cohort;
      if (!registeredCohort) context.registerControl?.({snapshot:async()=>({...active.snapshot()}),capabilities:capabilities.map(kind=>({kind})),apply:async(command,signal)=>{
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
