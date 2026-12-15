import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { LifecycleContext } from '@maxoperf/miniperf-sdk';
import { emitFailedExchange, type CapturedExchange, type ExchangeScope } from './load/failed-exchange.js';

const fileLimit = 16 * 1024 * 1024;
const caseLimit = 100_000;
type Options = Record<string, unknown>;

// Read only the original extent. A concurrently growing, truncated or replaced snapshot cannot
// silently acquire a different set of candidate matches while evidence is being attributed.
async function snapshot(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size > fileLimit)
      throw new Error('Phantom input must be a regular file of at most 16 MiB');
    const data = Buffer.alloc(before.size);
    let at = 0;
    while (at < data.length) {
      const { bytesRead } = await handle.read(data, at, data.length - at, at);
      if (!bytesRead) throw new Error('Phantom input changed while reading');
      at += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs)
      throw new Error('Phantom input changed while reading');
    return data;
  } finally {
    await handle.close();
  }
}

function unsigned(text: string) {
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value)) throw new Error('Invalid Phantom unsigned integer');
  return value;
}

function readSample(line: string) {
  const fields = line.split('\t');
  if (fields.length !== 12 || !/^\d+\.\d{3}$/.test(fields[0]))
    throw new Error('Expected 12 native Phantom phout fields with Unix time');
  const timestamp = unsigned(fields[0].replace('.', ''));
  const [elapsed, connect, send, latency, receive, eventTime, sent, received, errno, status] = fields
    .slice(2)
    .map(unsigned);
  if (status !== 0 && (status < 100 || status > 599)) throw new Error('Invalid Phantom HTTP status');
  if (!errno && status < 200) throw new Error('Phantom sample has no final HTTP status or transport failure');
  const failed = errno !== 0 || status >= 400;
  const code = errno ? `ERRNO_${errno}` : String(status);
  return {
    timestamp,
    label: fields[1] || 'N/A',
    elapsed,
    connect,
    send,
    latency,
    receive,
    eventTime,
    sent,
    received,
    errno,
    status,
    failed,
    code,
    message: errno ? `Phantom network error ${errno}` : `HTTP ${status}`,
  };
}
type Sample = ReturnType<typeof readSample>;

function readHttp(bytes: Buffer) {
  const boundary = bytes.indexOf('\r\n\r\n');
  if (boundary < 0 || boundary > 65_536) throw new Error('Incomplete Phantom HTTP headers');
  const [line, ...lines] = bytes.toString('latin1', 0, boundary).split('\r\n');
  const headers: Record<string, string> = Object.create(null);
  for (const field of lines) {
    const match = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*(.*)$/.exec(field);
    if (!match) throw new Error('Malformed Phantom HTTP header');
    const name = match[1].toLowerCase();
    headers[name] = name in headers ? headers[name] + ', ' + match[2] : match[2];
  }
  const bytesAfterHeaders = bytes.subarray(boundary + 4);
  // Only surface decoded, complete entity bodies. Preserve headers if transfer/content coding
  // or a partial response leaves the original entity unavailable.
  const length = headers['content-length'];
  const body =
    headers['transfer-encoding'] ||
    (headers['content-encoding'] && headers['content-encoding'].toLowerCase() !== 'identity') ||
    (length !== undefined && (!/^\d+$/.test(length) || Number(length) !== bytesAfterHeaders.length))
      ? null
      : bytesAfterHeaders;
  return { line, headers, body };
}

// logger_default has neither a tag nor a timestamp. Lengths, elapsed, event time, errno and
// the response's protocol status must identify exactly one brief row across the entire file.
function linkTraces(bytes: Buffer, samples: Sample[]) {
  const index = new Map<string, number>();
  const key = (...values: number[]) => values.join('/');
  for (const [i, s] of samples.entries()) {
    const id = key(s.sent, s.received, s.elapsed, s.eventTime, s.errno, s.status);
    index.set(id, index.has(id) ? -1 : i);
  }
  const traces = new Map<number, CapturedExchange>();
  const matched = new Set<number>();
  let at = 0;
  function block(length: number) {
    const end = at + length;
    if (end >= bytes.length || bytes[end] !== 10) throw new Error('Truncated Phantom full-log frame');
    const result = bytes.subarray(at, end);
    at = end + 1;
    return result;
  }
  while (at < bytes.length) {
    const end = bytes.indexOf(10, at);
    if (end < at || end - at > 100) throw new Error('Invalid Phantom full-log header');
    const head = bytes.toString('latin1', at, end).split(' ');
    if (head.length !== 5) throw new Error('Invalid Phantom full-log header');
    const [sent, received, elapsed, eventTime, errno] = head.map(unsigned);
    at = end + 1;
    const request = readHttp(block(sent)),
      reply = block(received);
    const response = reply.length ? readHttp(reply) : undefined;
    const start = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+) (\S+) HTTP\/1\.[01]$/.exec(request.line);
    const statusLine = response && /^HTTP\/1\.[01] (\d{3})(?: .*)?$/.exec(response.line);
    if (!start || (response && !statusLine)) throw new Error('Unsupported Phantom HTTP message framing');
    const status = statusLine ? unsigned(statusLine[1]) : 0;
    const i = index.get(key(sent, received, elapsed, eventTime, errno, status));
    if (i === undefined || i < 0 || matched.has(i))
      throw new Error('Phantom full-log exchange cannot be uniquely attributed to a phout sample');
    matched.add(i);
    const s = samples[i];
    if (s.failed)
      traces.set(i, {
        timestamp: s.timestamp,
        duration: s.elapsed / 1000,
        label: s.label,
        code: s.code,
        message: s.message,
        method: start[1],
        url: start[2],
        requestHeaders: request.headers,
        requestBody: request.body,
        responseHeaders: response?.headers ?? {},
        responseBody: response?.body ?? null,
        status: status || null,
        source: 'phantom-full-log',
      });
  }
  if (samples.some((s, i) => s.failed && !traces.has(i)))
    throw new Error('A failed Phantom sample has no uniquely attributed full-log exchange');
  return traces;
}

export function readPhantomSamples(data: Buffer) {
  const parsed: Sample[] = [];
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  for (let start = 0; start < data.length; ) {
    if (parsed.length >= caseLimit) throw new Error('Phantom snapshot exceeds 100000 samples');
    const newline = data.indexOf(10, start);
    const end = newline < 0 ? data.length : newline;
    parsed.push(readSample(utf8.decode(data.subarray(start, end)).replace(/\r$/, '')));
    start = end + 1;
  }
  if (!parsed.length) throw new Error('Phantom snapshot contains no samples');
  return parsed;
}

export function phantomObservation(s: Sample, scope: ExchangeScope, trace = false) {
  return {
    kind: 'observation',
    timestamp: s.timestamp,
    timestampMs: s.timestamp,
    ...scope,
    label: s.label,
    sampleKind: 'transaction',
    outcome: s.failed ? 'failed_error_code' : 'passed',
    elapsedMs: s.elapsed / 1000,
    connectMs: s.connect / 1000,
    latencyMs: s.latency / 1000,
    bytes: s.received,
    responseCode: s.code,
    ...(s.failed && { error: { code: s.code, message: s.message } }),
    evidenceAvailability: trace ? 'available' : 'unavailable',
  };
}

export function createPhantomReplay(config: Options, scenario: Options, scope: ExchangeScope) {
  const option = (name: string) => config[name] ?? scenario[name];
  const file = option('data-file'),
    log = option('phantom-full-log');
  if (
    typeof file !== 'string' ||
    !file ||
    option('data-file-pattern') !== undefined ||
    option('errors-file') !== undefined ||
    option('tail') === true
  ) {
    throw new Error('Phantom replay requires a completed data-file snapshot and accepts phantom-full-log for evidence');
  }
  if (log !== undefined && (typeof log !== 'string' || !log))
    throw new Error('phantom-full-log must be a nonempty path');
  const project = String(config.projectDir ?? process.cwd());
  const capture = config.captureErrorBodies === true;
  let samples: Sample[] | undefined,
    traces = new Map<number, CapturedExchange>();
  let at = 0,
    paused = false,
    pace = 0;
  return {
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
    },
    setPace(ms: number) {
      if (!Number.isFinite(ms) || ms < 0) throw new Error('Invalid Phantom replay pace');
      pace = ms;
    },
    async check(ctx: LifecycleContext) {
      if (paused) return false;
      if (!samples) {
        const data = await snapshot(resolve(project, file));
        const parsed = readPhantomSamples(data);
        if (capture && typeof log === 'string') traces = linkTraces(await snapshot(resolve(project, log)), parsed);
        samples = parsed;
      }
      const limit = Math.min(samples.length, at + 256);
      while (!paused && at < limit) {
        ctx.signal.throwIfAborted();
        if (pace) await delay(pace, undefined, { signal: ctx.signal });
        const s = samples[at],
          trace = traces.get(at);
        await ctx.emit(phantomObservation(s, scope, !!trace));
        if (trace) await emitFailedExchange(ctx, scope, trace);
        at++;
      }
      return at === samples.length;
    },
  };
}
