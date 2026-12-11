import type { LifecycleContext, Reporter, SampleEvent } from '@maxoperf/miniperf-sdk';
import type { ActiveControlRegistry } from './controls/registry.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { provisionerFromSettings } from './services/provider-console.js';
import { createBuiltinReporter, createBuiltinService, ToolCheckComplete } from './services.js';
import { classicExecutors } from './executors/classic.js';
import { remoteExecutors } from './executors/remote.js';
import { replayExecutors } from './executors/replay.js';
import { localScenarioId } from './run-criteria.js';
import { ResultAggregator } from './results.js';
import { loadExecutors } from './executors/load.js';
import { functionalExecutors } from './executors/functional.js';
import { loadPlugins } from './plugins.js';
import { durationMs, mapping, type RunPlan } from './plan.js';
import { runSchedule, type ScheduleEntry } from './scheduler.js';

function startDelay(startAt: string | undefined, now: Date): number {
  if (startAt === undefined) return 0;
  const match = /^(?:(\d{4})-(\d{2})-(\d{2}) )?(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(startAt);
  if (!match) throw new Error(`Invalid start-at time: ${startAt}`);
  const date = new Date(now);
  if (match[1]) date.setFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const hours = Number(match[4]), minutes = Number(match[5]), seconds = Number(match[6] ?? 0);
  if (hours > 23 || minutes > 59 || seconds > 59) throw new Error(`Invalid start-at time: ${startAt}`);
  date.setHours(hours, minutes, seconds, 0);
  return Math.max(0, date.getTime() - now.getTime());
}

export interface SessionOptions {
  projectDir: string;
  entrypoint?: string;
  controls?: ActiveControlRegistry;
  runnerId?: string;
  artifactsDir?: string;
  aggregate?: ResultAggregator;
  captureErrorBodies?: boolean;
  signal?: AbortSignal;
  log?: (line:string)=>void;
  explicitUserConfig?: boolean;
  criteriaResults?: ()=>{name:string;triggered:boolean;fail:boolean;unavailable:boolean;message?:string}[];
  beforeReportFlush?: ()=>Promise<void>;
  onPanels?: (panels: {id:string; title:string; render:()=>Promise<string>}[])=>void;
  onSample?: (sample: SampleEvent) => void | Promise<void>;
}
export async function runSession(plan: RunPlan, config: Record<string, unknown>, options: SessionOptions) {
  const settings = mapping(config.settings, 'settings');
  const names = settings.plugins ?? [];
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string')) throw new Error('settings.plugins must list installed package names');
  const {registry, resolved} = await loadPlugins({projectDir: options.projectDir, packages:names, capabilities:['lifecycle','samples']});
  const moduleSettings = mapping(config.modules, 'modules');
  for (const [id, adapter] of Object.entries({...loadExecutors, ...functionalExecutors, ...classicExecutors, ...replayExecutors, ...remoteExecutors})) registry.executors.set(id, adapter);
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const reporters: Reporter[] = [];
  let samples = 0, pending = 0;
  let delivery = Promise.resolve();
  const context: LifecycleContext = {
    signal,
    reportFailure(error) { controller.abort(error); },
    emit(event) {
      if (!event || !event.kind || !Number.isFinite(event.timestamp)) return Promise.reject(new Error('Invalid sample kind or timestamp'));
      if (pending >= 256) return Promise.reject(new Error('Sample backlog exceeded; await emit() before producing more samples'));
      pending++;
      const work = delivery.then(async () => {
        await options.onSample?.(event);
        if (event.kind === 'diagnostic') options.log?.(String(event.message ?? 'Native diagnostic'));
        if (event.kind !== 'failed-exchange' && event.kind !== 'diagnostic') {
          for (const reporter of reporters) await reporter.onSample?.(event, context);
          if (!['functional-case','replay-aggregate','replay-error','replay-unclassified'].includes(event.kind)) samples++;
        }
      }).catch(error => { controller.abort(error); throw error; }).finally(() => { pending--; });
      delivery = work;
      return work;
    },
  };
  const requireContribution = <T>(catalog: Map<string,T>, id: string, kind: string): T => {
    const item = catalog.get(id);
    if (!item) throw new Error(`No ${kind} registered for "${id}"`);
    return item;
  };
  let failure: unknown;
  let failed = false;
  const remember = (err: unknown) => { if (!failed) { failure=err; failed=true; } };
  const sharedResults = options.aggregate ?? new ResultAggregator();
  const builtin = (id: string) => ({
    projectDir:options.projectDir, artifactsDir:options.artifactsDir ?? options.projectDir,
    moduleSettings:mapping(moduleSettings[id], id), explicitUserConfig:options.explicitUserConfig === true,
    toolSettings:moduleSettings, criteriaResults:options.criteriaResults, results:sharedResults, output:options.log ?? (()=>{}),
    stopReason:()=>({exitCode:failed ? 1 : 0, message:failure instanceof Error ? failure.message : undefined}),
  });
  options.onPanels?.([...registry.panels].map(([id,panel])=>({id,title:id,render:async()=>await panel.render?.(context) ?? ''})));
  for (const spec of plan.reporting) {
    if (['passfail','console','maxoperf_aggregate_ldjson'].includes(spec.module)) continue;
    reporters.push(createBuiltinReporter(spec.module,spec,builtin(spec.module)) ?? requireContribution(registry.reporters, spec.module, 'reporter'));
  }
  const services = [];
  for (const spec of plan.services) {
    if (spec.module === 'passfail') continue;
    services.push(createBuiltinService(spec.module,spec,builtin(spec.module)) ?? await requireContribution(registry.services,spec.module,'service').create(spec,context));
  }
  const entries: ScheduleEntry[] = [];
  if (plan.provisioning !== 'local') {
    if (plan.provisioning === 'maxoperf') {
      if (!options.entrypoint) throw new Error('MaxoPerf provisioning requires a local project entrypoint');
      const module=await provisionerFromSettings({projectDir:options.projectDir,entrypoint:options.entrypoint,moduleSettings:mapping(moduleSettings.maxoperf,'modules.maxoperf')});
      if (!module) throw new Error('MaxoPerf provisioner is unavailable');
      entries.push({module});
    } else {
      const provider = requireContribution(registry.provisioners, plan.provisioning, 'provisioner');
      entries.push({module: await provider.create({plan, config}, context)});
    }
  } else {
    if (!plan.executions.length && !services.length) throw new Error('No executions configured');
    const now = new Date();
    for (const [index, execution] of plan.executions.entries()) {
      const adapter = requireContribution(registry.executors, execution.executor, 'executor');
      const named = typeof execution.settings.scenario === 'string' ? execution.settings.scenario : undefined;
      const scenarioId = localScenarioId(named,execution.settings,index);
      const actorId = `${execution.executor}:${index+1}`;
      const pluginContext: LifecycleContext = {...context, provenance:{source:options.projectDir, path:`execution[${index}]`},
        registerControl:options.controls ? registration=>options.controls!.registerNative(actorId,{runnerId:options.runnerId ?? 'local',scenarioId},registration) : undefined};
      const adapterConfig = {...execution.settings, scenario:execution.scenario, scenarioId, scenarioName:execution.settings['scenario-ref'] ?? named ?? String(scenarioId),
        moduleSettings:mapping(moduleSettings[execution.executor], execution.executor),
        projectDir:options.projectDir, artifactsDir:options.artifactsDir ?? options.projectDir,
        captureErrorBodies:options.captureErrorBodies ?? false};
      const module = await adapter.create(adapterConfig, pluginContext);
      const scopedContext = (ctx:LifecycleContext):LifecycleContext=>({...ctx,provenance:pluginContext.provenance,registerControl:pluginContext.registerControl});
      entries.push({module:{
        prepare:async ctx=>{await module.prepare?.(scopedContext(ctx)); await options.controls?.refreshRevisions();},
        startup:async ctx=>{await module.startup?.(scopedContext(ctx)); await options.controls?.refreshRevisions();},
        check:ctx=>module.check(scopedContext(ctx)), shutdown:ctx=>module.shutdown?.(scopedContext(ctx)),
        postProcess:ctx=>module.postProcess?.(scopedContext(ctx)),
      }, delayMs: execution.delayMs + startDelay(execution.startAt, now)});
    }
  }
  // Services use the same lifecycle and do not occupy execution capacity.
  const started = [] as typeof services;
  const monitor = new AbortController();
  const serviceComplete = new Error('Service completed');
  let checking: Promise<void> | undefined;
  try {
    for (const service of services) { started.push(service); await service.prepare?.(context); }
    for (const service of services) await service.startup?.(context);
    const interval = durationMs(settings['check-interval'] ?? '100ms');
    if (services.length) {
      checking = (async () => {
        while (!signal.aborted && !monitor.signal.aborted) {
          for (const service of services) if (await service.check(context)) { controller.abort(serviceComplete); return; }
          await sleep(interval, undefined, {signal: monitor.signal});
        }
      })().catch(error => { if (!monitor.signal.aborted) controller.abort(error); });
    }
    await runSchedule([{modules:entries}], {signal, context, maxConcurrency:plan.capacity, checkIntervalMs:interval});
  } catch (error) { if (error !== serviceComplete && !(error instanceof ToolCheckComplete)) remember(error); controller.abort(error); }
  finally {
    monitor.abort();
    for (const service of started) try { await service.shutdown?.(context); } catch (error) { remember(error); }
    await checking;
    for (const service of started) try { await service.postProcess?.(context); } catch (error) { remember(error); }
    try { await delivery; } catch (error) { remember(error); }
    try { await options.beforeReportFlush?.(); } catch (error) { remember(error); }
    for (const reporter of reporters) try { await reporter.flush?.(context); } catch (error) { remember(error); }
  }
  if (failed) throw failure;
  return {samples, plugins:resolved};
}
