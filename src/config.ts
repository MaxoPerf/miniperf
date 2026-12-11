import { readFile, access } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { parse, parseAllDocuments, type SchemaOptions, type DocumentOptions } from 'yaml';

// The reference YAML resolver accepts yes/no and on/off, but not single-letter y/n.
const yamlOptions: SchemaOptions & DocumentOptions = {
  version: '1.1',
  customTags: tags => tags.map(tag => {
    if (typeof tag === 'string' || tag.tag !== 'tag:yaml.org,2002:bool' || !('test' in tag) || !tag.test) return tag;
    return { ...tag, test: tag.test.test('yes') ? /^(?:yes|true|on)$/i : /^(?:no|false|off)$/i };
  }),
};

type Mapping = Record<string, unknown>;
type Container = Mapping | unknown[];
export interface ConfigOptions {
  cwd?: string;
  overrides?: string[];
  aliases?: string[];
  defaults?: Mapping;
  generated?: Mapping[];
  env?: NodeJS.ProcessEnv;
}

const isMapping = (value: unknown): value is Mapping => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeKey = (key: string) => {
  if (!key || ['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error(`Invalid configuration key: ${key}`);
};

function merge(target: Mapping, source: Mapping): void {
  for (const [raw, value] of Object.entries(source)) {
    const modifier = ['^', '~', '$'].includes(raw[0] ?? '') ? raw[0] : '';
    const key = modifier ? raw.slice(1) : raw;
    safeKey(key);
    if (modifier === '^') { delete target[key]; continue; }
    if (modifier === '~') delete target[key];
    if (isMapping(value)) {
      if (!isMapping(target[key])) target[key] = {};
      merge(target[key] as Mapping, value);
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

function applyOverride(config: Mapping, expression: string): void {
  const equals = expression.indexOf('=');
  if (equals < 1) throw new Error(`Invalid override: ${expression}`);
  const path = expression.slice(0, equals).split('.');
  if (path.some(part => !part)) throw new Error(`Invalid override path: ${expression}`);
  const rhs = expression.slice(equals + 1);
  const parts = path.map(part => /^-?\d+$/.test(part) ? Number(part) : part);
  let current: Container = config;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    const next = parts[i + 1];
    const fresh = () => typeof next === 'number' ? [] : {};
    let child: unknown;
    if (Array.isArray(current)) {
      if (typeof part !== 'number' || !Number.isSafeInteger(part)) throw new Error(`Invalid override path: ${expression}`);
      if (part < 0) { child = fresh(); current.push(child); }
      else {
        while (current.length <= part) current.push(fresh());
        child = current[part];
      }
    } else {
      const key = String(part); safeKey(key);
      if (!Object.hasOwn(current, key)) current[key] = fresh();
      child = current[key];
    }
    if (!isMapping(child) && !Array.isArray(child)) throw new Error(`Invalid override path: ${expression}`);
    current = child;
  }
  const last = parts[parts.length - 1];
  if (typeof last === 'string' && last.startsWith('*')) {
    safeKey(last.slice(1)); replaceRecursive(current, last.slice(1), rhs); return;
  }
  if (typeof last === 'string' && last.startsWith('^')) {
    const key = last.slice(1); safeKey(key);
    if (Array.isArray(current)) {
      if (!/^-?\d+$/.test(key)) throw new Error(`Invalid override path: ${expression}`);
      let index = Number(key); if (index < 0) index += current.length;
      if (index >= 0 && index < current.length) current.splice(index, 1);
    } else delete current[key];
    return;
  }
  let value: unknown;
  try { value = parse(rhs, yamlOptions); } catch { value = rhs; }
  if (Array.isArray(current)) {
    if (typeof last !== 'number' || !Number.isSafeInteger(last)) throw new Error(`Invalid override path: ${expression}`);
    if (last < 0) current.push(value);
    else { while (current.length <= last) current.push({}); current[last] = value; }
  } else { safeKey(String(last)); current[String(last)] = value; }
}

function expandEnvironment(config: Mapping, processEnv: NodeJS.ProcessEnv): void {
  if (!isMapping(config.settings) || !isMapping(config.settings.env)) return;
  const env = config.settings.env;
  for (const [key, value] of Object.entries(env)) {
    if (value === null) continue;
    let expanded = String(value);
    for (let i = 0; i < 2; i++) expanded = expanded.replace(/\$(?:\{([^}]+)\}|([A-Za-z_][A-Za-z0-9_]*))/g, (match, a: string, b: string) => processEnv[a ?? b] ?? match);
    env[key] = expanded;
  }
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      for (let i = 0; i < 2; i++) value = (value as string).replace(/\$\{(.*?)\}/g, (match, key: string) => Object.hasOwn(env, key) ? String(env[key] ?? '') : match);
      return value;
    }
    if (Array.isArray(value)) return value.map(walk);
    if (isMapping(value)) for (const key of Object.keys(value)) value[key] = walk(value[key]);
    return value;
  };
  walk(config);
}

export async function loadConfig(files: string[], options: ConfigOptions = {}): Promise<Mapping> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const config: Mapping = {};
  merge(config, options.defaults ?? {});
  const searchPaths = files.map(file => dirname(resolve(cwd, file)));
  const load = async (file: string): Promise<void> => {
    const candidates = isAbsolute(file) ? [file] : [resolve(cwd, file), ...searchPaths.map(dir => resolve(dir, file))];
    let path = candidates[0];
    for (const candidate of candidates) { try { await access(candidate); path = candidate; break; } catch { /* try next path */ } }
    try {
      const content = await readFile(path, 'utf8');
      for (const document of parseAllDocuments(content, yamlOptions)) {
        if (document.errors.length) throw document.errors[0];
        const value: unknown = document.toJS();
        if (value === null) continue;
        if (!isMapping(value)) throw new Error('Configuration document must be a mapping');
        merge(config, value);
      }
    } catch (error) { throw new Error(`Error reading configuration ${file}: ${error instanceof Error ? error.message : String(error)}`); }
  };
  for (const file of files) await load(file);
  for (const document of options.generated ?? []) merge(config, document);
  const includes: string[] = [];
  while (Object.hasOwn(config, 'included-configs')) {
    const pending = config['included-configs']; delete config['included-configs'];
    if (!Array.isArray(pending) || pending.some(item => typeof item !== 'string')) throw new Error('included-configs must be a list of paths');
    const selected = pending.filter(item => !includes.includes(item) && !files.includes(item));
    includes.push(...pending);
    for (const file of selected) await load(file);
  }
  config['included-configs'] = includes;
  for (const alias of options.aliases ?? []) {
    const aliases = config['cli-aliases'];
    if (!isMapping(aliases) || !Object.hasOwn(aliases, alias)) throw new Error(`Unknown alias ${alias}. Available aliases: ${isMapping(aliases) ? Object.keys(aliases).sort().join(', ') : ''}`);
    const value = aliases[alias];
    if (!isMapping(value)) throw new Error(`Alias ${alias} must be a mapping`);
    merge(config, value);
  }
  for (const override of options.overrides ?? []) applyOverride(config, override);
  expandEnvironment(config, options.env ?? process.env);
  return config;
}
