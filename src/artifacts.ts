import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stringify } from 'yaml';

export type LogLevel = 'debug' | 'info' | 'warning' | 'error';
export type DumpPhase = 'effective' | 'merged';
export interface ArtifactOptions {
  directory?: string;
  cwd?: string;
  now?: Date;
  env?: NodeJS.ProcessEnv;
  /** Undefined creates a run log, empty disables it; a path transfers an existing log. */
  logPath?: string;
  effective: unknown;
  merged?: unknown;
  consoleLevel?: LogLevel;
  verbose?: boolean;
  console?: (line: string) => void;
}
export interface RunArtifacts {
  directory: string;
  logPath: string | null;
  capture(phase: DumpPhase, config: unknown): {dump_phase: DumpPhase; files: string[]};
  write(level: LogLevel, message: string): void;
  close(): void;
}
const levels: Record<LogLevel, number> = {debug: 0, info: 1, warning: 2, error: 3};
const pad = (value: number, width = 2) => String(value).padStart(width, '0');
function formatDirectory(pattern: string, date: Date, env: NodeJS.ProcessEnv): string {
  const formats: Record<string, string> = {Y: String(date.getFullYear()), m: pad(date.getMonth() + 1), d: pad(date.getDate()), H: pad(date.getHours()), M: pad(date.getMinutes()), S: pad(date.getSeconds()), f: pad(date.getMilliseconds() * 1000, 6), '%': '%'};
  return pattern.replace(/%([YmdHMSf%])/g, (_, key: string) => formats[key]!).replace(/\$\{([^}]+)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (match, a: string | undefined, b: string | undefined) => env[a ?? b!] ?? match);
}

/** Writes shareable snapshots without copying original configuration files. */
export function createRunArtifacts(options: ArtifactOptions): RunArtifacts {
  const cwd = options.cwd ?? process.cwd();
  const now = options.now ?? new Date();
  const directory = resolve(cwd, formatDirectory(options.directory ?? '%Y-%m-%d_%H-%M-%S.%f', now, options.env ?? process.env));
  mkdirSync(directory, {recursive: true, mode: 0o700});
  const secrets = new Set<string>();
  function sanitize(value: unknown, key = '', seen = new WeakSet<object>()): unknown {
    if (typeof value === 'string' && value && /(password|secret|token)$/i.test(key)) { secrets.add(value); return '********'; }
    if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
    if (value === null || typeof value !== 'object') return value;
    if (seen.has(value)) throw new TypeError('Configuration contains a circular reference');
    seen.add(value);
    const result = Array.isArray(value) ? value.map(item => sanitize(item, '', seen)) : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitize(v, k, seen)]));
    seen.delete(value);
    return result;
  }
  // Gather secrets from both snapshots before transferring logs.
  sanitize(options.effective);
  if (options.merged !== undefined) sanitize(options.merged);
  const scrub = (text: string) => [...secrets].sort((a, b) => b.length - a.length).reduce((s, secret) => s.split(secret).join('********'), text);
  const logPath = options.logPath === '' ? null : resolve(directory, 'miniperf.log');
  if (logPath) {
    const source = options.logPath === undefined ? null : resolve(cwd, options.logPath);
    if (source && !existsSync(source)) appendFileSync(source, '', {mode: 0o600});
    const contents = source ? scrub(readFileSync(source, 'utf8')) : '';
    if (source && existsSync(source) && existsSync(logPath) && realpathSync(source) === realpathSync(logPath)) {
      writeFileSync(logPath, contents, {mode: 0o600});
    } else {
      writeFileSync(logPath, contents, {mode: 0o600});
      if (source && existsSync(source)) unlinkSync(source);
    }
  }
  let closed = false;
  const capture = (phase: DumpPhase, config: unknown) => {
    if (closed) throw new Error('Artifact writer is closed');
    const safe = sanitize(config);
    const files = [resolve(directory, `${phase}.yml`), resolve(directory, `${phase}.json`)];
    writeFileSync(files[0]!, stringify(safe), {mode: 0o600});
    writeFileSync(files[1]!, `${JSON.stringify(safe, null, 2)}\n`, {mode: 0o600});
    return {dump_phase: phase, files};
  };
  capture('effective', options.effective);
  if (options.merged !== undefined) capture('merged', options.merged);
  return {
    directory, logPath, capture,
    write(level, message) {
      if (closed) throw new Error('Artifact writer is closed');
      const date = new Date();
      const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
      const safe = scrub(message);
      if (logPath) appendFileSync(logPath, `[${date.toISOString()} ${level.toUpperCase()} miniperf] ${safe}\n`, {mode: 0o600});
      if (levels[level] >= levels[options.consoleLevel ?? (options.verbose ? 'debug' : 'info')]) {
        (options.console ?? (line => process.stdout.write(line)))(options.verbose ? `[${date.toISOString()} ${level.toUpperCase()} miniperf] ${safe}\n` : `${time} ${level.toUpperCase()}: ${safe}\n`);
      }
    },
    close() { closed = true; },
  };
}
