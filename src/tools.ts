import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { chmod, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fetch as undiciFetch, ProxyAgent } from 'undici';

const exec = promisify(execFile);

/** A tool acquisition or verification failure, distinct from a workload failure. */
export class PrerequisiteError extends Error {
  readonly code = 'TOOL_PREREQUISITE';
  constructor(message: string, options?: ErrorOptions) { super(message, options); this.name = 'PrerequisiteError'; }
}

export interface ToolInstallOptions {
  name: string;
  version: string;
  sha256: string;
  urls: readonly string[];
  cacheDir: string;
  versionArgs: readonly string[];
  expectedVersion: string;
  offline?: boolean;
  /** Explicit HTTP(S) proxy URL, including credentials if needed. */
  proxy?: string;
  retries?: number;
  signal?: AbortSignal;
}
export interface InstalledTool { path: string; version: string }

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PrerequisiteError('Tool installation aborted');
}
function validSegment(value: string): boolean { return /^[a-zA-Z0-9][a-zA-Z0-9._+-]*$/.test(value) && value !== '.' && value !== '..'; }
async function digest(path: string): Promise<string> {
  const file = await open(path, 'r');
  try {
    const hash = createHash('sha256');
    for await (const chunk of file.createReadStream()) hash.update(chunk);
    return hash.digest('hex');
  } finally { await file.close(); }
}
async function verify(path: string, opts: ToolInstallOptions): Promise<InstalledTool | undefined> {
  try { if (await digest(path) !== opts.sha256.toLowerCase()) return undefined; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  checkAbort(opts.signal);
  try {
    const { stdout, stderr } = await exec(path, [...opts.versionArgs], { timeout: 10_000, maxBuffer: 64 * 1024, signal: opts.signal });
    const actual = (stdout || stderr).trim();
    if (actual !== opts.expectedVersion) throw new PrerequisiteError(`Tool ${opts.name} version probe returned ${JSON.stringify(actual)}; expected ${JSON.stringify(opts.expectedVersion)}`);
    return { path, version: actual };
  } catch (error) {
    if (error instanceof PrerequisiteError) throw error;
    checkAbort(opts.signal);
    throw new PrerequisiteError(`Tool ${opts.name} version probe failed`, { cause: error });
  }
}
async function lock(path: string, signal?: AbortSignal): Promise<void> {
  const started = Date.now();
  for (;;) {
    checkAbort(signal);
    try {
      await mkdir(path);
      try { await writeFile(join(path, 'owner'), String(process.pid)); }
      catch (error) { await rm(path, { recursive: true, force: true }); throw error; }
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const info = await stat(path);
        if (Date.now() - info.mtimeMs > 30_000) {
          const owner = Number(await readFile(join(path, 'owner'), 'utf8').catch(() => ''));
          let alive = Number.isSafeInteger(owner) && owner > 0;
          if (alive) { try { process.kill(owner, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') alive = false; } }
          if (!alive) { await rm(path, { recursive: true, force: true }); continue; }
        }
      } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
      if (Date.now() - started > 120_000) throw new PrerequisiteError('Timed out waiting for another tool installation');
      try { await delay(50, undefined, { signal }); } catch { checkAbort(signal); throw new PrerequisiteError('Tool installation wait failed'); }
    }
  }
}
async function download(url: string, target: string, opts: ToolInstallOptions): Promise<void> {
  const proxy = opts.proxy ? new ProxyAgent(opts.proxy) : undefined;
  try {
    const response = await undiciFetch(url, { signal: opts.signal, dispatcher: proxy });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    const file = await open(target, 'wx', 0o700);
    try {
      const hash = createHash('sha256');
      for await (const chunk of response.body) { checkAbort(opts.signal); hash.update(chunk); await file.writeFile(chunk); }
      if (hash.digest('hex') !== opts.sha256.toLowerCase()) throw new Error('SHA-256 mismatch');
    } finally { await file.close(); }
  } finally { if (proxy) await proxy.close(); }
}

/** Install one digest-pinned native executable and verify it by executing its version command. */
export async function installTool(opts: ToolInstallOptions): Promise<InstalledTool> {
  if (!validSegment(opts.name) || !validSegment(opts.version) || !/^[a-fA-F0-9]{64}$/.test(opts.sha256) || !opts.expectedVersion || !Number.isInteger(opts.retries ?? 0) || (opts.retries ?? 0) < 0 || (opts.retries ?? 0) > 10)
    throw new PrerequisiteError('Invalid tool name, version, SHA-256, expected version or retry count');
  const parent = join(opts.cacheDir, opts.name, `${process.platform}-${process.arch}`, opts.version);
  const destination = join(parent, opts.sha256.toLowerCase());
  const binary = join(destination, 'binary');
  const lockPath = `${destination}.lock`;
  let held = false;
  let staging: string | undefined;
  try {
    checkAbort(opts.signal);
    await mkdir(parent, { recursive: true });
    await lock(lockPath, opts.signal);
    held = true;
    // A previous process may have died after creating staging data. Only remove
    // staging for this digest while holding its lock.
    const stagingPrefix = `.install-${opts.sha256.toLowerCase()}-`;
    for (const entry of await readdir(parent)) {
      if (entry.startsWith(stagingPrefix)) await rm(join(parent, entry), { recursive: true, force: true });
    }
    const cached = await verify(binary, opts);
    if (cached) return cached;
    if (opts.offline || Boolean(process.env.TAURUS_DISABLE_DOWNLOADS)) throw new PrerequisiteError(`Tool ${opts.name} is missing or corrupt in offline cache`);
    if (!opts.urls.length) throw new PrerequisiteError(`No download URLs configured for tool ${opts.name}`);
    await rm(destination, { recursive: true, force: true });
    const failures: string[] = [];
    for (const url of opts.urls) {
      for (let attempt = 0; attempt <= (opts.retries ?? 0); attempt++) {
        checkAbort(opts.signal);
        staging = join(parent, `${stagingPrefix}${randomUUID()}`);
        await mkdir(staging);
        try {
          const target = join(staging, 'binary');
          await download(url, target, opts);
          await chmod(target, constants.S_IRWXU);
          await verify(target, opts);
          checkAbort(opts.signal);
          await rename(staging, destination);
          staging = undefined;
          return { path: binary, version: opts.expectedVersion };
        } catch (error) {
          await rm(staging!, { recursive: true, force: true }); staging = undefined;
          checkAbort(opts.signal);
          failures.push(error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, '[URL]') : 'unknown failure');
        }
      }
    }
    throw new PrerequisiteError(`Failed to acquire tool ${opts.name}: ${failures.join('; ')}`);
  } catch (error) {
    if (error instanceof PrerequisiteError) throw error;
    checkAbort(opts.signal);
    throw new PrerequisiteError(`Failed to prepare tool ${opts.name}`, { cause: error });
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true });
    if (held) await rm(lockPath, { recursive: true, force: true });
  }
}
