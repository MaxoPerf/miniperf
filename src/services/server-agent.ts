import { open, type FileHandle } from 'node:fs/promises';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { LifecycleInstance } from '@maxoperf/miniperf-sdk';
import { durationMs } from '../plan.js';
import type { MonitoringOptions } from './monitoring.js';

const maxLine = 65536;
const numberField = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const csv = (s: string) => (/[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s);

async function createLog(dir: string, host: string, port: number, fields: string[]) {
  for (let i = 0; ; i++) {
    let fd: FileHandle;
    try {
      fd = await open(join(dir, `SAlogs_${host}_${port}${i ? '-' + i : ''}.csv`), 'wx', 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw e;
    }
    try {
      await fd.writeFile(['ts', ...fields.map(csv)].join(',') + '\n');
    } catch (error) {
      await fd.close();
      throw error;
    }
    return fd;
  }
}

function probe(peer: Socket, host: string, port: number, timeout: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = (error?: Error) => {
      clearTimeout(timer);
      peer.off('connect', connected).off('readable', read).off('close', closed).off('end', closed).off('error', closed);
      signal.removeEventListener('abort', cancel);
      if (error) reject(error);
      else resolve();
    };
    const closed = () => stop(new Error('ServerAgent connection closed during probe'));
    const cancel = () => stop(new Error('ServerAgent connection canceled'));
    const connected = () => peer.write('test\n');
    const read = () => {
      const reply: Buffer | null = peer.read(4);
      if (reply) stop(reply.equals(Buffer.from('Yep\n')) ? undefined : new Error('Invalid ServerAgent probe response'));
    };
    const timer = setTimeout(() => stop(new Error('ServerAgent connect/probe timed out')), timeout);
    peer
      .once('connect', connected)
      .on('readable', read)
      .once('close', closed)
      .once('end', closed)
      .once('error', closed);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    else peer.connect({ host, port, family: 4 });
  });
}

export function createServerAgentClient(
  config: Record<string, unknown>,
  options: MonitoringOptions,
): LifecycleInstance & { flush(signal: AbortSignal): Promise<void> } {
  const endpoint = typeof config.address === 'string' && /^([a-zA-Z0-9._-]+)(?::(\d+))?$/.exec(config.address);
  if (!endpoint) throw new Error('ServerAgent requires an IPv4 address or host name with an optional port');
  const host = endpoint[1],
    port = Number(endpoint[2] ?? 4444);
  if (port < 1 || port > 65535) throw new Error('Invalid ServerAgent TCP port');
  if (
    !Array.isArray(config.metrics) ||
    !config.metrics.length ||
    !config.metrics.every(
      (metric): metric is string =>
        typeof metric === 'string' && metric.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(metric),
    )
  ) {
    throw new Error('ServerAgent requires a nonempty list of single-field metric names');
  }
  const metrics = config.metrics as string[],
    fields = [...new Set(metrics)].sort();
  const interval = Math.floor(durationMs(config.interval ?? '1s') / 1000);
  const timeout = durationMs(config.timeout ?? '10s');
  if (
    !Number.isSafeInteger(interval) ||
    interval < 0 ||
    !Number.isSafeInteger(timeout) ||
    timeout < 1 ||
    timeout > 2147483647
  ) {
    throw new Error('Invalid ServerAgent interval or connect timeout');
  }
  if (config.label !== undefined && config.label !== null && typeof config.label !== 'string')
    throw new Error('Invalid ServerAgent label');
  const source = config.label || `${host}:${port}`;
  let socket: Socket | undefined,
    log: FileHandle | undefined,
    partial = '',
    broken = false,
    frames = 0,
    received = 0,
    reading: Promise<unknown> = Promise.resolve();
  async function close() {
    const peer = socket;
    socket = undefined;
    try {
      if (peer && !peer.destroyed) {
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            peer.off('close', finish);
            peer.destroy();
            resolve();
          };
          const timer = setTimeout(finish, 250);
          peer.once('close', finish);
          // The protocol sends "exit" before closing an owned TCP connection.
          peer.end('exit\n', finish);
        });
      }
    } finally {
      const fd = log;
      log = undefined;
      await fd?.close();
    }
  }
  async function drain(signal: AbortSignal) {
    if (!socket) throw new Error('ServerAgent has no active connection');
    const now = Date.now() / 1000;
    // Leave extra bytes in the socket's bounded read buffer until the next monitoring check.
    const bytes: Buffer | null = socket.read(Math.min(socket.readableLength, maxLine));
    if (bytes) {
      received += bytes.length;
      const lines = (partial + bytes.toString('latin1')).split('\n');
      partial = lines.pop()!;
      if (partial.length > maxLine) throw new Error('ServerAgent metric frame exceeds 64 KiB');
      for (const line of lines) {
        signal.throwIfAborted();
        if (line.length > maxLine) throw new Error('ServerAgent metric frame exceeds 64 KiB');
        const cells = line.replace(/\r$/, '').split('\t');
        if (cells.at(-1) === '') cells.pop();
        if (cells.length < metrics.length)
          throw new Error('ServerAgent metric frame has an unexpected number of values');
        const values = new Map<string, number>();
        for (const [i, metric] of metrics.entries()) {
          const value = Number(cells[i]);
          if (!numberField.test(cells[i].trim()) || !Number.isFinite(value))
            throw new Error('ServerAgent returned an invalid metric value');
          values.set(metric, value);
        }
        frames++;
        if (log) await log.writeFile([Math.round(now), ...fields.map((field) => values.get(field))].join(',') + '\n');
        for (const [metric, value] of values)
          await options.onMonitoring?.({ source, ts: now, metric, value, unit: 'unspecified' });
      }
    }
    if (!socket.readableLength && (socket.readableEnded || socket.destroyed || broken)) {
      throw new Error(
        partial
          ? 'ServerAgent disconnected with a partial metric frame'
          : 'ServerAgent disconnected during monitoring',
      );
    }
  }
  // The check loop and the final read must not split the same frame.
  function read(signal: AbortSignal) {
    const next = reading.then(() => drain(signal));
    reading = next.catch(() => {});
    return next;
  }
  return {
    async prepare(ctx) {
      const peer = new Socket();
      socket = peer;
      peer.on('error', () => {
        broken = true;
      });
      try {
        await probe(peer, host, port, timeout, ctx.signal);
        if (config.logging) log = await createLog(options.artifactsDir, host, port, fields);
      } catch (error) {
        peer.destroy();
        throw error;
      }
    },
    async startup() {
      if (!socket || socket.destroyed || broken) throw new Error('ServerAgent disconnected before startup');
      const peer = socket;
      await new Promise<void>((resolve, reject) =>
        peer.write(`interval:${interval}\nmetrics:${metrics.join('\t')}\n`, (err) =>
          err ? reject(new Error('ServerAgent subscription failed')) : resolve(),
        ),
      );
    },
    async check(ctx) {
      await read(ctx.signal);
      return false;
    },
    // The peer pushes readings and cannot be polled: wait, within a bound, for one more after the work.
    async flush(signal) {
      if (!socket) return;
      const end = Date.now() + Math.min(interval * 1000 + 2000, 60000);
      // First deliver what was already sent before the work ended.
      for (let before = -1; before !== received && Date.now() < end; ) {
        before = received;
        await read(signal);
        await sleep(50, undefined, { signal });
      }
      for (const seen = frames; frames === seen; await sleep(50, undefined, { signal })) {
        await read(signal);
        if (frames === seen && Date.now() >= end) {
          options.warning?.(`ServerAgent ${source} sent no reading after the work`);
          for (const metric of metrics) options.onMonitoringGap?.(source, metric, 'timeout');
          return;
        }
      }
    },
    shutdown: close,
  };
}
