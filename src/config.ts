import {instantiateMonitor,monitorInclude} from './monitor-template.js';
import {fetch} from './fetch.js';
import {bareKey,builtinClass,canonicalNames} from './builtin-modules.js';
import {hasPortableSteps} from './portable-executors.js';
import {workloadKeys,workloadOverride} from './workload-keys.js';
import {CliArgumentError} from './arguments.js';
import { readFile, access, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, resolve } from 'node:path';
import { parse, parseAllDocuments, type SchemaOptions, type DocumentOptions } from 'yaml';

// Implicit CLI and document scalars follow the reference YAML 1.1 resolver.
export const yamlOptions: SchemaOptions & DocumentOptions = {
  version: '1.1',
  // The reference loader uses its scalar schema even under a document version directive.
  schema: 'yaml-1.1',
  customTags: tags => tags.map(tag => {
    if (typeof tag === 'string' || !('test' in tag) || !tag.test) return tag;
    if (tag.tag === 'tag:yaml.org,2002:bool') {
      const test = tag.test.test('yes')
        ? /^(?:yes|Yes|YES|true|True|TRUE|on|On|ON)$/
        : /^(?:no|No|NO|false|False|FALSE|off|Off|OFF)$/;
      return { ...tag, test };
    }
    if (tag.tag === 'tag:yaml.org,2002:int' && !tag.format) return { ...tag, test: /^[-+]?(?:0|[1-9][0-9_]*)$/ };
    if (tag.tag === 'tag:yaml.org,2002:float') {
      if (tag.format === 'EXP') return { ...tag, test: /^(?:[-+]?[0-9][0-9_]*\.[0-9_]*|\.[0-9][0-9_]*)[eE][-+][0-9]+$/ };
      if (tag.test.test('1.0')) return { ...tag, test: /^(?:[-+]?[0-9][0-9_]*\.[0-9_]*|\.[0-9][0-9_]*)$/ };
    }
    return tag;
  }),
};

type Mapping = Record<string, unknown>;
type Container = Mapping | unknown[];
type SourceKind = 'file' | 'base-file' | 'include';
export interface ConfigOptions {
  /** Supply all source bytes in inspection mode, including the proposed primary document. */
  readSource?: (input: string, searchDirs: readonly string[], kind: SourceKind) => Promise<{path: string; content: string}>;
  cwd?: string;
  overrides?: string[];
  aliases?: string[];
  defaults?: Mapping;
  baseFiles?: string[];
  baseFilesBeforeDefaults?: string[];
  generated?: Mapping[];
  env?: NodeJS.ProcessEnv;
}

const isMapping = (value: unknown): value is Mapping => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeKey = (key: string) => {
  if (!key || ['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error(`Invalid configuration key: ${key}`);
};

export function merge(target: Mapping, source: Mapping): void {
  for (const [raw, value] of Object.entries(source)) {
    const modifier = ['^', '~', '$'].includes(raw[0] ?? '') ? raw[0] : '';
    const key = modifier ? raw.slice(1) : raw;
    safeKey(key);
    if (modifier === '^') { delete target[key]; continue; }
    if (modifier === '~') delete target[key];
    if (isMapping(value)) {
      if (!Object.hasOwn(target, key)) target[key] = {};
      const previous = target[key];
      if (isMapping(previous)) merge(previous, value);
      else target[key] = structuredClone(value);
    } else if (Array.isArray(value)) {
      if (!Array.isArray(target[key])) target[key] = [];
      const list = target[key] as unknown[];
      for (let i = 0; i < value.length; i++) {
        const item = value[i];
        if (modifier === '$' && i < list.length) {
          if (isMapping(list[i]) && isMapping(item)) merge(list[i] as Mapping, item);
          else list[i] = structuredClone(item);
        } else list.push(structuredClone(item));
      }
    } else target[key] = value;
  }
}

function replaceRecursive(value: unknown, key: string, replacement: string): void {
  if (Array.isArray(value)) {
    for (const item of value) if (isMapping(item)) replaceRecursive(item, key, replacement);
    const index = value.indexOf(key);
    if (index >= 0) value[index] = replacement;
  } else if (isMapping(value)) {
    for (const child of Object.values(value)) replaceRecursive(child, key, replacement);
    if (Object.hasOwn(value, key)) value[key] = replacement;
  }
}

function applyOverride(config: Mapping, expression: string, literalMappings: WeakSet<Mapping>): void {
  const equals = expression.indexOf('=');
  if (equals < 1) throw new Error('Invalid override');
  const path = expression.slice(0, equals).split('.');
  // An override replaces the option of a module under either of its names.
  if (path[0] === 'modules' && path[1]) path[1] = bareKey(path[1]);
  if (path.some(part => !part)) throw new Error('Invalid override path');
  const rhs = expression.slice(equals + 1);
  const normalizeValue = workloadOverride(path,config);
  const parts = path.map(part => /^-?\d+$/.test(part) ? Number(part) : part);
  if (parts.some(part => typeof part === 'number' && (!Number.isSafeInteger(part) || part > 100_000))) throw new Error('Invalid override index');
  let current: Container = config;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    const next = parts[i + 1];
    const fresh = () => typeof next === 'number' ? [] : {};
    let child: unknown;
    if (Array.isArray(current)) {
      if (typeof part !== 'number' || !Number.isSafeInteger(part)) throw new Error('Invalid override path');
      if (part < 0) { child = fresh(); current.push(child); }
      else {
        while (current.length <= part) current.push(fresh());
        child = current[part];
      }
    } else {
      const key = String(part); safeKey(key);
      if (literalMappings.has(current)) throw new Error('Invalid override path');
      if (typeof part === 'number' && (part < 0 || !Object.hasOwn(current, key))) throw new Error('Invalid override index');
      if (!Object.hasOwn(current, key)) current[key] = fresh();
      child = current[key];
    }
    if (!isMapping(child) && !Array.isArray(child)) {
      if (i === parts.length - 2 && typeof next === 'string' && next.startsWith('*')) {
        safeKey(next.slice(1));
        return;
      }
      throw new Error('Invalid override path');
    }
    current = child;
  }
  const last = parts[parts.length - 1];
  if (typeof last === 'string' && last.startsWith('*')) {
    safeKey(last.slice(1)); replaceRecursive(current, last.slice(1), rhs); return;
  }
  if (typeof last === 'string' && last.startsWith('^')) {
    const key = last.slice(1); safeKey(key);
    if (Array.isArray(current)) {
      if (!/^[+-]?\d+$/.test(key.trim())) throw new Error('Invalid override path');
      let index = Number(key); if (index < 0) index += current.length;
      if (index >= 0 && index < current.length) current.splice(index, 1);
    } else delete current[key];
    return;
  }
  let value: unknown;
  try { value = parse(rhs, yamlOptions); } catch { value = rhs; }
  value = normalizeValue(value);
  // In a list-valued override, nested maps accept leaf assignments but do not
  // support the mapping traversal operation used by subsequent dotted overrides.
  validateValue(value, Array.isArray(value) ? literalMappings : undefined);
  if (Array.isArray(current)) {
    if (typeof last !== 'number' || !Number.isSafeInteger(last)) throw new Error('Invalid override path');
    if (last < 0) current.push(value);
    else { while (current.length <= last) current.push({}); current[last] = value; }
  } else { safeKey(String(last)); current[String(last)] = value; }
}

function expandEnvironment(config: Mapping, processEnv: NodeJS.ProcessEnv, artifactsDir?: string): void {
  if (artifactsDir !== undefined) {
    if (!isMapping(config.settings)) config.settings = {};
    if (!isMapping((config.settings as Mapping).env)) (config.settings as Mapping).env = {};
    ((config.settings as Mapping).env as Mapping).MINIPERF_ARTIFACTS_DIR = artifactsDir;
  }
  if (!isMapping(config.settings) || !isMapping(config.settings.env)) return;
  const env = config.settings.env;
  for (const [key, value] of Object.entries(env)) {
    if (value === null) continue;
    let expanded = String(value);
    if (typeof value === 'boolean') expanded = value ? 'True' : 'False';
    for (let i = 0; i < 2; i++) expanded = expanded.replace(/\$(?:\{([^}]+)\}|([A-Za-z_][A-Za-z0-9_]*))/g, (match, a: string, b: string) => processEnv[a ?? b] ?? match);
    env[key] = expanded;
  }
  const expand = (value: string, csv = false) => {
    for (let i = 0; i < 2; i++) value = value.replace(/\$\{(.*?)\}/g, (match, key: string) =>
      (!csv || !key.startsWith('csv.')) && Object.hasOwn(env, key) ? String(env[key] ?? '') : match);
    return value;
  };
  // A portable API scenario carries reviewed literals. Its query
  // references belong to the previous response, even if an env key matches.
  const literals = new WeakSet<object>();
  if (Array.isArray(config.execution) && isMapping(config.scenarios)) {
    for (const row of config.execution) {
      if (!isMapping(row) || !hasPortableSteps(row.executor) || typeof row.scenario !== 'string') continue;
      const scenario = config.scenarios[row.scenario];
      if (isMapping(scenario) && Array.isArray(scenario.steps)) literals.add(scenario.steps);
    }
  }
  // Generated request URLs reserve CSV row references. Resolve the
  // execution after aliases and overrides, including inline scenarios.
  const csvRequests = new WeakSet<object>();
  const ordinaryRequests = new WeakSet<object>();
  const execution = Array.isArray(config.execution) ? config.execution : [config.execution];
  for (const row of execution) {
    if (!isMapping(row)) continue;
    const scenario = typeof row.scenario === 'string' && isMapping(config.scenarios)
      ? config.scenarios[expand(row.scenario)] : row.scenario;
    if (!isMapping(scenario)) continue;
    const sources = scenario['data-sources'];
    if (scenario.script !== undefined || !Array.isArray(sources) || !sources.length || !Array.isArray(scenario.requests)) continue;
    const selected = row.executor ?? config.settings['default-executor'];
    if (typeof selected !== 'string') continue;
    const id = expand(selected);
    const module = isMapping(config.modules) ? config.modules[id] : undefined;
    const cls = isMapping(module) && typeof module.class === 'string' ? expand(module.class) : id;
    const executor = builtinClass(cls) ?? cls;
    // Classic Gatling feeders keep their existing expansion rules.
    const source = row['load-source'];
    const usesCsv = executor === 'locust' || executor === 'k6' ||
      (executor === 'gatling' && typeof source === 'string' && expand(source) === 'yaml');
    (usesCsv ? csvRequests : ordinaryRequests).add(scenario.requests);
  }
  const walk = (value: unknown, csv?: 'generated' | 'shared'): unknown => {
    if (typeof value === 'string') {
      const result = expand(value, !!csv);
      if (csv === 'shared' && result !== expand(value)) throw Error('Conflicting CSV URL expansion in a shared scenario');
      return result;
    }
    if (Array.isArray(value)) {
      if (literals.has(value)) return value;
      if (csvRequests.has(value)) csv = ordinaryRequests.has(value) ? 'shared' : 'generated';
      return value.map(item => walk(item, csv));
    }
    if (isMapping(value)) for (const key of Object.keys(value)) {
      const requestField = key === 'url' || (key === 'do' && Object.hasOwn(value, 'transaction'));
      value[key] = walk(value[key], requestField ? csv : undefined);
    }
    return value;
  };
  walk(config);
  for (const [key, value] of Object.entries(env)) {
    if (value === null) delete processEnv[key];
    else processEnv[key] = String(value);
  }
}

export interface ConfigSource {
  kind: 'defaults' | 'base-file' | 'file' | 'generated' | 'include' | 'alias' | 'override';
  id: string;
}
export interface CompiledConfig {
  config: Mapping;
  merged: Mapping;
  sources: ConfigSource[];
  applyEnvironment(env: NodeJS.ProcessEnv, artifactsDir?: string): Mapping;
}

// YAML aliases may create graphs. Reject cycles and unsafe property names before
// merging, including inside arrays and override values.
function validateValue(value: unknown, literalMappings?: WeakSet<Mapping>, ancestors = new Set<object>()): void {
  if (value === null || typeof value !== 'object') return;
  if (ancestors.has(value)) throw new Error('Cyclic configuration value');
  ancestors.add(value);
  if (Array.isArray(value)) for (const child of value) validateValue(child, literalMappings, ancestors);
  else {
    literalMappings?.add(value as Mapping);
    for (const [key, child] of Object.entries(value)) {
      safeKey(['^', '~', '$'].includes(key[0] ?? '') ? key.slice(1) : key);
      validateValue(child, literalMappings, ancestors);
    }
  }
  ancestors.delete(value);
}

/** Names can select option spellings, so a renamed one gets its spellings read again. */
function canonicalWorkload(config: Mapping): void {
  if (canonicalNames(config)) Object.assign(config, workloadKeys(config));
}

export async function compileConfig(files: string[], options: ConfigOptions = {}): Promise<CompiledConfig> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const config: Mapping = {};
  const merged: Mapping = {};
  const sources: ConfigSource[] = [];
  const visited = new Set<string>();
  // Module names as the user wrote them, to refuse one module under both names across documents.
  const authored = new Set<string>();
  // Each document uses bare built-in names before merging, so a full name meets its defaults.
  const spelled = (value: Mapping, previous: Mapping) => {
    canonicalNames(value);
    return workloadKeys(value, previous);
  };
  const declare = (value: Mapping) => {
    if (isMapping(value.modules)) for (const name of Object.keys(value.modules)) authored.add(name);
  };
  const origins = new Map<string, string>();
  const searchPaths: string[] = [];
  const home = options.env?.HOME ?? process.env.HOME ?? homedir();
  const isHttp = (value: string) => /^https?:\/\//i.test(value);
  const sourceId = (value: string) => isHttp(value) ? `remote:sha256:${createHash('sha256').update(value).digest('hex')}` : value;
  const safeLabel = (value: string) => value.replace(/https?:\/\/[^\s]+/gi, url => sourceId(url));
  const expandHome = (value: string) => value === '~' ? home : value.startsWith('~/') ? resolve(home, value.slice(2)) : value;
  const discover = async (input: string, origin?: string): Promise<string> => {
    const file = expandHome(input);
    if (isHttp(file)) return new URL(file).href;
    if (origin && isHttp(origin)) return new URL(file, origin).href;
    const candidates = isAbsolute(file) ? [file] : [resolve(cwd, file), ...searchPaths.map(dir => resolve(dir, file))];
    for (const candidate of candidates) {
      try { await access(candidate); return await realpath(candidate); } catch { /* try next candidate */ }
    }
    return candidates[0];
  };
  const instances = new Set<string>();
  const templates = new Map<string,string>();
  const instancePaths = new Set<string>();
  const load = async (input: string, kind: SourceKind, origin?: string, instance?:ReturnType<typeof monitorInclude>): Promise<void> => {
    let supplied: {path: string; content: string} | undefined;
    let path: string;
    if (options.readSource) {
      supplied = await options.readSource(input, [cwd, ...searchPaths], kind);
      path = supplied.path;
    } else {
      try { path = await discover(input, origin); }
      catch { throw new Error('Invalid configuration location'); }
    }
    if (instance) {
      if (isHttp(path) || isHttp(origin ?? '') || instances.has(instance.as) || instances.size>=128)
        throw Error('Expected unique local monitor namespaces (up to 128)');
      instances.add(instance.as);
      instancePaths.add(input);
      if (visited.has(path) && !templates.has(path)) throw Error('Cyclic or ambiguous monitor include');
    } else if (templates.has(path)) throw Error('Ambiguous monitor include');
    else if (kind === 'include' && visited.has(path)) return;
    visited.add(path);
    try {
      let content: string;
      let actualPath = path;
      if (supplied) content = supplied.content;
      else if (isHttp(path)) {
        let response: Response;
        try { response = await fetch(path, { signal: AbortSignal.timeout(30_000) }); }
        catch { throw new Error('Remote request failed'); }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        actualPath = response.url;
        if (kind === 'include' && actualPath !== path && visited.has(actualPath)) {
          await response.body?.cancel(); return;
        }
        visited.add(actualPath);
        content = await response.text();
      } else if (instance) {
        const bytes = await readFile(path);
        content = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
      } else content = await readFile(path, 'utf8');
      let documents: ReturnType<typeof parseAllDocuments>;
      try { documents = parseAllDocuments(content, yamlOptions); }
      catch { throw new Error('Invalid YAML configuration'); }
      if (instance) {
        const hash = createHash('sha256').update(content).digest('hex');
        if (documents.length !== 1 || (instance.sha256 && hash !== instance.sha256) ||
            (templates.has(path) && templates.get(path) !== hash)) throw Error('Invalid or changed monitor file');
        templates.set(path,hash);
      }
      for (const document of documents) {
        if (document.errors.length) throw new Error('Invalid YAML configuration');
        const value: unknown = document.toJS();
        if (value === null && !instance) continue;
        if (!isMapping(value)) throw new Error('Configuration document must be a mapping');
        validateValue(value);
        if (instance) {
          const service: Mapping = instantiateMonitor(value,instance,options.env ?? (options.readSource ? {} : process.env));
          if (!Array.isArray(config.services ?? [])) throw Error('Invalid services');
          const services = (config.services ??= []) as unknown[];
          const existing = services.find(item => isMapping(item) && item.module === 'monitoring');
          if (isMapping(existing)) {
            if ((existing.replay === true) !== (service.replay === true))
              throw Error('All monitor instances in a service must agree on replay');
            merge(existing,service);
          }
          else services.push(service);
          continue;
        }
        declare(value);
        const normalized = spelled(value,config);
        const includes = normalized['included-configs'];
        if (Array.isArray(includes)) for (const entry of includes) {
          if (typeof entry === 'string') origins.set(entry, actualPath);
          else if (isHttp(actualPath)) throw Error('Remote configurations cannot import local monitor templates');
        }
        merge(config, normalized);
        if (kind === 'file') merge(merged, normalized);
      }
      if (kind === 'file' && !isHttp(path)) searchPaths.push(dirname(path));
      sources.push({ kind, id: sourceId(actualPath) });
    } catch (error) {
      const description = isHttp(path) ? sourceId(path) : input;
      throw new Error(`Error reading configuration ${description}: ${error instanceof Error ? error.message : 'unknown error'}`, {cause:error});
    }
  };
  for (const file of options.baseFilesBeforeDefaults ?? []) await load(file, 'base-file');
  if (options.defaults) {
    validateValue(options.defaults); merge(config, spelled(structuredClone(options.defaults),config));
    sources.push({kind: 'defaults', id: 'defaults'});
  }
  for (const file of options.baseFiles ?? []) await load(file, 'base-file');
  for (const file of files) await load(file, 'file');
  for (const [index, document] of (options.generated ?? []).entries()) {
    validateValue(document);
    declare(document);
    const normalized = spelled(structuredClone(document),config);
    merge(config, normalized); merge(merged, normalized);
    sources.push({kind: 'generated', id: String(index)});
  }
  const includes: string[] = [];
  while (Object.hasOwn(config, 'included-configs')) {
    const pending = config['included-configs']; delete config['included-configs'];
    if (!Array.isArray(pending)) throw new Error('included-configs must be a list of paths');
    for (const entry of pending) {
      if (typeof entry === 'string') {
        if (instancePaths.has(entry)) throw Error('Ambiguous monitor include');
        if (!includes.includes(entry) && !files.includes(entry)) await load(entry, 'include', origins.get(entry));
        includes.push(entry);
      } else {
        const spec = monitorInclude(entry);
        await load(spec.path, 'include', undefined, spec);
        if (!includes.includes(spec.path)) includes.push(spec.path);
      }
    }
  }
  config['included-configs'] = includes;
  for (const alias of options.aliases ?? []) {
    const aliases = config['cli-aliases'];
    if (!isMapping(aliases) || !Object.hasOwn(aliases, alias)) throw new CliArgumentError(`Unknown alias ${safeLabel(alias)}. Available aliases: ${isMapping(aliases) ? Object.keys(aliases).sort().map(safeLabel).join(', ') : ''}`);
    const value = aliases[alias];
    if (!isMapping(value)) throw new Error(`Alias ${safeLabel(alias)} must be a mapping`);
    declare(value);
    merge(config, spelled(structuredClone(value),config)); sources.push({kind: 'alias', id: safeLabel(alias)});
  }
  for (const name of authored) {
    const bare = bareKey(name);
    if (bare !== name && authored.has(bare)) throw new Error(`modules.${bare} and modules.${name} name the same module. Keep one.`);
  }
  // An include may declare the class after the service that uses it.
  Object.assign(config,workloadKeys(config));
  const literalMappings = new WeakSet<Mapping>();
  for (const [index, override] of (options.overrides ?? []).entries()) {
    applyOverride(config, override, literalMappings); sources.push({kind: 'override', id: String(index)});
  }
  let environmentApplied = false;
  return { config, merged, sources, applyEnvironment(env, artifactsDir) {
    if (environmentApplied) throw new Error('Configuration environment has already been applied');
    environmentApplied = true;
    // Names decide which `${...}` texts stay literal, and a name can itself come from the environment.
    canonicalWorkload(config);
    expandEnvironment(config, env, artifactsDir);
    canonicalWorkload(config);
    return config;
  } };
}

export async function loadConfig(files: string[], options: ConfigOptions = {}): Promise<Mapping> {
  const compiled = await compileConfig(files, options);
  return compiled.applyEnvironment({ ...(options.env ?? process.env) });
}
