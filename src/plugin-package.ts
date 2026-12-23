import { readFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { valid } from 'semver';

// Finding a plugin package on disk and reading its own options. Kept apart from the loader, so the journey engine can use both without reaching the built-in executors.
export function object(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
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
function entryPoint(exports: unknown): string | undefined {
  if (typeof exports === 'string') return exports;
  if (!object(exports)) return undefined;
  if ('.' in exports) return entryPoint(exports['.']);
  return entryPoint(exports.import ?? exports.default);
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
