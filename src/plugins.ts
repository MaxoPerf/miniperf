import { readFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SDK_VERSION, type PluginContributions } from '@maxoperf/miniperf-sdk';
const kinds = ['executors', 'readers', 'generators', 'converters', 'provisioners', 'services', 'aggregators', 'listeners', 'reporters', 'installers', 'providers', 'panels', 'tools'] as const;
type Kind = typeof kinds[number];
export type PluginRegistry = { [K in Kind]: Map<string, NonNullable<PluginContributions[K]>[string]> };
export interface ResolvedPlugin { package: string; id: string; version: string; sdkVersion: string }
export interface LoadPluginsOptions { projectDir: string; packages: readonly string[]; capabilities?: readonly string[] }

function version(value: string): number[] | undefined {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);
  return match ? match.slice(1).map(Number) : undefined;
}
function compare(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
/** Supported ranges: exact versions, *, caret, tilde, and comparator sets joined by ||. */
function accepts(range: string): boolean {
  const current = version(SDK_VERSION)!;
  return range.split('||').some(part => {
    const terms = part.trim().split(/\s+/);
    return terms.length > 0 && terms.every(term => {
      if (term === '*') return true;
      const match = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(term);
      if (!match) return false;
      const target = version(match[2]);
      if (!target) return false;
      const c = compare(current, target);
      switch (match[1]) {
        case '^': {
          const upper = target[0] ? [target[0] + 1, 0, 0] : target[1] ? [0, target[1] + 1, 0] : [0, 0, target[2] + 1];
          return c >= 0 && compare(current, upper) < 0;
        }
        case '~': return c >= 0 && compare(current, [target[0], target[1] + 1, 0]) < 0;
        case '>=': return c >= 0;
        case '<=': return c <= 0;
        case '>': return c > 0;
        case '<': return c < 0;
        default: return c === 0;
      }
    });
  });
}
function object(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function entryPoint(exports: unknown): string | undefined {
  if (typeof exports === 'string') return exports;
  if (!object(exports)) return undefined;
  if ('.' in exports) return entryPoint(exports['.']);
  return entryPoint(exports.import ?? exports.default);
}
async function locate(projectDir: string, name: string): Promise<{ entry: string; version: string }> {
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
    if (!object(pkg) || pkg.name !== name || typeof pkg.version !== 'string' || !version(pkg.version)) throw new Error(`Invalid package identity for plugin ${name}`);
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
    if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) throw new Error(`Invalid plugin package name: ${name}`);
    const located = await locate(options.projectDir, name);
    const loaded: unknown = (await import(pathToFileURL(located.entry).href)).default;
    if (!object(loaded) || !object(loaded.manifest) || !object(loaded.contributions)) throw new Error(`Invalid plugin ${name}: expected manifest and contributions`);
    const m = loaded.manifest;
    if (typeof m.id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(m.id) || typeof m.sdkVersion !== 'string' || typeof m.packageVersion !== 'string' || !object(m.configSchema) || !['hooks','sampleKinds','controls','capabilities'].every(key => Array.isArray(m[key]) && (m[key] as unknown[]).every(v => typeof v === 'string' && v.length > 0))) throw new Error(`Invalid manifest for plugin ${name}`);
    if (m.packageVersion !== located.version) throw new Error(`Plugin ${name} manifest version ${m.packageVersion} differs from installed version ${located.version}`);
    if (!accepts(m.sdkVersion)) throw new Error(`Plugin ${name} requires SDK ${m.sdkVersion}; host SDK is ${SDK_VERSION}`);
    if (ids.has(m.id)) throw new Error(`Duplicate plugin ID ${m.id} from ${name}`);
    const missing = (m.capabilities as string[]).filter(cap => !options.capabilities?.includes(cap));
    if (missing.length) throw new Error(`Plugin ${name} requires unavailable capabilities: ${missing.join(', ')}`);
    for (const [kind, entries] of Object.entries(loaded.contributions)) {
      if (!kinds.includes(kind as Kind) || !object(entries)) throw new Error(`Invalid contribution kind ${kind} in plugin ${name}`);
      for (const [id, contribution] of Object.entries(entries)) {
        if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || !object(contribution)) throw new Error(`Invalid ${kind} contribution ${id} in plugin ${name}`);
        if (['executors', 'readers', 'generators', 'converters', 'provisioners', 'services', 'aggregators', 'listeners', 'providers'].includes(kind) && typeof contribution.create !== 'function') throw new Error(`Plugin ${name} contribution ${id} requires create()`);
        const key = `${m.id}:${id}`;
        const map = registry[kind as Kind] as Map<string, unknown>;
        if (map.has(key)) throw new Error(`Duplicate contribution ${key} in ${kind}`);
        map.set(key, contribution);
      }
    }
    ids.add(m.id);
    resolved.push({package:name, id:m.id, version:located.version, sdkVersion:m.sdkVersion});
  }
  return {registry, resolved};
}
