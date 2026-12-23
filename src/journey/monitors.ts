import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { LifecycleContext, MonitorSourceFactory } from '@maxoperf/miniperf-sdk';
import { parse } from 'yaml';
import { formatBreach, MonitorCriteria, monitorTimeline } from '../monitor-criteria.js';
import { monitorRecording } from '../monitor-recording.js';
import { instantiateMonitor, monitorInclude } from '../monitor-template.js';
import { isObject, type RunPlan } from '../plan.js';
import { CriteriaExit } from '../run-criteria.js';
import { signalKinds } from '../services/monitor-signals.js';
import { createMonitoringService, type MonitorHealth } from '../services/monitoring.js';
import { workloadService } from '../workload-keys.js';
import { localFile } from './dependencies.js';

type Row = Record<string, unknown>;
export interface Monitors {
  inline: Row;
  includes: { spec: ReturnType<typeof monitorInclude>; document: unknown }[];
  /** Project-relative include files and their digests, for bundles and revisions. */
  files: Map<string, string>;
}

/** Read `monitors` without resolving environment bindings, credentials or running anything. */
export function readMonitors(value: unknown, root: string): Monitors | undefined {
  if (value === undefined) return;
  if (!isObject(value)) throw Error('monitors must be a mapping');
  const { include = [], ...inline } = value;
  if (Object.hasOwn(inline, 'module') || Object.hasOwn(inline, 'run-at'))
    throw Error('monitors: unsupported option ' + (Object.hasOwn(inline, 'module') ? 'module' : 'run-at'));
  if (!Array.isArray(include) || include.length > 128) throw Error('monitors.include must list up to 128 files');
  const files = new Map<string, string>(),
    names = new Set<string>();
  const includes = include.map((item) => {
    const spec = monitorInclude(item);
    if (names.has(spec.as)) throw Error('Expected unique monitor namespaces');
    names.add(spec.as);
    const path = localFile(root, spec.path);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let bytes: Buffer;
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 1024 * 1024) throw Error('Monitor include must be a file up to 1 MiB');
      bytes = readFileSync(fd);
    } finally {
      closeSync(fd);
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (spec.sha256 && spec.sha256 !== sha256) throw Error('Monitor include changed: ' + spec.path);
    files.set(relative(root, path).split(sep).join('/'), sha256);
    return { spec, document: parse(bytes.toString('utf8'), { maxAliasCount: 50 }) as unknown };
  });
  return { inline, includes, files };
}

export function resolveMonitors({ inline, includes }: Monitors, env: NodeJS.ProcessEnv): Row {
  const service: Row = { ...workloadService({ ...inline, module: 'monitoring' }) };
  for (const { spec, document } of includes) {
    for (const [key, value] of Object.entries(instantiateMonitor(document, spec, env) as Row)) {
      if (key === 'module') continue;
      if (key === 'replay') service.replay = service.replay === true || value === true;
      else if (Array.isArray(value) && (service[key] === undefined || Array.isArray(service[key])))
        service[key] = [...((service[key] as unknown[]) ?? []), ...value];
      else throw Error('Conflicting monitor settings: ' + key);
    }
  }
  return service;
}

export interface MonitorRunOptions {
  /** How many journey failure criteria are numbered before the monitor rules. */
  ruleOffset?: number;
  directory: string;
  signal: AbortSignal;
  permissions?: readonly string[];
  sources?: Readonly<Record<string, MonitorSourceFactory>>;
  partition?: { index: number; count: number };
  env?: NodeJS.ProcessEnv;
  warning?: (message: string) => void;
}

// Misspelled signal names must fail before load, not as "no samples" after it.
function checkBindings(spec: Row, sources: MonitorRunOptions['sources']) {
  const signals = new Set<string>();
  for (const [kind, rows] of Object.entries(spec)) {
    if (kind === 'derived') {
      for (const row of Array.isArray(rows) ? rows : []) if (isObject(row)) signals.add(JSON.stringify([row.label, row.metric]));
      continue;
    }
    if (kind === 'criteria' || kind === 'module' || kind === 'replay') continue;
    if (!signalKinds.has(kind) && !Object.hasOwn(sources ?? {}, kind)) return;
    for (const row of Array.isArray(rows) ? rows : [])
      if (isObject(row)) signals.add(JSON.stringify([row.label, row.metric]));
  }
  for (const rule of Array.isArray(spec.criteria) ? spec.criteria : [])
    if (isObject(rule) && !signals.has(JSON.stringify([rule.source, rule.metric])))
      throw Error('Monitor criterion has no matching source: ' + rule.source + '.' + rule.metric);
}

/**
 * Exactly one worker polls a distributed run: partition 0. Other workers get
 * nothing back, so provider quotas and verdicts are not multiplied. A lost
 * owner is not replaced; its supervisor must fail the run.
 */
export async function startMonitors(monitors: Monitors, options: MonitorRunOptions) {
  if (options.partition && options.partition.index !== 0) return;
  const spec = resolveMonitors(monitors, options.env ?? process.env);
  const warning = options.warning ?? ((message: string) => process.emitWarning(message));
  const breach = new AbortController(),
    closing = new AbortController();
  let stopped: CriteriaExit | undefined, broken: unknown;
  const criteria = new MonitorCriteria(
    [spec as RunPlan['services'][number]],
    // Journey rules take the first numbers, so every position names one rule.
    options.ruleOffset ?? 0,
    ({ rule, message }) => {
      stopped ??= new CriteriaExit(3, message, { rule });
      breach.abort(stopped);
    },
    warning,
  );
  checkBindings(spec, options.sources);
  await mkdir(options.directory, { recursive: true });
  // Evidence is written after the load. Refuse a used directory before it.
  for (const name of ['monitor-results.json', 'monitor-replay.json'])
    if (existsSync(join(options.directory, name))) throw Error('Use a new results directory: ' + name + ' exists');
  const recording = monitorRecording({ services: [spec] } as unknown as RunPlan, options.directory);
  const collectors: MonitorHealth[] = [];
  const service = createMonitoringService(spec, {
    artifactsDir: options.directory,
    monitorPermissions: options.permissions,
    monitorSources: options.sources,
    warning,
    onMonitoring: (sample) => {
      recording?.add(0, sample);
      criteria.add(sample, 0);
    },
    onMonitoringGap: (source, metric, reason) => {
      recording?.gap(0, source, metric, reason);
      criteria.gap(source, metric, 0, reason);
    },
    onMonitorHealth: (health) => collectors.push(health),
  });
  const context: LifecycleContext = {
    signal: AbortSignal.any([options.signal, closing.signal]),
    emit: async () => {},
    reportFailure: (error) => {
      broken ??= error;
      breach.abort(error);
    },
  };
  await service.prepare?.(context);
  try {
    await service.startup?.(context);
  } catch (error) {
    await service.shutdown?.(context);
    throw error;
  }
  // Counter-based sources sample on check; query and command sources pace themselves.
  const checking = (async () => {
    while (!context.signal.aborted) {
      await service.check(context);
      await delay(250, undefined, { signal: context.signal }).catch(() => {});
    }
  })().catch(context.reportFailure);

  return {
    signal: breach.signal,
    /** One row per rule and series, with the number a verdict names it by. */
    reports: () => criteria.reports(true).map(({number, ...row}) => ({...row, rule: row.name, position: {rule: number!}})),
    /** Returns the failure the run must end with, if monitoring caused one. */
    async finish(runFailed: boolean): Promise<unknown> {
      // The work has ended. Checks judge evidence age from here, not from after the final polls.
      const ended = Date.now();
      // A failing flush, cleanup or recording must not lose the evidence of what was observed.
      const problems: unknown[] = [];
      try {
        if (!runFailed && !breach.signal.aborted && !options.signal.aborted) await service.flush(context.signal);
      } catch (error) {
        problems.push(error);
      } finally {
        closing.abort();
        await checking;
        try {
          await service.shutdown?.(context);
        } catch (error) {
          problems.push(error);
        }
      }
      const verdict = criteria.finish(ended);
      const failure =
        stopped ?? broken ?? (runFailed || !verdict ? undefined : new CriteriaExit(3, verdict.message, { rule: verdict.rule }));
      try {
        await recording?.save(ended);
      } catch (error) {
        problems.push(error);
      }
      const checks = criteria.reports(),
        timeline = monitorTimeline(checks);
      for (const breach of timeline) warning('Monitor timeline: ' + formatBreach(breach));
      await writeFile(
        join(options.directory, 'monitor-results.json'),
        JSON.stringify({ version: 1, checks, collectors, timeline }) + '\n',
        { flag: 'wx', mode: 0o600 },
      );
      if (problems.length) throw problems.length === 1 ? problems[0] : new AggregateError(problems, 'Monitoring finish failed');
      return failure;
    },
  };
}
