import {isDeepStrictEqual} from 'node:util';
import {defaults} from './defaults.js';
import {monitorTimeline} from './monitor-criteria.js';
import {writeFile} from 'node:fs/promises';
import {monitorRecording} from './monitor-recording.js';
import {beginGracefulShutdown,endGracefulShutdown,withGracefulMarkers} from './graceful-marker.js';
import {runProviderLifecycle, type Participant} from './provider-lifecycle.js';
import {jtlDelivery,type JtlEvent} from './executors/jtl-label-order.js';
import {consolidatedLabels,orderedJtlLabels,rampDuration} from './consolidator-filter.js';
import {merge} from './config.js';
import {workloadReporter,workloadService} from './workload-keys.js';
import {consolidatorPercentiles} from './consolidator-percentiles.js';
import {builtinClass,canonicalNames,executorGroups,singleInstanceModules} from './builtin-modules.js';
import {builtinExecutors,type HostContext} from './builtin-plugin.js';
import { usesDotnetLoad } from './executors/functional/dotnet-load.js';
import { callExtensionWorker } from './extension-worker.js';
import type { TerminalPanel } from './terminal/index.js';
import { recordingProxy, recordingSpki, type RecorderScope } from './services/proxy-recorder.js';
import { basename, join } from 'node:path';
import { replaceArchiveReferences, unpackedInputs } from './services/unpacker.js';
import type { CohortController } from './control.js';
import type { LifecycleContext, LifecycleInstance, Reporter, SampleEvent } from '@maxoperf/miniperf-sdk';
import type { ActiveControlRegistry } from './controls/registry.js';
import { performance } from 'node:perf_hooks';
import { createSampleConsumers } from './sample-plugins.js';
import { setTimeout as sleep } from 'node:timers/promises';
import {assertNoPluginContributions,cloudPreflight,createMaxoPerfReporter,hasApiKey,hostedSettings,type CloudFinalReport} from './services/maxoperf-provider.js';
import type { createMonitoringService, GapReason, MonitorHealth, MonitoringOptions, MonitoringSample } from './services/monitoring.js';
import { withPythonPackageScope } from './prerequisites/python-environment.js';
import { exposeExistingPythonPackages } from './services/pip-install.js';
import { ToolCheckComplete } from './services.js';
import type { ResultSource } from './result-watermarks.js';
import { platformResults } from './result-profile.js';
import { CriteriaExit, localScenarioId, RunCriteria } from './run-criteria.js';
import type {HistoricalKpiRow} from './kpi-rows.js';
import { liveWindowMs, ResultAggregator, type HistoricalErrorRow, type SampleObservation } from './results.js';
import { seleniumRunnerSettings, type SeleniumRunner } from './executors/functional/selenium-dispatch.js';
import { boundPlugin, loadPlugins, lookup, runtimePluginCapabilities } from './plugins.js';
import { durationMs, mapping, type RunPlan } from './plan.js';
import { inferVersion, validate as validateSchema } from './schemas/index.js';
import { extractWorkspaceApm } from './workspace-apm.js';
import { runSchedule, type ScheduleEntry } from './scheduler.js';

const resolvedPlans = new WeakSet<RunPlan>();
export {builtinExecutors};
const loadIds=new Set<string>(executorGroups.load), functionalIds=new Set<string>(executorGroups.functional),
  classicIds=new Set<string>(executorGroups.classic), remoteIds=new Set<string>(executorGroups.remote);

/** Resolve configured class aliases before every plan consumer. Safe to call again with the same plan. */
export function resolveBuiltinPlan(plan:RunPlan,config:Record<string,unknown>,warning?:(message:string)=>void):RunPlan {
  if(resolvedPlans.has(plan)) return plan;
  const modules=mapping(config.modules,'modules');
  const resolveId=(id:string):string=>{
    const entry=modules[id];
    const cls=entry && typeof entry==='object' && !Array.isArray(entry) ? (entry as Record<string,unknown>).class : undefined;
    if(cls!==undefined && typeof cls!=='string') throw new Error(`Module ${id} class must be a string`);
    const requested=typeof cls==='string' ? cls : id;
    const builtinId=builtinClass(requested);
    if(builtinId) return builtinId;
    if(typeof cls==='string' || /^\w+\.modules\./.test(requested)) throw new Error(`Unsupported legacy module class ${requested}; install a compatible TypeScript plugin and select its namespaced contribution`);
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
          // Only the built-in local monitor may follow the project's setting: it reads this machine's own counters.
          const builtIn=isDeepStrictEqual(first.local,defaults.services[0].local) && Object.keys(first).every(key=>['module','local','__sourceModule'].includes(key));
          if (item.module==='monitoring' && !builtIn && (first.replay===true)!==(item.replay===true))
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
  if (result.provisioning === 'local') {
    // Check resolved aliases and active services before a recorder can contact the platform.
    const recording = result.services.some(service => service.module === 'proxy2jmx');
    let safariRows = 0;
    for (const row of result.executions) {
      if (row.executor !== 'selenium' || row.scenario.script) continue;
      const browser = String(row.scenario.browser ?? 'chrome').toLowerCase();
      if (recording && browser !== 'chrome') throw new Error('proxy2jmx requires Chrome for generated Selenium scenarios');
      if (browser !== 'safari') continue;
      if ((row.settings.concurrency ?? 1) !== 1) throw new Error('Safari supports only one user at a time');
      if (++safariRows > 1 && result.capacity !== 1) throw new Error('Multiple Safari scenarios require modules.local.capacity set to 1');
    }
  }
  // Workspace APM references are judged by the platform. They never run or fail locally.
  if (result.provisioning==='cloud' || result.provisioning==='maxoperf') result.services=extractWorkspaceApm(result.services as Record<string,unknown>[]).services as typeof result.services;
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
  if (loadIds.has(executor)) return 'stream';
  // Both report each case as it finishes (live-cases.ts).
  if (executor === 'newman' || executor === 'pytest') return 'stream';
  if (remoteIds.has(executor)) return 'event-time';
  if (platformResults() && (executor === 'gatling' || executor === 'junit' || executor === 'playwright')) return 'event-time';
  if (executor === 'robot' || usesDotnetLoad(executor,settings)) return 'ordered';
  if (functionalIds.has(executor) || classicIds.has(executor)) return 'final';
  return 'unrestricted';
}

// A timed Selenium run through Apiritif reports results while it runs.
const timedSelenium = (entry: {executor:string; scenario:Record<string,unknown>; settings:Record<string,unknown>}) =>
  entry.executor === 'selenium' && durationMs(entry.settings['hold-for'] ?? 0) > 0 &&
  (!entry.scenario?.script || String(entry.scenario.script).toLowerCase().endsWith('.py') || entry.settings.runner === 'apiritif');

export function resultSources(plan: RunPlan): ResultSource[] {
  return plan.executions.map((entry, index) => ({
    executor:entry.executor,
    scenarioId:localScenarioId(entry.settings.scenario, entry.settings, index),
    policy:platformResults() && (entry.executor === 'apiritif' || timedSelenium(entry)) ? 'reader' : resultPolicy(entry.executor,entry.settings),
  }));
}

export class KeyboardInterrupt extends Error { constructor() {super('Interrupted');} }

export interface SessionOptions extends Pick<MonitoringOptions,'monitorPermissions'|'monitorSources'> {
  /** Per-second result file of this run, for reporters that stream while it runs. */
  resultsFile?: string;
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
  /** Longest a plugin onSample, check, shutdown, postProcess or flush call may take. Overrides
   * settings.plugin-timeout, default 60 seconds. An executor, reader or provisioner check is
   * limited only after the run starts to stop. */
  pluginTimeoutMs?: number;
}
export function runSession(plan: RunPlan, config: Record<string, unknown>, options: SessionOptions) {
  return withPythonPackageScope(options.artifactsDir ?? options.projectDir, () => withGracefulMarkers(options.artifactsDir,()=>executeSession(plan,config,options),options.terminationSignal));
}

async function executeSession(plan: RunPlan, config: Record<string, unknown>, options: SessionOptions) {
  // SDK callers can pass full built-in names without going through the configuration loader.
  canonicalNames(config);
  if(await cloudPreflight(config,false,text=>(options.warning ?? options.log)?.(text),options.signal)) return {samples:0,plugins:[],monitoring:[]};
  const planErrors=validateSchema('compiled-plan',inferVersion('compiled-plan',plan),plan);
  if(planErrors.length) throw new Error(`Invalid compiled plan: ${planErrors.join('; ')}`);
  plan=resolveBuiltinPlan(plan,config,options.warning);
  if (options.controls && (!options.runId || !options.sessionId || !options.runnerId)) throw new Error('Controls require runId, sessionId and runnerId');
  const settings = mapping(config.settings, 'settings');
  const names = settings.plugins ?? [];
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string')) throw new Error('settings.plugins must list installed package names');
  const {registry, resolved} = await loadPlugins({projectDir: options.projectDir, packages:names, capabilities:runtimePluginCapabilities, settings});
  const percentiles = consolidatorPercentiles(config,true);
  const moduleSettings = {...mapping(config.modules, 'modules')};
  // Canonical built-ins already consumed their class during plan resolution. Native
  // option validators receive only settings. Custom aliases retain their class identity.
  for (const [id,entry] of Object.entries(moduleSettings)) {
    if (entry && typeof entry === 'object' && !Array.isArray(entry) && 'class' in entry &&
        typeof entry.class === 'string' && builtinClass(entry.class) === id) {
      const {class: _class, ...settings} = entry;
      moduleSettings[id] = settings;
    }
  }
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
        if (event.kind !== 'failed-exchange' && event.kind !== 'diagnostic' && event.kind !== 'engine-metric') {
          for (const reporter of reporters) await reporter.onSample?.(event, context);
          if (!['functional-case','replay-aggregate','replay-error','replay-unclassified'].includes(event.kind)) samples++;
        }
      }).catch(error => { controller.abort(error); throw error; }).finally(() => { pending--; });
      delivery = work;
      return work;
    },
  };
  const pluginTimeoutMs = options.pluginTimeoutMs ?? durationMs(settings['plugin-timeout'] ?? '60s');
  if (!(pluginTimeoutMs > 0 && pluginTimeoutMs <= 2147483647)) throw new RangeError('settings.plugin-timeout must be a positive duration of at most 24 days');
  // A workload check that outlives a stopped run is reported even when the stop itself was not a failure.
  let workloadTimeout: Error | undefined;
  const bounded = <T extends object>(module:T, id:string, workload=false):T =>
    id.includes(':') && !id.startsWith('miniperf:') ? boundPlugin(module,id,pluginTimeoutMs,
      workload ? {onTimeout:error => { workloadTimeout ??= error; }} : undefined) : module;
  for (const [id, reader] of registry.readers) registry.readers.set(id, {...reader,
    create:async (config,ctx) => bounded(await reader.create(config,ctx),id,true)});
  const requireContribution = <T>(catalog: Map<string,T>, id: string, kind: string): T => {
    const item = lookup(catalog,id);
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
  // A result file can arrive faster than reporters drain it, so replay keeps every second.
  if (!plan.executions.some(e=>e.executor==='external-results-loader')) sharedResults.liveWindowMs=liveWindowMs;
  criteria.cumulativeStart=()=>sharedResults.cumulativeStartMs;
  const assetRoots = new Set<string>();
  const scenario=plan.executions.length===1 ? plan.executions[0] : undefined;
  const recorder:RecorderScope={unsupported:plan.executions.map(e=>e.executor).filter(id=>!functionalIds.has(id) && !loadIds.has(id)),
    label:typeof scenario?.settings.scenario==='string' ? scenario.settings.scenario : typeof scenario?.scenario.script==='string' ? basename(scenario.scenario.script) : undefined};
  let startedSecond = Math.floor(Date.now()/1000), endedSecond = startedSecond;
  const aggregator=typeof settings.aggregator==='string' ? settings.aggregator : '';
  const aggregatorClass=mapping(moduleSettings[aggregator],'aggregator').class ?? aggregator;
  const functionalMode=(builtinClass(String(aggregatorClass)) ?? aggregatorClass)==='functional-consolidator';
  let cloudReport:CloudFinalReport|undefined;
  // Monitoring reads its own built-in sources; only loaded plugins and the caller add to them.
  const monitorSources = {...Object.fromEntries([...registry.monitorSources].filter(([id])=>!id.startsWith('miniperf:'))), ...options.monitorSources};
  const criteriaResults = options.runCriteria || criteria.reports().length
    ? ()=>[...(options.criteriaResults?.() ?? []), ...criteria.reports()]
    : options.criteriaResults;
  const recording=monitorRecording(plan,options.artifactsDir ?? options.projectDir);
  const collectors:MonitorHealth[]=[];
  const builtin = (id: string,monitorIndex=-1) => ({
    monitorSources, monitorPermissions:options.monitorPermissions,
    onMonitorHealth:(health:MonitorHealth)=>{collectors.push(health);},
    onMonitoringGap:(source:string,metric:string,reason?:GapReason)=>{
      recording?.gap(monitorIndex,source,metric,reason);
      criteria.monitoringGap(source,metric,monitorIndex,reason);
    },
    percentiles, functionalMode, terminationSignal:options.terminationSignal, cloudReport:()=>cloudReport, warning:options.warning,
    durationSeconds:()=>Math.max(0,endedSecond-startedSecond), recorder,
    keyboardInterrupt:()=>failure instanceof KeyboardInterrupt,
    projectDir:options.projectDir, artifactsDir:options.artifactsDir ?? options.projectDir, provisioning:plan.provisioning,
    moduleSettings:mapping(moduleSettings[id], id), explicitUserConfig:options.explicitUserConfig === true,
    onMonitoring:async (sample:MonitoringSample)=>{
      recording?.add(monitorIndex,sample);
      criteria.addMonitoring(sample,monitorIndex);
      monitoring.push(sample);
      if(monitoring.length>1024) monitoring.shift();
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
      const checker = await requireContribution(registry.services,spec.module,'service')
        .create(spec,{...context,builtin:builtin(String(source ?? spec.module))} as HostContext);
      if (!checker.prepare) throw Error('Tool checker is unavailable');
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
        {projectDir:options.projectDir, packageName:owner.package, id, selection, settings:{pluginTrust:settings.pluginTrust}}, signal).catch(error => {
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
  const monitors:ReturnType<typeof createMonitoringService>[]=[];
  async function postProcess(services: Iterable<Participant>) {
    for (const service of services) try { await service.postProcess?.(context); } catch (error) { remember(error); }
  }
  const monitor = new AbortController();
  const serviceComplete = new Error('Service completed');
  let checking: Promise<void> | undefined;
  let releasePythonPath: (() => void) | undefined;
  const reporterRoles:Reporter[] = [];
  const registerReporters = async () => {
    // Every declaration that uploads results shares one upload.
    const uploads:Array<{name:string;params:Record<string,unknown>}>=[];
    const register=(reporter:Reporter)=>{
      reporters.push(reporter);
      if (reporter.prepare || reporter.startup || reporter.check || reporter.shutdown || reporter.postProcess) reporterRoles.push(reporter);
    };
    for (const spec of plan.reporting) {
      const id=spec.module; const {__sourceModule:source,...params}=spec;
      if (['passfail','console','maxoperf_aggregate_ldjson'].includes(id)) continue;
      const name=String(source ?? spec.module);
      if (id==='maxoperf') {uploads.push({name,params});continue;}
      const plugin = lookup(registry.reporters,id);
      const host = builtin(name);
      let reporter:Reporter|undefined;
      // A bare name only ever finds a built-in entry: plugin entries are namespaced.
      if (plugin && !id.includes(':')) reporter = await plugin.create!(params,{...context,builtin:host} as HostContext);
      else if (plugin) {
        // A reporter with options gets its own instance per session. Without create() it is a shared
        // singleton, so options it could never receive are refused instead of silently dropped.
        if (plugin.create) reporter = bounded(await plugin.create(params,{...context,provenance:{source:options.projectDir,path:`reporting[${plan.reporting.indexOf(spec)}]`}}),id);
        else if (Object.keys(params).length>1) throw new Error(`Reporter ${id} takes no options; give it a create() hook to accept configuration`);
        else reporter = bounded(plugin,id);
      }
      if (reporter) {register(reporter);continue;}
      // A bare unknown name in an existing file means the results upload. Without an API key
      // it stays an error, so a typo can never publish results anonymously.
      // A cloud run records its own results, so there is nothing to upload from here.
      const remote=plan.provisioning==='cloud' && plan.executions.length>0;
      if (!id.includes(':') && (remote || hasApiKey({...mapping(moduleSettings[name],name),...params}))) {
        options.log?.(remote ? `Reporter "${id}" is not built in; the cloud run records its own results.`
          : `Reporter "${id}" is not built in; uploading results to MaxoPerf. Use "maxoperf" to select this explicitly.`);
        uploads.push({name,params});
        continue;
      }
      throw new Error(`No reporter registered for "${id}". To upload results to MaxoPerf, use the "maxoperf" reporter.`);
    }
    if (!uploads.length || plan.provisioning==='cloud' && plan.executions.length) return;
    register(createMaxoPerfReporter(Object.assign({},...uploads.map(upload=>upload.params)),hostedSettings(moduleSettings,uploads.map(upload=>upload.name)),
      {entrypoint:options.entrypoint,artifactsDir:options.artifactsDir??options.projectDir,output:options.log,warning:options.warning,
        kpiPath:options.resultsFile,failed:()=>failed||options.terminationSignal?.aborted===true,results:sharedResults,functionalMode}));
  };
  // One observation after the work, so end-of-test checks never judge a reading taken before it.
  // Its start is the end time of the checks, so a slow final poll of one source cannot age another.
  let workEndMs: number | undefined;
  const observeAfterWork = async (completed: boolean) => {
    if (workEndMs !== undefined) return;
    workEndMs = Date.now();
    const interrupted=[options.signal,options.terminationSignal].filter(item=>item!==undefined);
    if (completed && !interrupted.some(item=>item.aborted))
      await Promise.all(monitors.map(item=>item.flush(AbortSignal.any(interrupted))));
  };
  try {
    if (plan.provisioning === 'local' && !plan.services.some(service => service.module === 'pip-install')) {
      releasePythonPath = await exposeExistingPythonPackages(options.projectDir, options.artifactsDir ?? options.projectDir, signal);
    }
    if (!prepareInOrder) await registerReporters();
    const services:Participant[] = [];
    let nextMonitor = 0;
    for (const spec of plan.services) {
      const id=spec.module; const {__sourceModule:source,...params}=spec;
      if (id === 'passfail') continue;
      // Builtin helpers also accept direct calls and compare against the resolved provider.
      const {'run-at':runAt,...settings}=params;
      const builtinParams = runAt == null ? settings : {...settings,'run-at':plan.provisioning};
      const host = builtin(String(source ?? spec.module),id==='monitoring'?nextMonitor++:-1);
      const entry = requireContribution(registry.services,id,'service');
      const native = id.includes(':') ? undefined : await entry.create(builtinParams,{...context,builtin:host} as HostContext);
      if (native) builtinServices.add(native);
      if (native && id==='monitoring' && Array.isArray(spec.criteria) && spec.criteria.length) monitors.push(native as ReturnType<typeof createMonitoringService>);
      const service = native ?? bounded(await entry.create(params,context),id);
      services.push(service);
      if (prepareInOrder) { started.push(service); await service.prepare?.(context); }
    }
    if (prepareInOrder) await registerReporters();
    const consumers = await createSampleConsumers(settings,moduleSettings,registry,context,options.projectDir,bounded);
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
        assertNoPluginContributions({plan,config});
        const settings={projectDir:options.projectDir,entrypoint:options.entrypoint,moduleSettings:mapping(moduleSettings.maxoperf,'modules.maxoperf')};
        entries.push({module:await requireContribution(registry.provisioners,provisioning,'provisioner').create(settings,context)});
      } else if (provisioning==='cloud') {
        const source=String((plan as RunPlan & {__sourceProvisioning?:string}).__sourceProvisioning ?? plan.provisioning);
        const providerSettings=hostedSettings(moduleSettings,[...plan.reporting.map(item=>String(item.__sourceModule ?? item.module)),source]);
        const workload={plan,config,projectDir:options.projectDir},hasLocalExecutions=plan.executions.length>0;
        const onRemoteResults=options.onRemoteResults && ((reports:{aggregate:unknown;errors:unknown},final:CloudFinalReport)=>{cloudReport=final;return options.onRemoteResults!(reports);});
        entries.push({module:await requireContribution(registry.provisioners,provisioning,'provisioner')
          .create({settings:providerSettings,options:{workload,source,hasLocalExecutions,onRemoteResults,output:options.log}},context)});
      } else {
        const provider = requireContribution(registry.provisioners, provisioning, 'provisioner');
        extension = bounded(await provider.create({plan, config}, context),provisioning,true);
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
        const scenarioCatalog = execution.executor === 'jmeter' && named !== undefined
          ? {...mapping(config.scenarios,'scenarios'), [named]:nativeScenario}
          : config.scenarios;
        const moduleName = typeof execution.settings.executor === 'string' ? execution.settings.executor : execution.executor;
        const executorSettings = {...mapping(moduleSettings[moduleName],moduleName)};
        // The resolver already consumed the alias. Only JMeter uses its class to select protocol handlers.
        if (execution.executor !== 'jmeter' && typeof executorSettings.class === 'string' &&
            builtinClass(executorSettings.class) === execution.executor) delete executorSettings.class;
        const adapterConfig = {...fileInputs(execution.settings), scenario:nativeScenario, scenarioId, scenarioName:execution.settings['scenario-ref'] ?? named ?? String(scenarioId),
          ...(execution.executor === 'jmeter' || execution.executor === 'gatling' ? {scenarioCatalog} : {}),
          ...(execution.executor === 'jmeter' || execution.executor === 'external-results-loader' ? {functionalMode} : {}),
          ...(execution.executor==='external-results-loader' ? {
            warning:options.warning ?? options.log, readers:registry.readers, readerModules:moduleSettings,
            // Report import progress sparsely: every 4,096 samples and at the end of each phase.
            importProgress:(p:{phase:string;events:number;done:boolean})=>{
              if(p.done||p.events%4096===0)(options.log??options.warning)?.(`Import ${p.phase}: ${p.events} samples${p.done?' (complete)':''}`);
            },
          } : {}),
          ...(execution.executor==='external-results-loader' && plan.provisioning==='local' ? {
            jtlLabelFilter:orderedJtlLabels(config),
          } : {}),
          ...(execution.executor==='external-results-loader' && execution.settings.tail===true ? {
            consolidationSettings:moduleSettings[aggregator],
            onJtlWatermark:(before:number)=>options.onSourceWatermark?.(index,before)} : {}),
          ...(remoteIds.has(execution.executor) && execution.settings['bridge-url']===undefined && settings['bridge-url']!==undefined ? {'bridge-url':settings['bridge-url']} : {}),
          ...(execution.executor==='pytest' && {functionalMode}),
          ...(execution.executor==='apiritif' && platformResults() && {functionalMode,onApiritifWatermark:async (before:number)=>{await options.onSourceWatermark?.(index,before);}}),
          ...(execution.executor==='selenium' && {
            publishUrl:settings.master_publish_url,functionalMode,fileSearchPaths:options.fileSearchPaths ?? [],
            ...(platformResults() && {onSeleniumWatermark:async (before:number)=>{await options.onSourceWatermark?.(index,before);}}),
            [seleniumRunnerSettings]:(runner:SeleniumRunner)=>mapping(moduleSettings[runner],runner),
          }),
          ...(execution.executor === 'jmeter' || execution.executor === 'gatling' ? {fileSearchPaths:options.fileSearchPaths ?? []} : {}),
          moduleSettings:executorSettings,
          // Classic process adapters validate the authored options and do not consume live-control scope.
          ...(classicIds.has(execution.executor) && !(execution.executor==='vegeta' && execution.settings['cohort-control']!==undefined)
            ? {} : {runId:options.runId, sessionId:options.sessionId, runnerId:options.runnerId}),
          projectDir:options.projectDir, artifactsDir:options.artifactsDir ?? options.projectDir,
          captureErrorBodies:options.captureErrorBodies ?? false};
        const module = bounded(await adapter.create(adapterConfig, pluginContext),execution.executor,true);
        const uncaptured = adapterConfig.captureErrorBodies === true && 'capturesErrorBodies' in adapter && adapter.capturesErrorBodies === false;
        const scopedContext = (ctx:LifecycleContext):LifecycleContext=>({...ctx,provenance:pluginContext.provenance,registerControl:pluginContext.registerControl,registerCohort:pluginContext.registerCohort,...(recorder.address && {[recordingProxy]:recorder.address,[recordingSpki]:recorder.spki})});
        entries.push({module:{
          prepare:async ctx=>{try {if (uncaptured) await scopedContext(ctx).emit({kind:'diagnostic',timestamp:Date.now(),executor:execution.executor,message:'Failed-exchange body capture is unavailable for this adapter; observations remain enabled'}); await module.prepare?.(scopedContext(ctx)); await options.controls?.refreshRevisions();} catch(error) {options.controls?.unregister(actorId);throw error;}},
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
      await runProviderLifecycle({provider:extension,services,consumers,reporters:reporterRoles},
        context,interval,() => { startedSecond = Math.floor(Date.now()/1000); },observeAfterWork,async module => {
          if (builtinServices.has(module)) deferredFinalizers.push(module);
          else await module.postProcess?.(context);
        });
    } else {
      services.push(...consumers,...reporterRoles);
      for (const service of services.slice(started.length)) { started.push(service); await service.prepare?.(context); }
      startedSecond = Math.floor(Date.now()/1000);
      for (const service of services) await service.startup?.(context);
      if (services.length) {
        checking = (async () => {
          while (!signal.aborted && !monitor.signal.aborted) {
            await sleep(interval, undefined, {signal: monitor.signal});
            for (const service of services) if (await service.check?.(context)) { controller.abort(serviceComplete); return; }
          }
        })().catch(error => {
          // A hung check is a fault even when the run ended while waiting for it.
          if (!monitor.signal.aborted) controller.abort(error);
          else if (error instanceof Error && error.name === 'PluginTimeoutError') remember(error);
        });
      }
      await runSchedule([{modules:entries}], {signal, context, maxConcurrency:plan.capacity, checkIntervalMs:interval});
    }
  } catch (error) {
    if (error !== serviceComplete && !(error instanceof CriteriaExit && error.exitCode === 0)) remember(error);
    controller.abort(error);
  }
  finally {
    endedSecond = Math.floor(Date.now()/1000);
    monitor.abort();
    // A provider lifecycle has already done this, before it shut its services down.
    try { await observeAfterWork(!failed && (!signal.aborted || controller.signal.reason===serviceComplete)); }
    catch (error) { remember(error); }
    const monitorEndMs = workEndMs!;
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
    // The same per-collector record a journey run keeps.
    if (collectors.length) {
      try {
        await writeFile(join(options.artifactsDir ?? options.projectDir,'monitor-results.json'),
          JSON.stringify({version:1,checks:criteria.monitorReports(),collectors,timeline:monitorTimeline(criteria.monitorReports())})+'\n',{flag:'wx',mode:0o600});
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code==='EEXIST') options.warning?.('Kept the existing monitor-results.json. Use a fresh artifact directory.');
        else remember(error);
      }
    }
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
    if (workloadTimeout) remember(workloadTimeout);
  }
  if (failed) throw failure;
  const transactions=sharedResults.snapshot().count;
  return {samples:hasTransaction ? transactions : transactions || samples, plugins:resolved, monitoring};
}
