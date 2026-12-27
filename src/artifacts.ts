import { appendFileSync, closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { stringify } from 'yaml';
import { defaults } from './defaults.js';
import { redact } from './result-profile.js';

export type LogLevel = 'debug' | 'info' | 'warning' | 'error';
export type DumpPhase = 'effective' | 'merged';
type ConsoleOptions = { cwd?: string; logPath?: string; consoleLevel?: LogLevel; verbose?: boolean; console?: (line: string) => void };
export interface ArtifactOptions extends ConsoleOptions { directory?: string; now?: Date; env?: NodeJS.ProcessEnv; effective: unknown; merged?: unknown; logger?: EarlyLogger }
export interface EarlyLogger { readonly logPath: string | null; write(level: LogLevel, message: string): void; attach(directory: string, configs: unknown[]): string | null; addSecrets(config: unknown): void; close(): void }
export interface RunArtifacts { directory: string; readonly logPath: string | null; capture(phase: DumpPhase, config: unknown): {dump_phase: DumpPhase; files: string[]}; write(level: LogLevel, message: string): void; close(): void }
const levels: Record<LogLevel, number> = {debug: 0, info: 1, warning: 2, error: 3};
const pad = (value: number, width = 2) => String(value).padStart(width, '0');
function formatDirectory(pattern: string, date: Date, env: NodeJS.ProcessEnv): string {
  const formats: Record<string, string> = {Y: String(date.getFullYear()), m: pad(date.getMonth() + 1), d: pad(date.getDate()), H: pad(date.getHours()), M: pad(date.getMinutes()), S: pad(date.getSeconds()), f: pad(date.getMilliseconds() * 1000, 6), '%': '%'};
  return pattern.replace(/%([YmdHMSf%])/g, (_, key: string) => formats[key]!).replace(/\$\{([^}]+)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (match, a: string | undefined, b: string | undefined) => env[a ?? b!] ?? match);
}
const sensitive = /(?:password|passwd|secret|token|authorization|cookie|api[-_]?key|credential)$|^signature$/i;
function scrubText(input: string): string {
  return redact(input).replace(/https?:\/\/[^\s"'<>]+/gi, match => {
    try {
      const url = new URL(match);
      if (!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) return match; // nothing to redact: keep the author's spelling and ${templates}
      if (url.username || url.password) { url.username = 'redacted'; url.password = ''; }
      if (url.pathname !== '/') url.pathname = '/********';
      for (const key of [...url.searchParams.keys()]) url.searchParams.set(key, '********');
      url.hash = '';
      return url.toString();
    } catch { return '[redacted URL]'; }
  }).replace(/\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key)\s*[:=]\s*[^\r\n]*/gi, '$1: ********')
    .replace(/\b([\w-]*(?:password|passwd|secret|token|api[-_]?key|credential|signature))\s*[:=]\s*([^\s,;]+)/gi, '$1: ********');
}
/** Apply the artifact redaction rules to one text field, including a named CSV column. */
export function shareableText(value:string, key=''):string {
  return value && sensitive.test(key) ? '********' : scrubText(value);
}
// Selenium typeSecret carries its literal in the action, under no sensitive key name.
// A ${name} reference is not a literal.
function typedLiteral(parent: object, key: string, value: unknown): value is string {
  if (typeof value !== 'string' || /^\$\{[^}]*\}$/.test(value)) return false;
  return /^typeSecret(?:By\w+)?\s*(?:\(|$)/i.test(key)
    || (key === 'param' && 'type' in parent && String(parent.type).toLowerCase() === 'typesecret');
}
function sanitize(value: unknown, key = '', seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return shareableText(value,key);
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) throw new TypeError('Configuration contains a circular reference');
  seen.add(value);
  const result = Array.isArray(value) ? value.map(item => sanitize(item, '', seen)) : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typedLiteral(value, k, v) ? '********' : sanitize(v, k, seen)]));
  seen.delete(value);
  return result;
}
function collectSecrets(value: unknown, key = '', out = new Set<string>(), seen = new WeakSet<object>()): Set<string> {
  if (typeof value === 'string' && value && sensitive.test(key)) out.add(value);
  if (value && typeof value === 'object' && !seen.has(value)) {
    seen.add(value);
    if (Array.isArray(value)) value.forEach(v => collectSecrets(v, '', out, seen));
    else Object.entries(value).forEach(([k, v]) => {
      if (v && typedLiteral(value, k, v)) out.add(v);
      collectSecrets(v, k, out, seen);
    });
  }
  return out;
}
function reserve(directory: string, prefix: string, suffix: string): string {
  for (let n = 0; ; n++) {
    const path = join(directory, `${prefix}${n ? `-${n}` : ''}${suffix}`);
    try { closeSync(openSync(path, 'wx', 0o600)); return path; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
}
export { reserve as reserveArtifact };
/** Keep the provider's final report shape and apply the same redaction used for configuration snapshots. */
export function saveProviderReports(directory: string, reports: {aggregate:unknown; errors:unknown}): string[] {
  const files: string[] = [];
  try {
    for (const [name, report] of Object.entries(reports)) {
      const file = reserve(directory, 'provider-' + name, '.json');
      files.push(file);
      writeFileSync(file, JSON.stringify(sanitize(report), null, 2) + '\n', {mode:0o600});
    }
    return files;
  } catch (error) {
    for (const file of files) rmSync(file,{force:true});
    throw error;
  }
}

/** Begin logging before configuration is read. Call attach after artifact creation. */
export function createEarlyLogger(options: ConsoleOptions = {}): EarlyLogger {
  const tempDir = options.logPath === undefined ? mkdtempSync(join(tmpdir(), 'miniperf-log-')) : null;
  let path: string | null = options.logPath === '' ? null : tempDir ? join(tempDir, 'early.log') : resolve(options.cwd ?? process.cwd(), options.logPath!);
  let earlyFd: number | undefined;
  let created = false;
  if (path) {
    try { earlyFd = openSync(path, 'ax+', 0o600); created = true; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      earlyFd = openSync(path,'a+');
    }
  }
  function closeEarlyFile() {
    if (earlyFd !== undefined) { closeSync(earlyFd); earlyFd = undefined; }
  }
  let closed = false;
  const secrets = new Set<string>();
  const scrub = (s: string) => [...secrets].sort ( (a, b) => b.length - a.length ).reduce((v, secret) => v.split(secret).join('********'), scrubText(s));
  return {
    get logPath() { return path; },
    write(level, message) {
      if (closed) throw new Error('Logger is closed');
      const date = new Date();
      const safe = scrub(message);
      if (path) appendFileSync(earlyFd ?? path, `[${date.toISOString()} ${level.toUpperCase()} miniperf] ${safe}\n`, {mode: 0o600});
      if (levels[level] >= levels[options.consoleLevel ?? (options.verbose ? 'debug' : 'info')]) {
        const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
        (options.console ?? (line => process.stdout.write(line)))(options.verbose ? `[${date.toISOString()} ${level.toUpperCase()} miniperf] ${safe}\n` : `${time} ${level.toUpperCase()}: ${safe}\n`);
      }
    },
    addSecrets(config) { collectSecrets(config, '', secrets); },
    attach(directory, configs) {
      if (closed) throw new Error('Logger is closed');
      configs.forEach(config => collectSecrets(config, '', secrets));
      if (!path || earlyFd === undefined) return path;
      const info = fstatSync(earlyFd);
      if (!info.isFile()) return path;
      // The named source can be moved by a concurrent invocation. Read our open file.
      const bytes = Buffer.alloc(info.size);
      let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(earlyFd,bytes,offset,bytes.length-offset,offset);
        if (!count) break;
        offset += count;
      }
      const original = bytes.toString('utf8',0,offset);
      const contents = scrub(original);
      const sourcePath = path;
      const isOriginalFile = () => {
        const source = lstatSync(sourcePath,{throwIfNoEntry:false});
        return source?.dev === info.dev && source.ino === info.ino;
      };
      if (path === join(directory,'miniperf.log') && isOriginalFile() && contents === original) return path;
      const target = reserve(directory, 'miniperf', '.log');
      try {
        writeFileSync(target,contents);
        closeEarlyFile();
        if (tempDir) rmSync(tempDir, {recursive:true,force:true});
        else if (created && isOriginalFile()) rmSync(sourcePath,{force:true});
      } catch (error) { unlinkSync(target); throw error; }
      path = target;
      return path;
    },
    close() { closeEarlyFile(); closed = true; },
  };
}
/** A shipped default class adds nothing to a snapshot, and releases that know other class spellings refuse it. */
function withoutDefaultClasses(config: unknown): unknown {
  const modules = (config as {modules?:unknown} | null)?.modules;
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return config;
  return {...config as object, modules: Object.fromEntries(Object.entries(modules as Record<string,unknown>).map(([id,entry]) => {
    const shipped = Object.hasOwn(defaults.modules,id) ? defaults.modules[id]!.class : undefined;
    if (shipped === undefined || (entry as {class?:unknown} | null)?.class !== shipped) return [id,entry];
    const {class:_, ...rest} = entry as Record<string,unknown>;
    return [id,rest];
  }))};
}
/** Writes shareable snapshots without copying original configuration files. */
export function createRunArtifacts(options: ArtifactOptions): RunArtifacts {
  const cwd = options.cwd ?? process.cwd();
  const directory = resolve(cwd, formatDirectory(options.directory ?? '%Y-%m-%d_%H-%M-%S.%f', options.now ?? new Date(), options.env ?? process.env));
  mkdirSync(directory, {recursive: true, mode: 0o700});
  const logger = options.logger ?? createEarlyLogger(options);
  let closed = false;
  const names = new Map<DumpPhase, string[]>();
  const capture = (phase: DumpPhase, config: unknown) => {
    if (closed) throw new Error('Artifact writer is closed');
    logger.addSecrets(config);
    const safe = sanitize(withoutDefaultClasses(config));
    let files = names.get(phase);
    if (!files) {
      // Reserve each file atomically; this protects pre-existing and concurrent runs.
      const yaml = reserve(directory, phase, '.yml');
      try { files = [yaml, reserve(directory, phase, '.json')]; }
      catch (error) { unlinkSync(yaml); throw error; }
      names.set(phase, files);
    }
    writeFileSync(files[0]!, stringify(safe), {mode: 0o600});
    writeFileSync(files[1]!, `${JSON.stringify(safe, null, 2)}\n`, {mode: 0o600});
    return {dump_phase: phase, files};
  };
  try {
    capture('effective', options.effective);
    if (options.merged !== undefined) capture('merged', options.merged);
    logger.attach(directory, [options.effective, options.merged]);
  } catch (error) { if (!options.logger) logger.close(); throw error; }
  return {directory, get logPath() { return logger.logPath; }, capture, write: logger.write, close() { closed = true; logger.close(); }};
}
