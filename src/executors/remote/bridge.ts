import {fetch} from '../../fetch.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { badKey, headerSafe } from '../../services/provider.js';
type Obj = Record<string, unknown>;
export const MAX_FILE = 16 * 1024 * 1024;
const PAGE = 1024 * 1024;
export class HttpFailure extends Error {
  constructor(
    path: string,
    readonly status: number,
    origin: string,
  ) {
    super(`Bridge ${path} at ${origin} failed with HTTP ${status}`);
  }
}
/** A network-level failure; names the operation and bridge host (never credentials, query or token). */
export class TransportFailure extends Error {
  constructor(path: string, origin: string, cause: unknown) {
    const code = (cause as { cause?: { code?: unknown } })?.cause?.code;
    const timeout = cause instanceof DOMException && cause.name === 'TimeoutError';
    const reason = timeout ? 'timed out' : typeof code === 'string' ? code : cause instanceof Error ? cause.message : 'error';
    super(`Bridge ${path} at ${origin} failed: ${reason}`, { cause });
  }
}

export class Bridge {
  private readonly base: URL;
  constructor(
    url: string,
    private token?: string,
  ) {
    this.token = token?.trim();
    if (this.token && !headerSafe(this.token)) throw new Error(badKey);
    this.base = new URL(url);
    if (
      !['http:', 'https:'].includes(this.base.protocol) ||
      this.base.username ||
      this.base.password ||
      this.base.search ||
      this.base.hash
    )
      throw new Error('Invalid bridge URL');
    if (this.base.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(this.base.hostname))
      throw new Error('Remote bridge requires HTTPS');
  }
  /** Scheme and host only. */
  get origin(): string {
    return `${this.base.protocol}//${this.base.host}`;
  }
  async call(
    path: string,
    options: {
      method?: string;
      body?: BodyInit;
      json?: boolean;
      query?: Record<string, string>;
      signal?: AbortSignal;
      allowMissing?: boolean;
    } = {},
  ): Promise<Obj | null> {
    const u = new URL(this.base);
    u.pathname = u.pathname.replace(/\/$/, '') + path;
    for (const [k, v] of Object.entries(options.query ?? {})) u.searchParams.set(k, v);
    const headers: Record<string, string> = {};
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (options.json) headers['content-type'] = 'application/json';
    const signal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(10000)])
      : AbortSignal.timeout(10000);
    let response: Response;
    try {
      response = await fetch(u, {
        method: options.method ?? 'GET',
        body: options.body,
        headers,
        signal,
        redirect: 'error',
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw new TransportFailure(path, this.origin, error);
    }
    if (response.status === 404 && options.allowMissing) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new HttpFailure(path, response.status, this.origin);
    }
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader)
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.length;
          if (size > 2 * 1024 * 1024) {
            await reader.cancel();
            throw new Error('Bridge response exceeds limit');
          }
          chunks.push(next.value);
        }
      } finally {
        reader.releaseLock();
      }
    const body = Buffer.concat(chunks).toString('utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new Error(`Invalid bridge ${path} response`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error(`Invalid bridge ${path} response`);
    return parsed as Obj;
  }
  async command(command: string, waitForCompletion: boolean, cwd?: string, signal?: AbortSignal): Promise<Obj> {
    return (await this.call('/command', {
      method: 'POST',
      json: true,
      body: JSON.stringify({ command, waitForCompletion, useShell: true, workingDir: cwd ?? null }),
      signal,
    }))!;
  }
  async upload(path: string, data: Uint8Array, signal: AbortSignal): Promise<void> {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(data)]), 'file');
    await this.call('/upload', { method: 'POST', query: { path }, body: form, signal });
  }

  async read<T>(run: (signal: AbortSignal) => Promise<T>, owner: AbortSignal): Promise<T> {
    const signal = AbortSignal.any([owner, AbortSignal.timeout(10000)]);
    for (let attempt = 0; ; attempt++) {
      try {
        return await run(signal);
      } catch (error) {
        signal.throwIfAborted();
        const transient =
          error instanceof HttpFailure
            ? error.status === 429 || error.status >= 500
            : error instanceof TransportFailure;
        if (!transient || attempt === 5) throw error;
        await sleep(50 * 2 ** attempt, undefined, { signal });
      }
    }
  }

  async chunk(path: string, offset: number, signal: AbortSignal, allowMissing: boolean): Promise<Buffer | null> {
    const data = await this.read(
      (attempt) =>
        this.call('/file', {
          query: { path, offset: String(offset), limit: String(PAGE) },
          signal: attempt,
          allowMissing,
        }),
      signal,
    );
    if (data === null) return null;
    if (
      typeof data.chunk !== 'string' ||
      data.chunk.length > 4 * Math.ceil(PAGE / 3) ||
      data.chunk.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(data.chunk)
    )
      throw new Error('Invalid bridge file chunk');
    const bytes = Buffer.from(data.chunk, 'base64');
    if (bytes.length > PAGE || offset + bytes.length > MAX_FILE) throw new Error('Remote artifact exceeds limit');
    return bytes;
  }

  async pull(path: string, signal: AbortSignal, max = MAX_FILE): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let offset = 0;
    for (;;) {
      const chunk = await this.chunk(path, offset, signal, false);
      if (!chunk?.length) return Buffer.concat(chunks);
      offset += chunk.length;
      if (offset > max) throw new Error('Bridge file exceeds expected size');
      chunks.push(chunk);
    }
  }
}

/** A zero-length range is the current EOF. Resume from the last committed range after a lost response. */
export class FileCursor {
  offset = 0;
  async poll(
    bridge: Bridge,
    path: string,
    signal: AbortSignal,
    accept: (bytes: Buffer) => Promise<void>,
  ): Promise<boolean> {
    const start = this.offset;
    for (let pages = 0; pages < 32 && this.offset - start < PAGE; pages++) {
      const bytes = await bridge.chunk(path, this.offset, signal, this.offset === 0);
      if (!bytes?.length) return true;
      await accept(bytes);
      this.offset += bytes.length;
    }
    return false;
  }
}
