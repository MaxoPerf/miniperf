import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, symlink, utimes, mkdtemp, open, readFile, readdir, readlink, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { crc32 } from 'node:zlib';
import * as tar from 'tar';
import * as yauzl from 'yauzl';
import { setTimeout as delay } from 'node:timers/promises';
import { fetch as undiciFetch, ProxyAgent } from 'undici';
import { connections } from './connections.js';

function downloadsDisabled(): boolean {
  return Boolean(process.env.MINIPERF_DISABLE_DOWNLOADS);
}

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
  /** Optional regex with the version in capture group 1. */
  versionPattern?: string;
  probeEnv?: NodeJS.ProcessEnv;
  /** A verified interpreter for a packaged entrypoint, e.g. java -jar ApacheJMeter.jar. */
  probeRuntime?: {path:string; args:readonly string[]};
  /** A digest-pinned archive containing an executable and its supporting files. */
  archive?: { format: 'tar.gz' | 'zip'; executable: string; executableSha256?: string; /** Accept links that stay inside the archive (runtimes ship them). */ links?: boolean };
  offline?: boolean;
  /** Explicit HTTP(S) proxy URL, including credentials if needed. */
  proxy?: string;
  /** Additional transient GET attempts per URL. Defaults to two. */
  retries?: number;
  signal?: AbortSignal;
}
export interface InstalledTool { path: string; version: string }

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PrerequisiteError('Tool installation aborted');
}
function validSegment(value: string): boolean { return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._+-]*$/.test(value) && value !== '.' && value !== '..'; }
function validDigest(value: string): boolean {
  return typeof value === 'string' && /^[a-fA-F0-9]{64}$/.test(value);
}
async function digest(path: string, signal?: AbortSignal): Promise<string> {
  checkAbort(signal);
  // Never follow a cache alias or block on a pipe when checking a pin.
  if (!(await lstat(path)).isFile()) return '';
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) return '';
    const hash = createHash('sha256');
    for await (const chunk of file.createReadStream()) {
      checkAbort(signal);
      hash.update(chunk);
    }
    checkAbort(signal);
    return hash.digest('hex');
  } finally { await file.close(); }
}
async function verifyRaw(path: string, opts: ToolInstallOptions): Promise<InstalledTool | undefined> {
  try { if (await digest(path, opts.signal) !== opts.sha256.toLowerCase()) return undefined; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  return probe(path, opts);
}
/** Java and JMeter start a JVM even for --version. The first start of a fresh one takes over 30 s on a busy Windows machine. */
export async function probeToolVersion(name: string, path: string, args: readonly string[], env?: NodeJS.ProcessEnv,
  signal?: AbortSignal, timeoutMs = name === 'jmeter' || name === 'java' ? 90_000 : 10_000) {
  checkAbort(signal);
  const child = spawn(path, args, {env, detached:process.platform !== 'win32', windowsHide:true, stdio:['ignore','pipe','pipe']});
  let failure: PrerequisiteError | undefined;
  function stop(message: string) {
    if (failure) return;
    failure = new PrerequisiteError(message);
    if (!child.pid) return;
    try {
      if (process.platform === 'win32') child.kill('SIGKILL');
      else process.kill(-child.pid,'SIGKILL');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill('SIGKILL');
    }
  }
  const abort = () => stop('Tool installation aborted');
  const timer = setTimeout(()=>stop(`Tool ${name} version probe timed out after ${timeoutMs} ms`),timeoutMs);
  signal?.addEventListener('abort',abort,{once:true});
  const stdout:Buffer[] = [], stderr:Buffer[] = [];
  for (const [stream, chunks] of [[child.stdout,stdout],[child.stderr,stderr]] as const) {
    let size = 0;
    stream.on('data',(chunk:Buffer)=>{
      size += chunk.length;
      if (size > 64*1024) stop(`Tool ${name} version probe output exceeded 64 KiB`);
      else chunks.push(chunk);
    });
  }
  try {
    await new Promise<void>((complete,reject)=>{
      child.once('error',(error:NodeJS.ErrnoException)=>{
        reject(new PrerequisiteError(`Tool ${name} version probe could not start (${error.code ?? 'unknown error'})`,{cause:error}));
      });
      child.once('close',(code,termSignal)=>{
        if (failure) reject(failure);
        else if (code !== 0) reject(new PrerequisiteError(`Tool ${name} version probe failed (${termSignal ?? ('exit '+code)})`));
        else complete();
      });
      if (signal?.aborted) abort();
    });
    return {stdout:Buffer.concat(stdout).toString('utf8'),stderr:Buffer.concat(stderr).toString('utf8')};
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
  }
}
async function probe(path: string, opts: ToolInstallOptions): Promise<InstalledTool> {
  checkAbort(opts.signal);
  try {
    const runtime = opts.probeRuntime;
    const args = runtime ? [...runtime.args, path, ...opts.versionArgs] : [...opts.versionArgs];
    const { stdout, stderr } = await probeToolVersion(opts.name,runtime?.path ?? path,args,opts.probeEnv,opts.signal);
    checkAbort(opts.signal);
    const banner = `${stdout}\n${stderr}`.trim();
    const actual = opts.versionPattern ? new RegExp(opts.versionPattern).exec(banner)?.[1] : (stdout || stderr).trim();
    if (actual !== opts.expectedVersion) throw new PrerequisiteError(`Tool ${opts.name} version probe returned ${JSON.stringify(actual)}; expected ${JSON.stringify(opts.expectedVersion)}`);
    return { path, version: actual! };
  } catch (error) {
    if (error instanceof PrerequisiteError) throw error;
    checkAbort(opts.signal);
    throw new PrerequisiteError(`Tool ${opts.name} version probe failed`, { cause: error });
  }
}
// The holder refreshes the lock's mtime while it works, so a waiter gives up only when progress stops, not after a fixed time.
const lockHeartbeatMs = 5_000;
export async function lock(path: string, signal?: AbortSignal): Promise<() => Promise<void>> {
  for (;;) {
    checkAbort(signal);
    try {
      await mkdir(path);
      try { await writeFile(join(path, 'owner'), String(process.pid)); }
      catch (error) { await rm(path, { recursive: true, force: true }); throw error; }
      const beat = setInterval(() => { const now = new Date(); utimes(path, now, now).catch(() => {}); }, lockHeartbeatMs);
      beat.unref();
      return async () => { clearInterval(beat); await rm(path, { recursive: true, force: true }); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const info = await stat(path);
        if (Date.now() - info.mtimeMs > 30_000) {
          const owner = Number(await readFile(join(path, 'owner'), 'utf8').catch(() => ''));
          let alive = Number.isSafeInteger(owner) && owner > 0;
          if (alive) { try { process.kill(owner, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') alive = false; } }
          if (!alive) { await rm(path, { recursive: true, force: true }); continue; }
          if (Date.now() - info.mtimeMs > 120_000) throw new PrerequisiteError('Timed out waiting for another tool installation');
        }
      } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
      try { await delay(50, undefined, { signal }); } catch { checkAbort(signal); throw new PrerequisiteError('Tool installation wait failed'); }
    }
  }
}
type DownloadOptions = Pick<ToolInstallOptions, 'sha256' | 'signal' | 'proxy'>;
const transientHttpStatuses = new Set([408, 429, 500, 502, 503, 504]);
const transientNetworkCodes = new Set(['EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
// Caps one wait, so a URL is retried for at most retries * 30 s.
const maxRetryDelayMs = 30_000;

export class DownloadHttpError extends Error {
  constructor(readonly status: number, readonly retryAfter: string | null) { super(`HTTP ${status}`); }
}

const backoff = (attempt: number) => Math.min(2000 * 2 ** attempt, maxRetryDelayMs);

/** Delay before retry `attempt`, or undefined when the failure is permanent. Retry-After, else 2 s doubling; each capped at 30 s. */
export function downloadRetryDelay(error: unknown, attempt: number): number | undefined {
  if (error instanceof DownloadHttpError) {
    if (!transientHttpStatuses.has(error.status)) return;
    const value = error.retryAfter?.trim();
    if (value && /^\d+$/.test(value)) return Math.min(Number(value) * 1000, maxRetryDelayMs);
    if (value && /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)/i.test(value)) {
      const date = Date.parse(value);
      if (Number.isFinite(date)) return Math.min(Math.max(0, date - Date.now()), maxRetryDelayMs);
    }
  } else {
    // Fetch and response stream failures can wrap the transport error as their cause.
    const causes = [error, error instanceof Error ? error.cause : undefined];
    // `terminated` is a body that broke off. Its cause has a code only for some of the ways.
    const cut = error instanceof TypeError && error.message === 'terminated';
    if (!cut && !causes.some(cause => transientNetworkCodes.has((cause as NodeJS.ErrnoException | undefined)?.code ?? ''))) return;
  }
  return backoff(attempt);
}

async function downloadOnce(url: string, target: string, opts: DownloadOptions, proxy?: ProxyAgent): Promise<void> {
  const response = await undiciFetch(url, { signal: opts.signal, dispatcher: proxy ?? connections() });
  try {
    if (!response.ok) throw new DownloadHttpError(response.status, response.headers.get('retry-after'));
    if (!response.body) throw new Error('Empty download response');
    const file = await open(target, 'wx', 0o700);
    try {
      const hash = createHash('sha256');
      for await (const chunk of response.body) { checkAbort(opts.signal); hash.update(chunk); await file.writeFile(chunk); }
      if (hash.digest('hex') !== opts.sha256.toLowerCase()) throw new Error('SHA-256 mismatch');
    } finally { await file.close(); }
  } finally { await response.body?.cancel().catch(() => {}); }
}

/** The conventional proxy variables, as curl and npm read them. An explicit proxy setting takes precedence. */
export function environmentProxy(url: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const {protocol, hostname} = new URL(url);
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  for (const entry of (env.NO_PROXY ?? env.no_proxy ?? '').split(',')) {
    const rule = entry.trim().toLowerCase().replace(/:\d+$/, '').replace(/^\*?\./, '');
    if (rule === '*' || rule && (host === rule || host.endsWith('.' + rule))) return undefined;
  }
  return (protocol === 'https:' ? env.HTTPS_PROXY ?? env.https_proxy : env.HTTP_PROXY ?? env.http_proxy) || undefined;
}

/** Without a next host, a busy server that asks for a short wait must not use up every attempt within seconds: the pauses then grow anyway. */
async function download(url: string, target: string, opts: DownloadOptions, last = true, retries = 5): Promise<void> {
  const proxyUrl = opts.proxy ?? environmentProxy(url);
  const proxy = proxyUrl ? new ProxyAgent(proxyUrl) : undefined;
  try {
    for (let attempt = 0;; attempt++) {
      checkAbort(opts.signal);
      try { await downloadOnce(url, target, opts, proxy); return; }
      catch (error) {
        checkAbort(opts.signal);
        const wait = downloadRetryDelay(error, attempt);
        if (wait === undefined || attempt >= retries) throw error;
        await rm(target, {force:true});
        await delay(last ? Math.max(wait, backoff(attempt)) : wait, undefined, {signal:opts.signal});
      }
    }
  } finally { if (proxy) await proxy.close(); }
}

/** A transport failure names its cause and the offline options; URLs stay out of messages. */
function describeFailure(error: Error): string {
  let message = error.message.replace(/https?:\/\/\S+/g, '[URL]');
  const code = (error.cause as NodeJS.ErrnoException | undefined)?.code;
  if (code && !(error instanceof DownloadHttpError)) message += ` (${code}); check the network and proxy, set a mirror, or pre-populate the cache and set MINIPERF_DISABLE_DOWNLOADS=1`;
  return message;
}

/** Aborts when the file has not grown for `budgetMs`; any new bytes (or a restart after a failed attempt) reset the clock. Also aborts when the file grew by less than `minRate` bytes per second since the start. */
function stallGuard(file: string, budgetMs: number, minRate: number): {signal: AbortSignal, stop(): void} {
  const controller = new AbortController();
  const start = Date.now();
  let size = -2, since = start;
  const timer = setInterval(() => {
    void stat(file).then(info => info.size, () => -1).then(now => {
      if (now !== size) { size = now; since = Date.now(); }
      else if (Date.now() - since >= budgetMs) controller.abort(new DOMException('The download made no progress.', 'TimeoutError'));
      const elapsed = Date.now() - start;
      if (elapsed >= budgetMs && now < minRate * elapsed / 1000) controller.abort(new DOMException('The download is too slow.', 'TimeoutError'));
    });
  }, Math.max(50, Math.min(1000, budgetMs / 4))).unref();
  return {signal: controller.signal, stop: () => clearInterval(timer)};
}

/** Hosts that made no progress or were too busy, until when. Other files try them last for ten minutes, so that only one file waits for them. */
const stalledHosts = new Map<string, number>();

/** Publish a digest-pinned package in the shared cache and recover any interrupted download. */
export async function cachedPackageFile(file: string, opts: Pick<ToolInstallOptions, 'sha256' | 'urls' | 'signal' | 'proxy' | 'offline'> & {hostBudgetMs?: number, minRate?: number}): Promise<string> {
  checkAbort(opts.signal);
  if (!validDigest(opts.sha256)) throw new PrerequisiteError('Invalid package SHA-256');
  const pin = opts.sha256.toLowerCase();
  // The offline cache may be baked into a read-only worker. A reader must
  // never create locks, remove a writer's pending file or accept stale bytes.
  if(opts.offline || downloadsDisabled()){
    checkAbort(opts.signal);
    try {
      if (await digest(file, opts.signal) === pin) return file;
    } catch(error) {
      if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
    }
    throw new PrerequisiteError('Required package file is missing or corrupt in offline cache');
  }
  const lockPath = file + '.lock';
  const pending = file + '.pending';
  await mkdir(dirname(file), {recursive:true});
  const release = await lock(lockPath, opts.signal);
  try {
    await rm(pending, {force:true});
    try { if (await digest(file, opts.signal) === pin) return file; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    let cause: unknown;
    const stalled = (url: string) => Number((stalledHosts.get(new URL(url).host) ?? 0) > Date.now());
    const urls = [...opts.urls].sort((a, b) => stalled(a) - stalled(b));
    for (const [index, url] of urls.entries()) {
      // Every host serves the same pinned bytes, so a host that hangs or keeps failing must not starve the next one.
      const last = index === urls.length - 1;
      // A host that makes no progress is abandoned, and so is one that stays under 100 KB per second while there is another.
      // The last host is only watched when the caller asks for it by passing a stall budget.
      const stall = last && opts.hostBudgetMs === undefined ? undefined : stallGuard(pending, opts.hostBudgetMs ?? 60_000, last ? 0 : opts.minRate ?? 100_000);
      const signal = stall ? AbortSignal.any([stall.signal, ...(opts.signal ? [opts.signal] : [])]) : opts.signal;
      try {
        await download(url, pending, {...opts, signal}, last);
        checkAbort(opts.signal);
        await rename(pending, file);
        return file;
      } catch (error) {
        checkAbort(opts.signal);
        if (stall?.signal.aborted || downloadRetryDelay(error, 0) !== undefined) stalledHosts.set(new URL(url).host, Date.now() + 600_000);
        cause = error;
        await rm(pending, {force:true});
      } finally { stall?.stop(); }
    }
    throw new PrerequisiteError('Could not download and verify package file' + (cause instanceof Error ? ': ' + describeFailure(cause) : ''), {cause});
  } finally {
    try { await rm(pending, {force:true}); }
    finally { await release(); }
  }
}

const MAX_ARCHIVE_ENTRIES = 100_000;
const MAX_EXTRACTED_BYTES = 2 * 1024 * 1024 * 1024;
function safePath(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && !value.includes('\\') && !value.startsWith('/') &&
    !/^[a-zA-Z]:/.test(value) && value.split('/').every(part => part !== '' && part !== '..' && part !== '.') && !value.includes('\0');
}

function unsafeLink(name: string, target: string, hard: boolean): boolean {
  const resolved = posix.normalize(hard ? target : posix.join(posix.dirname(name), target));
  return !target || target.includes('\\') || target.includes('\0') || target.startsWith('/') || /^[a-zA-Z]:/.test(target) || resolved === '..' || resolved.startsWith('../');
}

export async function extractArchive(source:string, target:string, format:'zip'|'tar.gz', signal?:AbortSignal, budget={count:0,size:0}, preserveMode=true, links=false): Promise<void> {
  checkAbort(signal);
  await mkdir(target, { recursive: true });
  const seen = new Set<string>();
  function validate(name: string, type: 'file' | 'directory', bytes: number): void {
    checkAbort(signal);
    const key = name.replace(/^(?:\.\/)+/, '').replace(/\/$/, '');
    if (!safePath(key) || seen.has(key)) throw new Error('Unsafe or duplicate archive path');
    seen.add(key);
    if (++budget.count > MAX_ARCHIVE_ENTRIES || (budget.size += bytes) > MAX_EXTRACTED_BYTES) throw new Error('Archive extraction limit exceeded');
    if (type !== 'file' && type !== 'directory') throw new Error('Unsafe archive entry');
  }
  if (format === 'tar.gz') {
    await tar.x({ input: createReadStream(source, {signal}), cwd: target, strict: true,
      preservePaths: false, preserveOwner: false, filter: (name, entry) => {
        checkAbort(signal);
        if ((name === '.' || name === './') && entry.type === 'Directory') {
          if (++budget.count > MAX_ARCHIVE_ENTRIES || entry.size !== 0) throw new Error('Invalid TAR root directory');
          return false;
        }
        if (links && (entry.type === 'SymbolicLink' || entry.type === 'Link')) {
          // A link may only point inside the archive: relative, never above its root.
          if (unsafeLink(name, String((entry as {linkpath?: string}).linkpath ?? ''), entry.type === 'Link')) throw new Error('Unsafe archive link or special entry');
          validate(name, 'file', 0);
          return true;
        }
        if (entry.type !== 'File' && entry.type !== 'Directory') throw new Error('Unsafe archive link or special entry');
        validate(name, entry.type === 'File' ? 'file' : 'directory', entry.size);
        return true;
      } });
    checkAbort(signal);
  } else {
    const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => yauzl.open(source, { lazyEntries: true, autoClose: false, strictFileNames: true }, (err, file) => err ? reject(err) : resolve(file!)));
    try {
      while (true) {
        checkAbort(signal);
        const entry = await new Promise<yauzl.Entry | undefined>((resolve, reject) => {
          const onEntry = (item: yauzl.Entry) => { cleanup(); resolve(item); };
          const onEnd = () => { cleanup(); resolve(undefined); };
          const onError = (err: Error) => { cleanup(); reject(err); };
          const cleanup = () => { zip.off('entry', onEntry); zip.off('end', onEnd); zip.off('error', onError); };
          zip.once('entry', onEntry); zip.once('end', onEnd); zip.once('error', onError); zip.readEntry();
        });
        if (!entry) break;
        const isDir = entry.fileName.endsWith('/');
        const mode = entry.externalFileAttributes >>> 16;
        const kind = mode & 0o170000;
        if (links && !isDir && kind === 0o120000) {
          // A symbolic link in a ZIP (macOS frameworks): its data is the target path.
          const name = entry.fileName.replace(/^(?:\.\/)+/, '');
          if (entry.uncompressedSize > 1024) throw new Error('Unsafe archive link or special entry');
          const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => zip.openReadStream(entry, (err, stream) => err ? reject(err) : resolve(stream!)));
          const chunks: Buffer[] = [];
          for await (const chunk of stream) chunks.push(Buffer.from(chunk));
          const linkTo = Buffer.concat(chunks).toString('utf8');
          if (unsafeLink(name, linkTo, false)) throw new Error('Unsafe archive link or special entry');
          validate(name, 'file', 0);
          await mkdir(dirname(join(target, name)), { recursive: true });
          await symlink(linkTo, join(target, name));
          continue;
        }
        // Some ZIP tools write all mode bits on a folder entry. A folder holds no data, so only that case passes.
        if (kind && kind !== (isDir ? 0o040000 : 0o100000) && !(isDir && kind === 0o170000)) throw new Error('Unsafe archive link or special entry');
        if (isDir && entry.uncompressedSize !== 0) throw new Error('Invalid ZIP directory');
        const name = entry.fileName.replace(/^(?:\.\/)+/, '');
        if (!name && isDir) {
          if (++budget.count > MAX_ARCHIVE_ENTRIES || entry.uncompressedSize !== 0) throw new Error('Invalid ZIP root directory');
          continue;
        }
        if (name.split('/').filter(Boolean).some(part => /[:\x00-\x1f]|[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error('Invalid ZIP entry name');
        validate(name, isDir ? 'directory' : 'file', entry.uncompressedSize);
        const out = join(target, name);
        if (isDir) { await mkdir(out, { recursive: true }); continue; }
        await mkdir(dirname(out), { recursive: true });
        const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => zip.openReadStream(entry, (err, stream) => err ? reject(err) : resolve(stream!)));
        let checksum = 0;
        const hash = new Transform({transform(chunk, _, next) { checksum = crc32(chunk, checksum); next(null, chunk); }});
        await pipeline(stream, hash, createWriteStream(out, { flags: 'wx', mode: preserveMode && (mode & 0o111) ? 0o700 : 0o600 }), { signal });
        if (checksum !== entry.crc32) throw new Error('ZIP entry CRC mismatch');
      }
    } finally { zip.close(); }
  }
}
// Walk the verified distribution, not arbitrary paths or sizes from the cache.
async function sameTree(reference: string, cached: string, signal?: AbortSignal): Promise<boolean> {
  checkAbort(signal);
  if (!(await lstat(cached)).isDirectory()) return false;
  const entries = await readdir(reference, {withFileTypes:true});
  if ((await readdir(cached)).length !== entries.length) return false;
  for (const entry of entries) {
    checkAbort(signal);
    const expected = join(reference, entry.name), actual = join(cached, entry.name);
    if (entry.isDirectory()) {
      if (!await sameTree(expected, actual, signal)) return false;
    } else if (entry.isSymbolicLink()) {
      if (!(await lstat(actual)).isSymbolicLink() || await readlink(actual) !== await readlink(expected)) return false;
    } else {
      const file = await lstat(actual), original = await lstat(expected);
      if (!file.isFile() || !original.isFile() || file.size !== original.size ||
          (file.mode & 0o111) !== (original.mode & 0o111) ||
          await digest(actual, signal) !== await digest(expected, signal)) return false;
    }
  }
  return true;
}

async function archiveExecutable(files: string, opts: ToolInstallOptions): Promise<string> {
  const {executable, executableSha256} = opts.archive!;
  const path = join(files, ...executable.split('/'));
  if (!(await lstat(path)).isFile()) throw new Error('Expected regular archive entrypoint');
  if (executableSha256 && await digest(path, opts.signal) !== executableSha256.toLowerCase())
    throw new Error('Executable SHA-256 mismatch');
  return path;
}

async function verifyArchive(destination: string, opts: ToolInstallOptions, prefix: string): Promise<InstalledTool | undefined> {
  let scratch: string | undefined;
  try {
    const archive = join(destination, 'archive');
    if (await digest(archive, opts.signal) !== opts.sha256.toLowerCase()) return undefined;
    scratch = await mkdtemp(prefix);
    await extractArchive(archive, scratch, opts.archive!.format, opts.signal, undefined, undefined, opts.archive!.links);
    const files = join(destination, 'files');
    if (!await sameTree(scratch, files, opts.signal)) return undefined;
    return await probe(await archiveExecutable(files, opts), opts);
  } catch (error) {
    checkAbort(opts.signal);
    if (error instanceof PrerequisiteError) throw error;
    return undefined;
  } finally { if (scratch) await rm(scratch, { recursive: true, force: true }); }
}

async function cacheDirectory(path: string, create: boolean): Promise<boolean> {
  if (create) {
    try { await mkdir(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  try { return (await lstat(path)).isDirectory(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

// Windows can keep a program that just ran locked for a moment (its image mapping or a virus scan),
// which refuses a rename or removal of the directory that holds it.
export async function renameWhenUnlocked(from: string, to: string, signal?: AbortSignal,
  platform = process.platform, move: typeof rename = rename): Promise<void> {
  for (let attempt = 1;; attempt++) {
    try { return await move(from, to); }
    catch (error) {
      if (platform !== 'win32' || attempt > 10 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await delay(attempt * 100, undefined, {signal});
    }
  }
}

/** Install one digest-pinned native executable and verify it by executing its version command. */
export async function installTool(opts: ToolInstallOptions): Promise<InstalledTool> {
  if (!validSegment(opts.name) || !validSegment(opts.version) || !validDigest(opts.sha256) || !opts.expectedVersion || !Number.isInteger(opts.retries ?? 0) || (opts.retries ?? 0) < 0 || (opts.retries ?? 0) > 10)
    throw new PrerequisiteError('Invalid tool name, version, SHA-256, expected version or retry count');
  if (opts.versionPattern !== undefined) { try { new RegExp(opts.versionPattern); } catch { throw new PrerequisiteError('Invalid version pattern'); } }
  if (opts.archive && (!['tar.gz', 'zip'].includes(opts.archive.format) || !safePath(opts.archive.executable) || opts.archive.executable.endsWith('/') || (opts.archive.executableSha256 !== undefined && !validDigest(opts.archive.executableSha256)))) throw new PrerequisiteError('Invalid archive configuration');
  const platform = `${process.platform}-${process.arch}`;
  const parent = join(opts.cacheDir, opts.name, platform, opts.version);
  const offline = opts.offline || downloadsDisabled();
  const destination = join(parent, opts.sha256.toLowerCase());
  const binary = opts.archive ? join(destination, 'files', ...opts.archive.executable.split('/')) : join(destination, 'binary');
  const lockPath = `${destination}.lock`;
  let release: (() => Promise<void>) | undefined;
  let staging: string | undefined;
  try {
    checkAbort(opts.signal);
    if (!offline) await mkdir(opts.cacheDir, {recursive:true});
    const missing = `Tool ${opts.name} is missing or corrupt in offline cache`;
    let directory = opts.cacheDir;
    for (const segment of [opts.name, platform, opts.version]) {
      directory = join(directory, segment);
      if (!await cacheDirectory(directory, !offline))
        throw new PrerequisiteError(offline ? missing : 'Unsafe tool cache directory');
    }
    const stagingPrefix = `.install-${opts.sha256.toLowerCase()}-`;
    // Offline reads must work against a read-only cache and never interfere
    // with an installer. Reconstruct the reference tree in private scratch.
    if (!offline) {
      release = await lock(lockPath, opts.signal);
      for (const entry of await readdir(parent)) {
        if (entry.startsWith(stagingPrefix)) await rm(join(parent, entry), { recursive: true, force: true });
      }
    }
    if (await cacheDirectory(destination, false)) {
      const cached = opts.archive
        ? await verifyArchive(destination, opts, offline ? join(tmpdir(), 'miniperf-verify-') : join(parent, stagingPrefix))
        : await verifyRaw(binary, opts);
      if (cached) return cached;
    }
    if (offline) throw new PrerequisiteError(missing);
    if (!opts.urls.length) throw new PrerequisiteError(`No download URLs configured for tool ${opts.name}`);
    await rm(destination, { recursive: true, force: true });
    const failures: string[] = [];
    for (const url of opts.urls) {
      checkAbort(opts.signal);
      staging = join(parent, `${stagingPrefix}${randomUUID()}`);
      await mkdir(staging);
      try {
        const target = join(staging, opts.archive ? 'archive' : 'binary');
        await download(url, target, opts, true, opts.retries);
        if (opts.archive) {
          await extractArchive(target, join(staging, 'files'), opts.archive.format, opts.signal, undefined, undefined, opts.archive.links);
          const executable = await archiveExecutable(join(staging, 'files'), opts);
          await probe(executable, opts);
        } else {
          await chmod(target, constants.S_IRWXU);
          if (!await verifyRaw(target, opts)) throw new Error('Executable SHA-256 mismatch');
        }
        checkAbort(opts.signal);
        await renameWhenUnlocked(staging, destination, opts.signal);
        staging = undefined;
        return { path: binary, version: opts.expectedVersion };
      } catch (error) {
        await rm(staging!, { recursive: true, force: true, maxRetries: 10 }); staging = undefined;
        checkAbort(opts.signal);
        failures.push(error instanceof Error ? describeFailure(error) : 'unknown failure');
      }
    }
    throw new PrerequisiteError(`Failed to acquire tool ${opts.name}: ${failures.join('; ')}`);
  } catch (error) {
    if (error instanceof PrerequisiteError) throw error;
    checkAbort(opts.signal);
    throw new PrerequisiteError(`Failed to prepare tool ${opts.name}`, { cause: error });
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true, maxRetries: 10 });
    await release?.();
  }
}
