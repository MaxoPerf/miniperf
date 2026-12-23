// MiniPerf's own parts, registered through the same loader as any other plugin.
import { SDK_VERSION, type LifecycleContext, type LifecycleModule, type MonitorPoll, type PluginContributions, type PluginManifest } from '@maxoperf/miniperf-sdk';
import { hostContributions } from './builtin-hosts.js';
import { builtinIds, executorGroups } from './builtin-modules.js';
import { monitorFactories } from './services/monitor-signals.js';
import type { BuiltinOptions } from './services.js';
import { journeyContributions } from './journey/builtin-parts.js';

/** What the session hands a built-in part. External plugins receive a plain `LifecycleContext`. */
export type HostContext = LifecycleContext & {builtin: BuiltinOptions};

/** The module is imported when a run first creates it. */
const lazy = (load: () => Promise<LifecycleModule>): LifecycleModule =>
  ({create: async (config, context) => (await load()).create(config, context)});
const executors = (ids: readonly string[], load: () => Promise<Record<string, LifecycleModule>>) =>
  ids.map(id => [id, lazy(async () => (await load())[id])] as const);
/** A part the session handles by name. Its entry only completes the list. */
const host = (id: string) => ({create(): never { throw new Error(`miniperf:${id} is part of the MiniPerf host and cannot be created directly`); }});
const entries = <T>(ids: readonly string[], entry: (id: string) => T) => Object.fromEntries(ids.map(id => [id, entry(id)]));
const hostServices = new Set(['passfail']), hostReporters = new Set(['console', 'maxoperf']);

export const builtinPlugin: {manifest: PluginManifest; contributions: PluginContributions} = {
  manifest: {id:'miniperf', packageVersion:'0.0.0', sdkVersion:SDK_VERSION, configSchema:{}, hooks:[], sampleKinds:[], controls:[], capabilities:[]},
  contributions: {
    // Schedulers, transports, steps, extractors, checks and data sources of journeys.
    ...journeyContributions as unknown as PluginContributions,
    // Parts whose shape differs from the public contract of their kind.
    ...hostContributions as unknown as PluginContributions,
    executors: Object.fromEntries([
      ...executors(executorGroups.load, async () => (await import('./executors/load.js')).loadExecutors),
      ...executors(executorGroups.functional, async () => (await import('./executors/functional.js')).functionalExecutors),
      ...executors(executorGroups.classic, async () => (await import('./executors/classic.js')).classicExecutors),
      ...executors(executorGroups.replay, async () => (await import('./executors/replay.js')).replayExecutors),
      ...executors(executorGroups.remote, async () => (await import('./executors/remote.js')).remoteExecutors),
    ]),
    services: entries(builtinIds.services, id => hostServices.has(id) ? host(id) : {
      create: async (spec, context) => (await import('./services.js')).createBuiltinService(id, spec as Record<string, unknown>, (context as HostContext).builtin)!,
    } satisfies LifecycleModule),
    reporters: entries(builtinIds.reporters, id => hostReporters.has(id) ? host(id) : {
      create: async (spec: unknown, context: LifecycleContext) => (await import('./services.js')).createBuiltinReporter(id, spec as Record<string, unknown>, (context as HostContext).builtin)!,
    }),
    aggregators: entries(builtinIds.aggregators, host),
    provisioners: {
      local: host('local'),
      cloud: {create: async (config) => {
        const {createMaxoPerfCloudProvisioner} = await import('./services/maxoperf-provider.js');
        const {settings, options} = config as {settings: Parameters<typeof createMaxoPerfCloudProvisioner>[0]; options: Parameters<typeof createMaxoPerfCloudProvisioner>[1]};
        return createMaxoPerfCloudProvisioner(settings, options);
      }},
      maxoperf: {create: async (config) => {
        const {provisionerFromSettings} = await import('./services/provider-console.js');
        const module = await provisionerFromSettings(config as Parameters<typeof provisionerFromSettings>[0]);
        if (!module) throw new Error('MaxoPerf provisioner is unavailable');
        return module;
      }},
    },
    monitorSources: entries(builtinIds.monitorSources, id => ({
      create: (config: Record<string, unknown>, {timeoutMs}: {timeoutMs: number}) => monitorFactories[id](id, config, timeoutMs) as MonitorPoll,
    })),
  },
};

export const builtinExecutors: Readonly<Record<string, LifecycleModule>> = Object.freeze({...builtinPlugin.contributions.executors});
