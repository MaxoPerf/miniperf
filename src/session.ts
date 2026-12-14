import {monitorRecording} from './monitor-recording.js';
import {beginGracefulShutdown,endGracefulShutdown,withGracefulMarkers} from './graceful-marker.js';
import {runProviderLifecycle, type Participant} from './provider-lifecycle.js';
import {jtlDelivery,type JtlEvent} from './executors/jtl-label-order.js';
import {consolidatedLabels,orderedJtlLabels,rampDuration} from './consolidator-filter.js';
import {nativeModulePrefix} from './display-names.js';
import {merge} from './config.js';
import {workloadReporter,workloadService} from './workload-keys.js';
import {consolidatorPercentiles} from './consolidator-percentiles.js';
import {builtinClasses,singleInstanceModules} from './builtin-modules.js';
import { usesDotnetLoad } from './executors/functional/dotnet-load.js';
import { callExtensionWorker } from './extension-worker.js';
import type { TerminalPanel } from './terminal/index.js';
import { recordingProxy, type RecorderScope } from './services/proxy-recorder.js';
import { basename } from 'node:path';
import { replaceArchiveReferences, unpackedInputs } from './services/unpacker.js';
import type { CohortController } from './control.js';
import type { LifecycleContext, LifecycleInstance, Reporter, SampleEvent } from '@maxoperf/miniperf-sdk';
import type { ActiveControlRegistry } from './controls/registry.js';
import { performance } from 'node:perf_hooks';
import { createSampleConsumers } from './sample-plugins.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { type CloudFinalReport, cloudPreflight, createCloudProvisioner, createExternalReporter } from './services/hosted.js';
import type { MonitoringOptions, MonitoringSample } from './services/monitoring.js';
import { provisionerFromSettings } from './services/provider-console.js';
import { withPythonPackageScope } from './prerequisites/python-environment.js';
import { exposeExistingPythonPackages } from './services/pip-install.js';
import { createBuiltinReporter, createBuiltinService, ToolCheckComplete } from './services.js';
import { classicExecutors } from './executors/classic.js';
import { remoteExecutors } from './executors/remote.js';
import { replayExecutors } from './executors/replay.js';
import type { ResultSource } from './result-watermarks.js';
import { CriteriaExit, localScenarioId, RunCriteria } from './run-criteria.js';
import type {HistoricalKpiRow} from './kpi-rows.js';
import { ResultAggregator, type HistoricalErrorRow, type SampleObservation } from './results.js';
import { loadExecutors } from './executors/load.js';
import { functionalExecutors } from './executors/functional.js';
import { seleniumRunnerSettings, type SeleniumRunner } from './executors/functional/selenium-dispatch.js';
import { loadPlugins, runtimePluginCapabilities } from './plugins.js';
import { durationMs, mapping, type RunPlan } from './plan.js';
import { runSchedule, type ScheduleEntry } from './scheduler.js';

const resolvedPlans = new WeakSet<RunPlan>();
export const builtinExecutors=Object.freeze({...loadExecutors, ...functionalExecutors, ...classicExecutors, ...replayExecutors, ...remoteExecutors});

/** Resolve configured class aliases before every plan consumer. Safe to call again with the same plan. */
export function resolveBuiltinPlan(plan:RunPlan,config:Record<string,unknown>,warning?:(message:string)=>void):RunPlan {
  if(resolvedPlans.has(plan)) return plan;
  const modules=mapping(config.modules,'modules');
  const resolveId=(id:string):string=>{
    const entry=modules[id];
    const cls=entry && typeof entry==='object' && !Array.isArray(entry) ? (entry as Record<string,unknown>).class : undefined;
    if(cls!==undefined && typeof cls!=='string') throw new Error(`Module ${id} class must be a string`);
    const requested=typeof cls==='string' ? cls : id;
    if(builtinClasses[requested]) return builtinClasses[requested]!;
    if(typeof cls==='string' || requested.startsWith(nativeModulePrefix)) throw new Error(`Unsupported legacy module class ${requested}; install a compatible TypeScript plugin and select its namespaced contribution`);
    return id;
  };
  const sourceProvisioning=(plan as RunPlan & {__sourceProvisioning?:string}).__sourceProvisioning ?? plan.provisioning;
  const resolveModule=(item:RunPlan['services'][number]):RunPlan['services'][number]=>{
    const source=typeof item.__sourceModule==='string' ? item.__sourceModule : item.module;
    return {...item,module:resolveId(source),__sourceModule:source};
  };
  const shouldRun=(item:RunPlan['services'][number])=>item['run-at']==null || item['run-at']===sourceProvisioning;
  // Keep the first position and merge by authored alias before filtering by
  // provisioning. Distinct aliases can target the same implementation.
  const instances=(role:'services'|'reporting')=>{
    const single=new Map<string,RunPlan['services'][number]>();
    const result:RunPlan['services']=[];
    const normalize=role==='services'?workloadService:workloadReporter;
    for(const entry of plan[role]){
      const item=normalize(resolveModule(entry));
      if(singleInstanceModules[role].has(item.module)){
        const alias=String(item.__sourceModule);
        const first=single.get(alias);
        if(first){
          if (item.module==='monitoring' && (first.replay===true)!==(item.replay===true))
            throw Error('All monitor instances in a service must agree on replay');
          merge(first,item);
          warning?.(`Merged repeated ${item.module} declarations for one configured alias in ${role}`);
          continue;
        }
        const copy=structuredClone(item);
        single.set(alias,copy);
        result.push(copy);
      }else result.push(item);
    }
    return result;
  };
  const configuredReporting=instances('reporting');
  const reporting=configuredReporting.filter(shouldRun);
  const consoleExcluded=configuredReporting.some(item=>item.module==='console') && !reporting.some(item=>item.module==='console');
  const result:RunPlan={...plan, provisioning:resolveId(sourceProvisioning),
    services:instances('services').filter(shouldRun), reporting,
    ...(consoleExcluded && {consoleReporterExcluded:true}),
    executions:plan.executions.map(item=>({...item,executor:resolveId(typeof item.settings.executor==='string'?item.settings.executor:item.executor)}))};
  // Hosted launches delegate the workload and cannot attest to local monitor evidence.
  if ((result.provisioning==='cloud' || result.provisioning==='maxoperf') &&
      result.services.some(s=>s.module==='monitoring' && s.criteria!==undefined &&
        (!Array.isArray(s.criteria) || s.criteria.length>0))) {
    throw new Error('Monitor criteria require local provisioning. Remove them before launching a hosted workload.');
  }
  Object.defineProperty(result,'__sourceProvisioning',{value:sourceProvisioning,enumerable:true});
  resolvedPlans.add(result);return result;
}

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

function resultPolicy(executor: string, settings:Record<string,unknown>): ResultSource['policy'] {
  if (executor==='locust' && settings.master===true) return 'final';
  if (executor==='external-results-loader' && settings.tail===true) return 'reader';
  if (Object.hasOwn(loadExecutors, executor)) return 'stream';
  if (Object.hasOwn(remoteExecutors,executor)) return 'event-time';
  if (executor === 'robot' || usesDotnetLoad(executor,settings)) return 'ordered';
  if ([functionalExecutors, classicExecutors].some(catalog => Object.hasOwn(catalog, executor))) return 'final';
  return 'unrestricted';
}

export function resultSources(plan: RunPlan): ResultSource[] {
  return plan.executions.map((entry, index) => ({
    executor:entry.executor,
    scenarioId:localScenarioId(entry.settings.scenario, entry.settings, index),
    policy:resultPolicy(entry.executor,entry.settings),
  }));
}

export class KeyboardInterrupt extends Error { constructor() {super('Interrupted');} }

export interface SessionOptions extends Pick<MonitoringOptions,'monitorPermissions'|'monitorSources'> {
  runCriteria?: RunCriteria;
  projectDir: string;
  entrypoint?: string;
  fileSearchPaths?: readonly string[];
  onConfigChange?: () => void;
  controls?: ActiveControlRegistry;
  runnerId?: string;
  runId?: string;
  sessionId?: string;
  onMonitoring?: (sample:MonitoringSample)=>void|Promise<void>;
  warning?: (message:string)=>void;
  onRemoteResults?: (result:{aggregate:unknown;errors:unknown})=>void|Promise<void>;
  artifactsDir?: string;
  aggregate?: ResultAggregator;
  captureErrorBodies?: boolean;
  signal?: AbortSignal;
  /** External process termination can arrive after an interrupt already started cleanup. */
  terminationSignal?: AbortSignal;
  log?: (line:string)=>void;
  explicitUserConfig?: boolean;
  criteriaResults?: ()=>{name:string;triggered:boolean;fail:boolean;unavailable:boolean;message?:string}[];
  onSourceComplete?: (index: number) => void;
  onSourceWatermark?: (index:number,before:number)=>Promise<void>;
  beforeReportFlush?: ()=>Promise<void>;
  onPanels?: (panels: TerminalPanel[])=>void;
  onSample?: (sample: SampleEvent) => void | Promise<void>;
}
export function runSession(plan: RunPlan, config: Record<string, unknown>, options: SessionOptions) {
  return withPythonPackageScope(options.artifactsDir ?? options.projectDir, () => withGracefulMarkers(options.artifactsDir,()=>executeSession(plan,config,options),options.terminationSignal));
}

async function executeSession(plan: RunPlan, config: Record<string, unknown>, options: SessionOptions) {
  if(await cloudPreflight(config,false,text=>(options.warning ?? options.log)?.(text),options.signal)) return {samples:0,plugins:[],monitoring:[]};
  plan=resolveBuiltinPlan(plan,config,options.warning);
  if (options.controls && (!options.runId || !options.sessionId || !options.runnerId)) throw new Error('Controls require runId, sessionId and runnerId');
  const settings = mapping(config.settings, 'settings');
  const names = settings.plugins ?? [];
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string')) throw new Error('settings.plugins must list installed package names');
  const {registry, resolved} = await loadPlugins({projectDir: options.projectDir, packages:names, capabilities:runtimePluginCapabilities});
  const percentiles = consolidatorPercentiles(config,true);
  const moduleSettings = {...mapping(config.modules, 'modules')};
  // Canonical built-ins already consumed their class during plan resolution. Native
  // option validators receive only settings. Custom aliases retain their class identity.
  for (const [id,entry] of Object.entries(moduleSettings)) {
    if (entry && typeof entry === 'object' && !Array.isArray(entry) && 'class' in entry &&
        typeof entry.class === 'string' && builtinClasses[entry.class] === id) {
      const {class: _class, ...settings} = entry;
      moduleSettings[id] = settings;
    }
  }
  for (const [id, adapter] of Object.entries(builtinExecutors)) registry.executors.set(id, adapter);
  const controller = new AbortController();
  // The CLI's output writer feeds request criteria. Standalone sessions also check
  // monitoring even when the caller supplied no writer or sample callbacks.
  const criteria = options.runCriteria ?? new RunCriteria({
    ...plan,executions:[],reporting:[],services:plan.services.filter(s=>s.module==='monitoring'),
  }, verdict=>controller.abort(verdict), undefined, options.warning ?? options.log);
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  // Lint snapshots preserve the authored shorthand. A running session records the
  // reporter declarations it initialized in the effective configuration.
  if (Array.isArray(config.reporting) && config.reporting.some(item => typeof item === 'string')) {
    config.reporting = config.reporting.map(item => typeof item === 'string' ? {module:item} : item);
  }
  options.onConfigChange?.();
  const reporters: Reporter[] = [];
  const monitoringListeners: Array<(sample:MonitoringSample)=>void>=[];
  const metricsChecks: LifecycleInstance[]=[];
  const workerRows:HistoricalKpiRow[]=[], workerErrors:HistoricalErrorRow[]=[];
  let samples = 0, pending = 0, hasTransaction = false;
  const monitoring:MonitoringSample[]=[];
  let loop=performance.eventLoopUtilization();
  let delivery = Promise.resolve();
  const projectSample=plan.provisioning==='local' ? consolidatedLabels(config) : (event:SampleEvent)=>event;
  const context: LifecycleContext = {
    signal,
    reportFailure(error) { controller.abort(error); },
    emit(event) {
      if (!event || !event.kind || !Number.isFinite(event.timestamp)) return Promise.reject(new Error('Invalid sample kind or timestamp'));
      if (pending >= 256) return Promise.reject(new Error('Sample backlog exceeded; await emit() before producing more samples'));
      pending++;
      const work = delivery.then(async () => {
        const phase=(event as JtlEvent)[jtlDelivery];
        const projected=phase==='raw' ? undefined : projectSample(event);
        if (event.sampleKind==='transaction' && (event.kind==='observation' || event.kind==='replay-unclassified')) hasTransaction=true;
        const locustStats=projected?.executor==='locust' ||
          (projected?.executor==='external-results-loader' && projected.sourceExecutor==='locust');
        if (locustStats && projected.kind==='replay-aggregate') {
          const row=projected.row as HistoricalKpiRow;
          samples+=row.count;
          if (!options.onSample) workerRows.push(row);
        }
        if (!options.onSample && locustStats && projected.kind==='replay-error')
          workerErrors.push(projected.row as HistoricalErrorRow);
        if (projected) {
          if (options.onSample) await options.onSample(projected);
          else if (projected.kind==='observation') sharedResults.add(projected as unknown as SampleObservation);
        }
        if (phase==='result') return;
        if (event.kind === 'diagnostic') {
          const log=event.severity==='warning' ? options.warning ?? options.log : options.log;
          log?.(String(event.message ?? 'Native diagnostic'));
        }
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
  if (plan.provisioning==='local') {
    const ramp=rampDuration(config);
    if (ramp && plan.executions.some(e=>!['jmeter','external-results-loader'].includes(e.executor))) {
      throw new Error('ramp-up-exclude requires native interval timestamps from JMeter or external-results-loader');
    }
    sharedResults.rampDurationMs=ramp;
  }
  const assetRoots = new Set<string>();
  const scenario=plan.executions.length===1 ? plan.executions[0] : undefined;
  const recorder:RecorderScope={unsupported:plan.executions.map(e=>e.executor).filter(id=>!Object.hasOwn(functionalExecutors,id) && !Object.hasOwn(loadExecutors,id)),
    label:typeof scenario?.settings.scenario==='string' ? scenario.settings.scenario : typeof scenario?.scenario.script==='string' ? basename(scenario.scenario.script) : undefined};
  let startedSecond = Math.floor(Date.now()/1000), endedSecond = startedSecond;
  const aggregator=typeof settings.aggregator==='string' ? settings.aggregator : '';
  const aggregatorClass=mapping(moduleSettings[aggregator],'aggregator').class ?? aggregator;
  const functionalMode=aggregatorClass==='functional-consolidator' || aggregatorClass==='bzt.modules.functional.FunctionalAggregator';
  let cloudReport:CloudFinalReport|undefined;
  const monitorSources = {...Object.fromEntries(registry.monitorSources), ...options.monitorSources};
  const criteriaResults = options.runCriteria || criteria.reports().length
    ? ()=>[...(options.criteriaResults?.() ?? []), ...criteria.reports()]
    : options.criteriaResults;
  const recording=monitorRecording(plan,options.artifactsDir ?? options.projectDir);
  const builtin = (id: string,monitorIndex=-1) => ({
    monitorSources, monitorPermissions:options.monitorPermissions,
    onMonitoringGap:(source:string,metric:string)=>{
      recording?.gap(monitorIndex,source,metric);
      criteria.monitoringGap(source,metric,monitorIndex);
    },
    percentiles, functionalMode, terminationSignal:options.terminationSignal, cloudReport:()=>cloudReport, warning:options.warning,
    durationSeconds:()=>Math.max(0,endedSecond-startedSecond), recorder, keyboardInterrupt:()=>failure instanceof KeyboardInterrupt,
    projectDir:options.projectDir, artifactsDir:options.artifactsDir ?? options.projectDir, provisioning:plan.provisioning,
    moduleSettings:mapping(moduleSettings[id], id), explicitUserConfig:options.explicitUserConfig === true,
    onMonitoring:async (sample:MonitoringSample)=>{
      recording?.add(monitorIndex,sample);
      criteria.addMonitoring(sample,monitorIndex);
      monitoring.push(sample);
      if(monitoring.length>1024) monitoring.shift();
      for(const listener of monitoringListeners) listener(sample);
      await options.onMonitoring?.(sample);
    },
    engineLoop:()=>{const delta=performance.eventLoopUtilization(loop);loop=performance.eventLoopUtilization();return delta.utilization;},
    fileSearchPaths:options.fileSearchPaths,
    onUnpacked(names:Map<string,string>, roots:string[]) {
      replaceArchiveReferences([config,plan],names);
      for (const root of roots) assetRoots.add(root);
      options.onConfigChange?.();
    },
    entrypoint:options.entrypoint, installers:registry.installers, toolSettings:moduleSettings, criteriaResults, results:sharedResults, output:options.log ?? (()=>{}),
    stopReason:()=>({exitCode:failure instanceof CriteriaExit ? failure.exitCode : failed ? 1 : 0, message:failure instanceof Error ? failure.message : undefined}),
  });
  // Checking tools is a separate operation. Even constructing a workload
  // plugin, preparing an earlier shell service or flushing a reporter can
  // perform work. Only the resolved installer aliases participate here.
  const checks = plan.services.filter(spec => spec.module === 'install-checker');
  if (checks.length) {
    for (const {__sourceModule:source, ...spec} of checks) {
      signal.throwIfAborted();
      const checker = createBuiltinService(spec.module, spec, builtin(String(source ?? spec.module)));
      if (!checker?.prepare) throw Error('Tool checker is unavailable');
      try { await checker.prepare(context); }
      catch (error) { if (!(error instanceof ToolCheckComplete)) throw error; }
    }
    signal.throwIfAborted();
    return {samples:0, plugins:resolved, monitoring:[]};
  }
  options.onPanels?.([...registry.panels].map(([id, panel]): TerminalPanel => {
    if (!panel.renderView) return {id, title:id, render:async () => await panel.render?.(context) ?? ''};
    const owner = resolved.find(plugin => id.startsWith(plugin.id + ':'))!;
    return {id, title:id, async render(selection, dismissed) {
      const deadline = AbortSignal.timeout(5000);
      const signal = AbortSignal.any([dismissed, context.signal, deadline]);
      const output = await callExtensionWorker(new URL('./terminal/panel-worker.js', import.meta.url),
        {projectDir:options.projectDir, packageName:owner.package, id, selection}, signal).catch(error => {
          if (deadline.aborted && error === deadline.reason) throw new Error('Panel timed out after 5 seconds');
          throw error;
        });
      if (typeof output !== 'string') throw new Error('Panel must return text');
      return output;
    }};
  }));
  const externalProvider = !['local','cloud','maxoperf'].includes(plan.provisioning);
  const prepareInOrder = !externalProvider && plan.services.some(service => service.module === 'unpacker' && (service['run-at'] != null || plan.provisioning === 'local'));
  const started:Participant[] = [];
  const deferredFinalizers:Participant[] = [];
  const builtinServices = new Set<Participant>();
  async function postProcess(services: Iterable<Participant>) {
    for (const service of services) try { await service.postProcess?.(context); } catch (error) { remember(error); }
  }
  const monitor = new AbortController();
  const serviceComplete = new Error('Service completed');
  let checking: Promise<void> | undefined;
  let releasePythonPath: (() => void) | undefined;
  const reporterRoles:Reporter[] = [];
  const registerReporters = () => {
    for (const spec of plan.reporting) {
      const id=spec.module; const {__sourceModule:source,...params}=spec;
      if (['passfail','console','maxoperf_aggregate_ldjson'].includes(id)) continue;
      if (id==='blazemeter') {
        if (plan.provisioning==='cloud' && plan.executions.length) continue;
        const reporter=createExternalReporter(params,mapping(moduleSettings[String(source ?? spec.module)],spec.module),{explicitHosted:true,results:sharedResults,output:options.log,warning:options.warning,artifactsDir:options.artifactsDir??options.projectDir,functionalMode});
        reporters.push(reporter);
        if(reporter.recordMonitoring) monitoringListeners.push(reporter.recordMonitoring);
        if(reporter.checkMetrics) metricsChecks.push({check:reporter.checkMetrics});
        continue;
      }
      const reporter = createBuiltinReporter(id,params,builtin(String(source ?? spec.module))) ?? requireContribution(registry.reporters, id, 'reporter');
      reporters.push(reporter);
      if (reporter.prepare || reporter.startup || reporter.check || reporter.shutdown || reporter.postProcess) reporterRoles.push(reporter);
    }
  };
  try {
    if (plan.provisioning === 'local' && !plan.services.some(service => service.module === 'pip-install')) {
      releasePythonPath = await exposeExistingPythonPackages(options.projectDir, options.artifactsDir ?? options.projectDir, signal);
    }
    if (!prepareInOrder) registerReporters();
    const services:Participant[] = [];
    let nextMonitor = 0;
    for (const spec of plan.services) {
      const id=spec.module; const {__sourceModule:source,...params}=spec;
      if (id === 'passfail') continue;
      // Builtin helpers also accept direct calls and compare against the resolved provider.
      const {'run-at':runAt,...settings}=params;
      const builtinParams = runAt == null ? settings : {...settings,'run-at':plan.provisioning};
      const native = createBuiltinService(id,builtinParams,builtin(String(source ?? spec.module),id==='monitoring'?nextMonitor++:-1));
      if (native) builtinServices.add(native);
      const service = native ?? await requireContribution(registry.services,id,'service').create(params,context);
      services.push(service);
      if (prepareInOrder) { started.push(service); await service.prepare?.(context); }
    }
    if (prepareInOrder) registerReporters();
    const consumers = await createSampleConsumers(settings,moduleSettings,registry,context,options.projectDir);
    const listenerContext: LifecycleContext = {...context, emit:async () => { throw new Error('Sample listeners cannot emit recursively'); }};
    for (const consumer of consumers) {
      reporters.push({onSample:event=>consumer.onSample!(event,listenerContext)});
    }
    const entries: ScheduleEntry[] = [];
    let extension: LifecycleInstance | undefined;
    const provisioning=plan.provisioning;
    if (provisioning !== 'local') {
      if (provisioning === 'maxoperf') {
        if (!options.entrypoint) throw new Error('MaxoPerf provisioning requires a local project entrypoint');
        const module=await provisionerFromSettings({projectDir:options.projectDir,entrypoint:options.entrypoint,moduleSettings:mapping(moduleSettings.maxoperf,'modules.maxoperf')});
        if (!module) throw new Error('MaxoPerf provisioner is unavailable');
        entries.push({module});
      } else if (provisioning==='cloud') {
        const source=String((plan as RunPlan & {__sourceProvisioning?:string}).__sourceProvisioning ?? plan.provisioning);
        const providerSettings={...mapping(moduleSettings.blazemeter,'modules.blazemeter'),...mapping(moduleSettings[source],'modules.cloud')};
        const module=createCloudProvisioner({hasLocalExecutions:plan.executions.length>0},providerSettings,{
          workload:{plan,config,projectDir:options.projectDir},explicitHosted:true,results:sharedResults,
          onRemoteResults:options.onRemoteResults && ((reports,source)=>{cloudReport=source;return options.onRemoteResults!(reports);}),output:options.log});
        entries.push({module});
      } else {
        const provider = requireContribution(registry.provisioners, provisioning, 'provisioner');
        extension = await provider.create({plan, config}, context);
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
          registerControl:options.controls ? registration=>options.controls!.registerNative(actorId,{runnerId:options.runnerId ?? 'local',scenarioId},registration) : undefined,
          registerCohort:options.controls ? (controller,capabilities)=>{ const cohort=controller as CohortController<unknown>; const snapshot=cohort.snapshot(); if(snapshot.runnerId!==(options.runnerId ?? 'local') || snapshot.scenarioId!==scenarioId)throw new Error('Cohort scope mismatch'); options.controls!.registerCohort(actorId,cohort,capabilities); } : undefined};
        const fileInputs = (input:Record<string,unknown>) => {
          if (execution.executor.includes(':')) return input;
          // RunCriteria consumes execution and scenario criteria before native option validation.
          const {criteria, ...optionsForExecutor} = input;
          return unpackedInputs(optionsForExecutor,assetRoots,options.projectDir,options.artifactsDir ?? options.projectDir);
        };
        const nativeScenario = fileInputs(execution.scenario);
        const scenarioCatalog = adapter === loadExecutors.jmeter && named !== undefined
          ? {...mapping(config.scenarios,'scenarios'), [named]:nativeScenario}
          : config.scenarios;
        const moduleName = typeof execution.settings.executor === 'string' ? execution.settings.executor : execution.executor;
        const executorSettings = {...mapping(moduleSettings[moduleName],moduleName)};
        // The resolver already consumed the alias. Only JMeter uses its class to select protocol handlers.
        if (adapter !== loadExecutors.jmeter && typeof executorSettings.class === 'string' &&
            builtinClasses[executorSettings.class] === execution.executor) delete executorSettings.class;
        const adapterConfig = {...fileInputs(execution.settings), scenario:nativeScenario, scenarioId, scenarioName:execution.settings['scenario-ref'] ?? named ?? String(scenarioId),
          ...(adapter === loadExecutors.jmeter || adapter === classicExecutors.gatling ? {scenarioCatalog} : {}),
          ...(adapter === loadExecutors.jmeter || adapter === replayExecutors['external-results-loader'] ? {functionalMode} : {}),
          ...(adapter===replayExecutors['external-results-loader'] && plan.provisioning==='local' ? {
            jtlLabelFilter:orderedJtlLabels(config),
          } : {}),
          ...(adapter===replayExecutors['external-results-loader'] && execution.settings.tail===true ? {
            consolidationSettings:moduleSettings[aggregator],
            onJtlWatermark:(before:number)=>options.onSourceWatermark?.(index,before)} : {}),
          ...(Object.hasOwn(remoteExecutors,execution.executor) && execution.settings['bridge-url']===undefined && settings['bridge-url']!==undefined ? {'bridge-url':settings['bridge-url']} : {}),
          ...(execution.executor==='pytest' && {functionalMode}),
          ...(adapter===functionalExecutors.selenium && {
            publishUrl:settings.master_publish_url,functionalMode,fileSearchPaths:options.fileSearchPaths ?? [],
            [seleniumRunnerSettings]:(runner:SeleniumRunner)=>mapping(moduleSettings[runner],runner),
          }),
          ...(adapter === loadExecutors.jmeter || adapter === classicExecutors.gatling ? {fileSearchPaths:options.fileSearchPaths ?? []} : {}),
          moduleSettings:executorSettings,
          // Classic process adapters validate the authored options and do not consume live-control scope.
          ...(adapter === classicExecutors[execution.executor] && !(execution.executor==='vegeta' && execution.settings['cohort-control']!==undefined)
            ? {} : {runId:options.runId, sessionId:options.sessionId, runnerId:options.runnerId}),
          projectDir:options.projectDir, artifactsDir:options.artifactsDir ?? options.projectDir,
          captureErrorBodies:options.captureErrorBodies ?? false};
        const module = await adapter.create(adapterConfig, pluginContext);
        const scopedContext = (ctx:LifecycleContext):LifecycleContext=>({...ctx,...(recorder.address && {[recordingProxy]:recorder.address}),provenance:pluginContext.provenance,registerControl:pluginContext.registerControl,registerCohort:pluginContext.registerCohort});
        entries.push({module:{
          prepare:async ctx=>{try {await module.prepare?.(scopedContext(ctx)); await options.controls?.refreshRevisions();} catch(error) {options.controls?.unregister(actorId);throw error;}},
          startup:async ctx=>{try {await module.startup?.(scopedContext(ctx)); await options.controls?.refreshRevisions();} catch(error) {options.controls?.unregister(actorId);throw error;}},
          check:async ctx => {
            try {
              const done = await module.check(scopedContext(ctx));
              if (done) {
                options.controls?.unregister(actorId);
                // Built-ins drain their final native report before a successful check returns.
                if (resultPolicy(execution.executor,execution.settings) !== 'unrestricted') options.onSourceComplete?.(index);
              }
              return done;
            } catch (error) {
              options.controls?.unregister(actorId);
              throw error;
            }
          },
          shutdown:async ctx=>{try {await module.shutdown?.(scopedContext(ctx));} finally {options.controls?.unregister(actorId);}},
          postProcess:ctx=>module.postProcess?.(scopedContext(ctx)),
        }, delayMs: execution.delayMs + startDelay(execution.startAt, now)});
      }
    }
    const interval = durationMs(settings['check-interval'] ?? '100ms');
    if (extension) {
      await runProviderLifecycle({provider:extension,services:[...services,...metricsChecks],consumers,reporters:reporterRoles},
        context,interval,() => { startedSecond = Math.floor(Date.now()/1000); },async module => {
          if (builtinServices.has(module)) deferredFinalizers.push(module);
          else await module.postProcess?.(context);
        });
    } else {
      services.push(...consumers,...metricsChecks,...reporterRoles);
      for (const service of services.slice(started.length)) { started.push(service); await service.prepare?.(context); }
      startedSecond = Math.floor(Date.now()/1000);
      for (const service of services) await service.startup?.(context);
      if (services.length) {
        checking = (async () => {
          while (!signal.aborted && !monitor.signal.aborted) {
            await sleep(interval, undefined, {signal: monitor.signal});
            for (const service of services) if (await service.check?.(context)) { controller.abort(serviceComplete); return; }
          }
        })().catch(error => { if (!monitor.signal.aborted) controller.abort(error); });
      }
      await runSchedule([{modules:entries}], {signal, context, maxConcurrency:plan.capacity, checkIntervalMs:interval});
    }
  } catch (error) {
    if (error !== serviceComplete && !(error instanceof CriteriaExit && error.exitCode === 0)) remember(error);
    controller.abort(error);
  }
  finally {
    const monitorEndMs = Date.now();
    endedSecond = Math.floor(monitorEndMs/1000);
    monitor.abort();
    try {beginGracefulShutdown();} catch (error) {remember(error);}
    for (const service of started) try { await service.shutdown?.(context); } catch (error) { remember(error); }
    try {endGracefulShutdown();} catch (error) {remember(error);}
    await checking;
    // Extensions can emit final observations. Drain them before sealing the output and evaluating criteria.
    await postProcess(started.filter(service => !builtinServices.has(service)));
    try { await delivery; } catch (error) { remember(error); }
    try { if(workerRows.length)sharedResults.addHistoricalRows(workerRows,workerErrors); } catch (error) { remember(error); }
    try {
      await options.beforeReportFlush?.();
      if (!options.terminationSignal?.aborted) criteria.finish(sharedResults.cumulativeStartMs,monitorEndMs);
    } catch (error) { remember(error); }
    if (recording && !options.terminationSignal?.aborted) {
      try { await recording.save(monitorEndMs); }
      catch (error) {
        options.warning?.('Could not save monitor replay. Use a fresh artifact directory and check recording limits.');
        remember(error);
      }
    }
    for (const reporter of reporters) try { await reporter.flush?.(context); } catch (error) { remember(error); }
    // Built-in service finalizers (including shell commands) observe the first verdict from these phases.
    await postProcess([...started.filter(service => builtinServices.has(service)),...deferredFinalizers]);
    releasePythonPath?.();
  }
  if (failed) throw failure;
  const transactions=sharedResults.snapshot().count;
  return {samples:hasTransaction ? transactions : transactions || samples, plugins:resolved, monitoring};
}
