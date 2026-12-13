import { readFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SDK_VERSION, validateInferenceProvider, type PluginContributions } from '@maxoperf/miniperf-sdk';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { satisfies, valid, validRange } from 'semver';
export const runtimePluginCapabilities = ['lifecycle','samples','reporter:lifecycle'] as const;
const kinds = ['executors', 'readers', 'generators', 'converters', 'provisioners', 'services', 'aggregators', 'listeners', 'reporters', 'installers', 'providers', 'panels', 'tools', 'mcpTools', 'monitorSources', 'inferenceProviders'] as const;
type Kind = typeof kinds[number];
export type PluginRegistry = { [K in Kind]: Map<string, NonNullable<PluginContributions[K]>[string]> };
export interface ResolvedPlugin { package: string; id: string; version: string; sdkVersion: string }
export interface LoadPluginsOptions { projectDir: string; packages: readonly string[]; capabilities?: readonly string[] }

function object(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function entryPoint(exports: unknown): string | undefined {
  if (typeof exports === 'string') return exports;
  if (!object(exports)) return undefined;
  if ('.' in exports) return entryPoint(exports['.']);
  return entryPoint(exports.import ?? exports.default);
}
export async function resolvePluginPackage(projectDir: string, name: string): Promise<{ entry: string; version: string }> {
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
    return {entry, version: pkg.version};
  }
}
export async function loadPlugins(options: LoadPluginsOptions): Promise<{registry: PluginRegistry; resolved: ResolvedPlugin[]}> {
  const registry = Object.fromEntries(kinds.map(kind => [kind, new Map()])) as PluginRegistry;
  const resolved: ResolvedPlugin[] = [];
  const ids = new Set<string>();
  for (const name of options.packages) {
    const located = await resolvePluginPackage(options.projectDir, name);
    const loaded: unknown = (await import(pathToFileURL(located.entry).href)).default;
    if (!object(loaded) || !object(loaded.manifest) || !object(loaded.contributions)) throw new Error(`Invalid plugin ${name}: expected manifest and contributions`);
    const m = loaded.manifest;
    if (typeof m.id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(m.id) || typeof m.sdkVersion !== 'string' || typeof m.packageVersion !== 'string' || !object(m.configSchema) || !['hooks','sampleKinds','controls','capabilities'].every(key => Array.isArray(m[key]) && (m[key] as unknown[]).every(v => typeof v === 'string' && v.length > 0))) throw new Error(`Invalid manifest for plugin ${name}`);
    if (m.packageVersion !== located.version) throw new Error(`Plugin ${name} manifest version ${m.packageVersion} differs from installed version ${located.version}`);
    if (!validRange(m.sdkVersion) || !satisfies(SDK_VERSION, m.sdkVersion)) throw new Error(`Plugin ${name} requires SDK ${m.sdkVersion}; host SDK is ${SDK_VERSION}`);
    if (ids.has(m.id)) throw new Error(`Duplicate plugin ID ${m.id} from ${name}`);
    const missing = (m.capabilities as string[]).filter(cap => !options.capabilities?.includes(cap));
    if (missing.length) throw new Error(`Plugin ${name} requires unavailable capabilities: ${missing.join(', ')}`);
    let validate: ReturnType<Ajv2020['compile']>;
    try { validate = new Ajv2020({ allErrors: true, strict: false }).compile(m.configSchema); }
    catch (error) { throw new Error(`Invalid config schema for plugin ${name}: ${String(error)}`); }
    for (const [kind, entries] of Object.entries(loaded.contributions)) {
      if (!kinds.includes(kind as Kind) || !object(entries)) throw new Error(`Invalid contribution kind ${kind} in plugin ${name}`);
      for (const [id, contribution] of Object.entries(entries)) {
        if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || !object(contribution)) throw new Error(`Invalid ${kind} contribution ${id} in plugin ${name}`);
        if (['executors', 'readers', 'generators', 'converters', 'provisioners', 'services', 'aggregators', 'listeners', 'providers', 'monitorSources'].includes(kind) && typeof contribution.create !== 'function') throw new Error(`Plugin ${name} contribution ${id} requires create()`);
        if (kind === 'reporters') {
          for (const phase of ['prepare','startup','check','shutdown','postProcess','onSample','flush']) {
            if (contribution[phase] !== undefined && typeof contribution[phase] !== 'function')
              throw new Error(`Reporter ${m.id}:${id} requires a function for ${phase}`);
          }
        }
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
        const original = contribution[hook];
        if (typeof original === 'function') {
          map.set(key, { ...contribution, [hook](config: unknown, context: { provenance?: { source: string; path?: string } }) {
            if (!validate(config)) {
              const location = context?.provenance ? ` at ${context.provenance.source}${context.provenance.path ? `:${context.provenance.path}` : ''}` : '';
              throw new Error(`Invalid configuration for ${key}${location}: ${validate.errors?.map(error => `${error.instancePath || '/'} ${error.message}`).join('; ')}`);
            }
            return original.call(contribution, config, context);
          } });
        } else map.set(key, contribution);
      }
    }
    ids.add(m.id);
    resolved.push({package:name, id:m.id, version:located.version, sdkVersion:m.sdkVersion});
  }
  return {registry, resolved};
}
