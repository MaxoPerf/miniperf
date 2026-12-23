// The plugin registry and the one function that fills it, for the built-in plugin, packages and files.
// Kept apart from the loader, so the journey engine can register its own parts without reaching the built-in executors.
import { SDK_VERSION, validateInferenceProvider, type PluginContributions, type PluginManifest } from '@maxoperf/miniperf-sdk';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { satisfies, validRange } from 'semver';
import { object, ownOptions } from './plugin-package.js';
import { validatePluginHook } from './plugin-hooks.js';

const kinds = ['hooks', 'executors', 'readers', 'provisioners', 'services', 'aggregators', 'listeners', 'reporters', 'installers', 'panels', 'tools', 'mcpTools', 'monitorSources', 'inferenceProviders',
  'schedulers', 'transports', 'requestHooks', 'extractors', 'checks', 'steps', 'dataSources'] as const;
/** The function each engine part needs. These kinds describe their options with their own `schema`. */
const engineKinds: Partial<Record<string, 'create' | 'extract' | 'check' | 'run'>> = {
  schedulers: 'create', transports: 'create', requestHooks: 'create', extractors: 'extract', checks: 'check', steps: 'run', dataSources: 'create',
};
type Kind = typeof kinds[number];
/** Kinds the 0.1.0 loader accepted but no command ever called; still load, never register. */
const deprecatedKinds = ['generators', 'converters', 'providers'];
/** A built-in part whose shape differs from the public contract of its kind. Only the built-in plugin can provide one. */
export interface HostPart<T = unknown> { load(): T | Promise<T> }
export type PluginRegistry = { [K in Kind]: Map<string, NonNullable<PluginContributions[K]>[string]> } & {
  /** Built-in host parts by `KIND/miniperf:NAME`. The maps above hold only parts that follow the public contracts. */
  host: Map<string, HostPart> };
/** Every part in the registry, by kind and full name. */
export const registeredParts = ({host, ...kinds}: PluginRegistry) => [
  ...Object.entries(kinds).flatMap(([kind, map]) => [...map.keys()].map(id => ({kind, id}))),
  ...[...host.keys()].map(key => ({kind: key.slice(0, key.indexOf('/')), id: key.slice(key.indexOf('/') + 1)}))];
export interface ResolvedPlugin { package: string; id: string; version: string; sdkVersion: string;
  /** Optional capabilities the plugin named: granted by this host, or unavailable and so run without. */
  optionalCapabilities: { granted: string[]; unavailable: string[] } }

class PluginTimeoutError extends Error { override name='PluginTimeoutError'; }
/** A plugin that never settles must not hold the run or skip other modules' teardown.
 * prepare and startup stay unbounded: installs and warm-ups can legitimately be long.
 * A workload's check can run its whole load before returning, so with `workload` set its
 * limit starts only once the run is being stopped. */
export function boundPlugin<T extends object>(module: T, id: string, timeoutMs: number,
  workload?: {onTimeout:(error:Error)=>void}): T {
  const bounded = {...module} as Record<string, unknown>;
  for (const phase of ['prepare','startup','onSample','check','shutdown','postProcess','flush']) {
    const hook = (module as Record<string, unknown>)[phase];
    if (typeof hook !== 'function') continue;
    if (phase==='prepare' || phase==='startup') { bounded[phase] = hook.bind(module); continue; }
    bounded[phase] = (...args: unknown[]) => {
      let result: unknown;
      try { result = hook.apply(module, args); }
      catch (error) { return Promise.reject(error); }
      // A hook that already returned needs no timer, which keeps onSample cheap.
      if (typeof (result as PromiseLike<unknown> | undefined)?.then !== 'function') return result;
      const stop = workload && phase==='check' ? (args[0] as {signal:AbortSignal}).signal : undefined;
      let timer: ReturnType<typeof setTimeout> | undefined, arm: (() => void) | undefined;
      return Promise.race([result, new Promise((_, reject) => {
        arm = () => { timer = setTimeout(() => {
          const error = new PluginTimeoutError(`Plugin ${id} ${phase}() did not finish within ${timeoutMs} ms`);
          if (stop) workload!.onTimeout(error);
          reject(error);
        }, timeoutMs); };
        if (!stop || stop.aborted) arm(); else stop.addEventListener('abort', arm, {once:true});
      })]).finally(() => { if (arm) stop?.removeEventListener('abort', arm); clearTimeout(timer); });
    };
  }
  return bounded as T;
}
/** `jmeter` and `miniperf:jmeter` name the same entry. Any other name must be given in full. */
export function lookup<T>(map: ReadonlyMap<string, T>, name: string): T | undefined {
  return map.get(name) ?? (name.includes(':') ? undefined : map.get('miniperf:' + name));
}
export interface LoadState { registry: PluginRegistry; resolved: ResolvedPlugin[]; configSchemas: Map<string, Record<string, unknown>>; ids: Set<string>; capabilities?: readonly string[] }
export const newLoadState = (capabilities?: readonly string[]): LoadState => ({
  registry: {...Object.fromEntries(kinds.map(kind => [kind, new Map()])), host: new Map()} as unknown as PluginRegistry,
  resolved: [], configSchemas: new Map(), ids: new Set(), capabilities});
/** Checks one plugin and adds its contributions under `id:name`. Used for the built-in plugin, packages and files.
 * `host` marks the built-in plugin: it ships with this build, takes part in no negotiation and validates its own options. */
export function registerPlugin(state: LoadState, source: {name: string; version: string; loaded: unknown; host?: true}): void {
  const {registry, ids} = state;
  const {name, version, loaded, host} = source;
  if (!object(loaded) || !object(loaded.manifest) || !object(loaded.contributions)) throw new Error(`Invalid plugin ${name}: expected manifest and contributions`);
  const m = loaded.manifest;
  // Read once: a getter could pass the check for the reserved ID and then answer something else.
  const pluginId = m.id;
  if (typeof pluginId !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(pluginId) || typeof m.sdkVersion !== 'string' || typeof m.packageVersion !== 'string' || !object(m.configSchema) || !['hooks','sampleKinds','controls','capabilities'].every(key => Array.isArray(m[key]) && (m[key] as unknown[]).every(v => typeof v === 'string' && v.length > 0))) throw new Error(`Invalid manifest for plugin ${name}`);
  if (pluginId === 'miniperf' && !host) throw new Error(`Plugin ${name} cannot use the reserved ID miniperf`);
  if (m.packageVersion !== version) throw new Error(`Plugin ${name} manifest version ${m.packageVersion} differs from installed version ${version}`);
  if (!host && (!validRange(m.sdkVersion) || !satisfies(SDK_VERSION, m.sdkVersion))) throw new Error(`Plugin ${name} requires SDK ${m.sdkVersion}; host SDK is ${SDK_VERSION}`);
  if (ids.has(pluginId)) throw new Error(`Duplicate plugin ID ${pluginId} from ${name}`);
  const missing = (m.capabilities as string[]).filter(cap => !state.capabilities?.includes(cap));
  if (missing.length) throw new Error(`Plugin ${name} requires unavailable capabilities: ${missing.join(', ')}`);
  // Optional capabilities are negotiated: a host that lacks one still loads the plugin, which then runs without it.
  if (m.optionalCapabilities !== undefined && (!Array.isArray(m.optionalCapabilities) || !m.optionalCapabilities.every(v => typeof v === 'string' && v.length > 0))) throw new Error(`Invalid manifest for plugin ${name}`);
  const optional = [...new Set((m.optionalCapabilities ?? []) as string[])].filter(cap => !(m.capabilities as string[]).includes(cap));
  const granted = optional.filter(cap => state.capabilities?.includes(cap));
  const effective = [...(m.capabilities as string[]), ...granted];
  let validate: ReturnType<Ajv2020['compile']> | undefined;
  try { if (!host) validate = new Ajv2020({ allErrors: true, strict: false }).compile(m.configSchema); }
  catch (error) { throw new Error(`Invalid config schema for plugin ${name}: ${String(error)}`); }
  for (const [kind, entries] of Object.entries(loaded.contributions)) {
    // Some built-in kinds, such as browser session providers, have no public contract.
    if (!host && !kinds.includes(kind as Kind) && !deprecatedKinds.includes(kind)) throw new Error(`Invalid contribution kind ${kind} in plugin ${name}`);
    if (deprecatedKinds.includes(kind)) {
      if (!object(entries)) throw new Error(`Invalid contribution kind ${kind} in plugin ${name}`);
      for (const [id, contribution] of Object.entries(entries)) {
        if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || !object(contribution) || typeof contribution.create !== 'function') throw new Error(`Invalid ${kind} contribution ${id} in plugin ${name}`);
      }
      process.emitWarning(`Plugin ${name} contributes deprecated kind ${kind}; no MiniPerf command calls it, so it is ignored`, {code: 'MINIPERF_PLUGIN_DEPRECATED_KIND'});
      continue;
    }
    if (!object(entries)) throw new Error(`Invalid contribution kind ${kind} in plugin ${name}`);
    for (const [id, contribution] of Object.entries(entries)) {
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || !object(contribution)) throw new Error(`Invalid ${kind} contribution ${id} in plugin ${name}`);
      if (host && typeof contribution.load === 'function') {
        const key = `${kind}/${pluginId}:${id}`;
        if (registry.host.has(key)) throw new Error(`Duplicate contribution ${pluginId}:${id} in ${kind}`);
        registry.host.set(key, contribution as unknown as HostPart);
        continue;
      }
      if (!kinds.includes(kind as Kind)) throw new Error(`Invalid contribution kind ${kind} in plugin ${name}`);
      if (['executors', 'readers', 'provisioners', 'services', 'aggregators', 'listeners', 'monitorSources'].includes(kind) && typeof contribution.create !== 'function') throw new Error(`Plugin ${name} contribution ${id} requires create()`);
      const needs = engineKinds[kind];
      if (needs) {
        if (typeof contribution[needs] !== 'function') throw new Error(`Plugin ${name} contribution ${id} requires ${needs}()`);
        if (contribution.close !== undefined && typeof contribution.close !== 'function') throw new Error(`Plugin ${name} contribution ${id} requires a function for close`);
      }
      // A sample consumer may describe its own options. Without that, the manifest schema does.
      let options = validate;
      if ((needs || kind === 'listeners' || kind === 'aggregators') && contribution.schema !== undefined) {
        try {
          if (!object(contribution.schema)) throw new Error('expected a JSON Schema object');
          options = new Ajv2020({ allErrors: true, strict: false }).compile(contribution.schema);
        } catch (error) { throw new Error(`Invalid options schema for ${pluginId}:${id} in plugin ${name}: ${String(error)}`); }
      }
      if (kind === 'reporters') {
        if (contribution.create !== undefined && typeof contribution.create !== 'function') throw new Error(`Reporter ${pluginId}:${id} requires a function for create`);
        for (const phase of ['prepare','startup','check','shutdown','postProcess','onSample','flush']) {
          if (contribution[phase] !== undefined && typeof contribution[phase] !== 'function')
            throw new Error(`Reporter ${pluginId}:${id} requires a function for ${phase}`);
        }
      }
      if (kind === 'hooks') validatePluginHook(`${pluginId}:${id}`, contribution, effective);
      if (kind === 'installers' && typeof contribution.install !== 'function') throw new Error(`Installer ${pluginId}:${id} requires install()`);
      if (kind === 'tools' && typeof contribution.run !== 'function') throw new Error(`Command tool ${pluginId}:${id} requires run()`);
      if (kind === 'inferenceProviders') {
        if (!(m.capabilities as string[]).includes('assistant:inference')) throw new Error('Inference providers require the assistant:inference capability');
        validateInferenceProvider(contribution);
      }
      if (kind === 'mcpTools' && (!(m.capabilities as string[]).includes('mcp:read') || typeof contribution.evaluate !== 'function')) {
        throw new Error(`MCP tool ${pluginId}:${id} requires mcp:read and evaluate()`);
      }
      const key = `${pluginId}:${id}`;
      const map = registry[kind as Kind] as Map<string, unknown>;
      if (map.has(key)) throw new Error(`Duplicate contribution ${key} in ${kind}`);
      const hook = kind === 'installers' ? 'install' : 'create';
      const original = needs || !options ? undefined : contribution[hook];
      if (typeof original === 'function') {
        const check = options!;
        map.set(key, { ...contribution, ...(kind === 'executors' && { capturesErrorBodies: effective.includes('capture:error-bodies') }), [hook](config: unknown, context: { provenance?: { source: string; path?: string } }) {
          if (!check(ownOptions(kind, key, config))) {
            const location = context?.provenance ? ` at ${context.provenance.source}${context.provenance.path ? `:${context.provenance.path}` : ''}` : '';
            throw new Error(`Invalid configuration for ${key}${location}: ${check.errors?.map(error => `${error.instancePath || '/'} ${error.message}`).join('; ')}`);
          }
          return original.call(contribution, config, context);
        } });
      } else map.set(key, contribution);
    }
  }
  ids.add(pluginId);
  if (host) return;
  state.configSchemas.set(pluginId, m.configSchema);
  state.resolved.push({package:name, id:pluginId, version, sdkVersion:m.sdkVersion, optionalCapabilities:{granted, unavailable:optional.filter(cap => !granted.includes(cap))}});
}

export const builtinManifest: PluginManifest = {id:'miniperf', packageVersion:'0.0.0', sdkVersion:SDK_VERSION, configSchema:{}, hooks:[], sampleKinds:[], controls:[], capabilities:[]};
/** A registry with built-in parts only, for code that must not reach all of them. */
export function builtinRegistry(contributions: object): PluginRegistry {
  const state = newLoadState();
  registerPlugin(state, {name:'miniperf', version:'0.0.0', host:true, loaded:{manifest:builtinManifest, contributions}});
  return state.registry;
}
