import { readFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SDK_VERSION, validateInferenceProvider, type PluginContributions } from '@maxoperf/miniperf-sdk';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { builtinPlugin } from './builtin-plugin.js';
import { validatePluginHook } from './plugin-hooks.js';
import { resolvePluginTrust, verifyPluginSignature, type PluginTrust } from './plugin-trust.js';
import { satisfies, valid, validRange } from 'semver';
export const runtimePluginCapabilities = ['lifecycle','samples','reporter:lifecycle','capture:error-bodies'] as const;
// The host adds its own keys to what a contribution receives; the manifest schema describes only the plugin's options.
const hostKeys: Partial<Record<string, readonly string[]>> = {
  executors: ['executor', 'scenario', 'scenario-ref', 'scenarioId', 'scenarioName', 'moduleSettings', 'projectDir', 'artifactsDir', 'captureErrorBodies', 'runId', 'sessionId', 'runnerId',
    // The execution's own load shape and placement belong to the scheduler, not to the plugin's options.
    'concurrency', 'iterations', 'hold-for', 'ramp-up', 'steps', 'throughput', 'start-at', 'delay', 'files', 'scenario-id', 'scenarioRef',
    'load-source', 'load-segment', 'live-control', 'cohort-control'],
  reporters: ['module'], services: ['module', 'run-at', 'criteria'], aggregators: ['class'], listeners: ['class'], readers: ['data-file'],
};
export function ownOptions(kind: string, key: string, config: unknown): unknown {
  if (!object(config)) return config;
  if (kind === 'provisioners') {
    // A provisioner receives {plan, config}; its options are the whole configuration's modules entry.
    const modules = object(config.config) && object(config.config.modules) ? config.config.modules : {};
    return modules[key] ?? {};
  }
  const drop = hostKeys[kind];
  if (!drop) return config;
  const own = Object.fromEntries(Object.entries(config).filter(([name]) => !drop.includes(name)));
  return kind === 'executors' && object(config.moduleSettings) ? { ...config.moduleSettings, ...own } : own;
}
const kinds = ['hooks', 'executors', 'readers', 'provisioners', 'services', 'aggregators', 'listeners', 'reporters', 'installers', 'panels', 'tools', 'mcpTools', 'monitorSources', 'inferenceProviders',
  'schedulers', 'transports', 'requestHooks', 'extractors', 'checks', 'steps', 'dataSources'] as const;
/** The function each engine part needs. These kinds describe their options with their own `schema`. */
const engineKinds: Partial<Record<string, 'create' | 'extract' | 'check' | 'run'>> = {
  schedulers: 'create', transports: 'create', requestHooks: 'create', extractors: 'extract', checks: 'check', steps: 'run', dataSources: 'create',
};
type Kind = typeof kinds[number];
/** Kinds the 0.1.0 loader accepted but no command ever called; still load, never register. */
const deprecatedKinds = ['generators', 'converters', 'providers'];
export type PluginRegistry = { [K in Kind]: Map<string, NonNullable<PluginContributions[K]>[string]> };
export interface ResolvedPlugin { package: string; id: string; version: string; sdkVersion: string;
  /** Optional capabilities the plugin named: granted by this host, or unavailable and so run without. */
  optionalCapabilities: { granted: string[]; unavailable: string[] } }
export interface LoadPluginsOptions { projectDir: string; packages: readonly string[]; capabilities?: readonly string[];
  /** Trusted signers. Defaults to the built-in root key, settings.pluginTrust and MINIPERF_PLUGIN_TRUSTED_KEYS; unsigned plugins are refused unless opted in. */
  trust?: PluginTrust;
  /** Config `settings`, for `pluginTrust`. */
  settings?: unknown;
  /** Where a package is resolved from, when it is not projectDir. */
  packageDirs?: ReadonlyMap<string, string>;
  /** Project files the caller has granted. Each passes the same checks as a package, without a signature. */
  files?: readonly {name: string; load: () => Promise<unknown>}[] }

function object(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function entryPoint(exports: unknown): string | undefined {
  if (typeof exports === 'string') return exports;
  if (!object(exports)) return undefined;
  if ('.' in exports) return entryPoint(exports['.']);
  return entryPoint(exports.import ?? exports.default);
}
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
export async function resolvePluginPackage(projectDir: string, name: string): Promise<{ entry: string; version: string; dir: string }> {
  if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) throw new Error(`Invalid plugin package name: ${name}`);
  let dir = resolve(projectDir);
  while (true) {
    const base = join(dir, 'node_modules', name);
    let raw: string;
    try { raw = await readFile(join(base, 'package.json'), 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = dirname(dir);
      if (parent === dir) throw new Error(`Plugin package ${name} is not installed from ${projectDir}`);
      dir = parent; continue;
    }
    const pkg: unknown = JSON.parse(raw);
    if (!object(pkg) || pkg.name !== name || typeof pkg.version !== 'string' || !valid(pkg.version)) throw new Error(`Invalid package identity for plugin ${name}`);
    const relative = pkg.exports === undefined ? (typeof pkg.main === 'string' ? pkg.main : './index.js') : entryPoint(pkg.exports);
    if (!relative || (pkg.exports !== undefined && !relative.startsWith('./'))) throw new Error(`Plugin ${name} has no import entry point`);
    const entry = resolve(base, relative);
    if (!entry.startsWith(resolve(base) + sep)) throw new Error(`Plugin ${name} entry point escapes its package`);
    return {entry, version: pkg.version, dir: base};
  }
}
/** `jmeter` and `miniperf:jmeter` name the same entry. Any other name must be given in full. */
export function lookup<T>(map: ReadonlyMap<string, T>, name: string): T | undefined {
  return map.get(name) ?? (name.includes(':') ? undefined : map.get('miniperf:' + name));
}
interface LoadState { registry: PluginRegistry; resolved: ResolvedPlugin[]; configSchemas: Map<string, Record<string, unknown>>; ids: Set<string>; capabilities?: readonly string[] }
/** Checks one plugin and adds its contributions under `id:name`. Used for the built-in plugin, packages and files.
 * `host` marks the built-in plugin: it ships with this build, takes part in no negotiation and validates its own options. */
function registerPlugin(state: LoadState, source: {name: string; version: string; loaded: unknown; host?: true}): void {
  const {registry, ids} = state;
  const {name, version, loaded, host} = source;
  if (!object(loaded) || !object(loaded.manifest) || !object(loaded.contributions)) throw new Error(`Invalid plugin ${name}: expected manifest and contributions`);
  const m = loaded.manifest;
  if (typeof m.id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(m.id) || typeof m.sdkVersion !== 'string' || typeof m.packageVersion !== 'string' || !object(m.configSchema) || !['hooks','sampleKinds','controls','capabilities'].every(key => Array.isArray(m[key]) && (m[key] as unknown[]).every(v => typeof v === 'string' && v.length > 0))) throw new Error(`Invalid manifest for plugin ${name}`);
  if (m.id === 'miniperf' && !host) throw new Error(`Plugin ${name} cannot use the reserved ID miniperf`);
  if (m.packageVersion !== version) throw new Error(`Plugin ${name} manifest version ${m.packageVersion} differs from installed version ${version}`);
  if (!host && (!validRange(m.sdkVersion) || !satisfies(SDK_VERSION, m.sdkVersion))) throw new Error(`Plugin ${name} requires SDK ${m.sdkVersion}; host SDK is ${SDK_VERSION}`);
  if (ids.has(m.id)) throw new Error(`Duplicate plugin ID ${m.id} from ${name}`);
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
    if (deprecatedKinds.includes(kind)) {
      if (!object(entries)) throw new Error(`Invalid contribution kind ${kind} in plugin ${name}`);
      for (const [id, contribution] of Object.entries(entries)) {
        if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || !object(contribution) || typeof contribution.create !== 'function') throw new Error(`Invalid ${kind} contribution ${id} in plugin ${name}`);
      }
      process.emitWarning(`Plugin ${name} contributes deprecated kind ${kind}; no MiniPerf command calls it, so it is ignored`, {code: 'MINIPERF_PLUGIN_DEPRECATED_KIND'});
      continue;
    }
    if (!kinds.includes(kind as Kind) || !object(entries)) throw new Error(`Invalid contribution kind ${kind} in plugin ${name}`);
    for (const [id, contribution] of Object.entries(entries)) {
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || !object(contribution)) throw new Error(`Invalid ${kind} contribution ${id} in plugin ${name}`);
      if (['executors', 'readers', 'provisioners', 'services', 'aggregators', 'listeners', 'monitorSources'].includes(kind) && typeof contribution.create !== 'function') throw new Error(`Plugin ${name} contribution ${id} requires create()`);
      const needs = engineKinds[kind];
      if (needs) {
        if (typeof contribution[needs] !== 'function') throw new Error(`Plugin ${name} contribution ${id} requires ${needs}()`);
        if (contribution.close !== undefined && typeof contribution.close !== 'function') throw new Error(`Plugin ${name} contribution ${id} requires a function for close`);
        if (contribution.schema !== undefined) {
          try {
            if (!object(contribution.schema)) throw new Error('expected a JSON Schema object');
            new Ajv2020({ allErrors: true, strict: false }).compile(contribution.schema);
          } catch (error) { throw new Error(`Invalid options schema for ${m.id}:${id} in plugin ${name}: ${String(error)}`); }
        }
      }
      if (kind === 'reporters') {
        if (contribution.create !== undefined && typeof contribution.create !== 'function') throw new Error(`Reporter ${m.id}:${id} requires a function for create`);
        for (const phase of ['prepare','startup','check','shutdown','postProcess','onSample','flush']) {
          if (contribution[phase] !== undefined && typeof contribution[phase] !== 'function')
            throw new Error(`Reporter ${m.id}:${id} requires a function for ${phase}`);
        }
      }
      if (kind === 'hooks') validatePluginHook(`${m.id}:${id}`, contribution, effective);
      if (kind === 'installers' && typeof contribution.install !== 'function') throw new Error(`Installer ${m.id}:${id} requires install()`);
      if (kind === 'tools' && typeof contribution.run !== 'function') throw new Error(`Command tool ${m.id}:${id} requires run()`);
      if (kind === 'inferenceProviders') {
        if (!(m.capabilities as string[]).includes('assistant:inference')) throw new Error('Inference providers require the assistant:inference capability');
        validateInferenceProvider(contribution);
      }
      if (kind === 'mcpTools' && (!(m.capabilities as string[]).includes('mcp:read') || typeof contribution.evaluate !== 'function')) {
        throw new Error(`MCP tool ${m.id}:${id} requires mcp:read and evaluate()`);
      }
      const key = `${m.id}:${id}`;
      const map = registry[kind as Kind] as Map<string, unknown>;
      if (map.has(key)) throw new Error(`Duplicate contribution ${key} in ${kind}`);
      const hook = kind === 'installers' ? 'install' : 'create';
      const original = needs || !validate ? undefined : contribution[hook];
      if (typeof original === 'function') {
        const check = validate!;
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
  ids.add(m.id);
  if (host) return;
  state.configSchemas.set(m.id, m.configSchema);
  state.resolved.push({package:name, id:m.id, version, sdkVersion:m.sdkVersion, optionalCapabilities:{granted, unavailable:optional.filter(cap => !granted.includes(cap))}});
}
export async function loadPlugins(options: LoadPluginsOptions): Promise<{registry: PluginRegistry; resolved: ResolvedPlugin[];
  /** Manifest option schema per plugin ID. Kept apart from `resolved`, which run output records. */
  configSchemas: Map<string, Record<string, unknown>>}> {
  const registry = Object.fromEntries(kinds.map(kind => [kind, new Map()])) as PluginRegistry;
  const state: LoadState = {registry, resolved: [], configSchemas: new Map(), ids: new Set(), capabilities: options.capabilities};
  registerPlugin(state, {name: 'miniperf', version: builtinPlugin.manifest.packageVersion, loaded: builtinPlugin, host: true});
  const trust = options.trust ?? await resolvePluginTrust(options.settings);
  const sources = [...options.packages.map(name => ({name, load: async () => {
    const located = await resolvePluginPackage(options.packageDirs?.get(name) ?? options.projectDir, name);
    await verifyPluginSignature(name, located.dir, trust);
    return {version: located.version, loaded: (await import(pathToFileURL(located.entry).href)).default as unknown};
  }})), ...(options.files ?? []).map(file => ({name: file.name, load: async () => ({version: '0.0.0', loaded: await file.load()})}))];
  for (const source of sources) registerPlugin(state, {name: source.name, ...await source.load()});
  return {registry, resolved: state.resolved, configSchemas: state.configSchemas};
}
