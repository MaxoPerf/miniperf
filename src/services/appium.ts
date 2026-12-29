import {fetch} from '../fetch.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import type { LifecycleInstance } from '@maxoperf/miniperf-sdk';
import { durationMs, isObject } from '../plan.js';

function healthyStatus(body: unknown): boolean {
  if (!isObject(body) || !isObject(body.value)) return false;
  if (body.status !== undefined && body.status !== 0) return false;
  const { ready, build } = body.value;
  return ready === true || (ready === undefined && isObject(build) && typeof build.version === 'string');
}

/** Own a local Appium 1.x listener for the duration of a run. */
export function createAppiumService(
  spec: Record<string, unknown>,
  settings: Record<string, unknown>,
): LifecycleInstance {
  const unknown = Object.keys(spec).filter((key) => key !== 'module');
  if (unknown.length) throw new Error(`Unsupported Appium options: ${unknown.join(', ')}`);
  const executable = settings.path ?? 'appium';
  const address = settings.addr ?? '127.0.0.1';
  const port = settings.port ?? 4723;
  const timeout = durationMs(settings.timeout ?? 30);
  if (typeof executable !== 'string' || !executable) throw new Error('Appium path must be a nonempty string');
  if (address !== '127.0.0.1') throw new Error('Appium service requires address 127.0.0.1');
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid Appium port');
  if (timeout < 1 || timeout > 120000) throw new Error('Invalid Appium timeout');

  let child: ChildProcess | undefined;
  let done: Promise<void> | undefined;
  let stopped = false;
  let exited = false;
  let ready = false;
  let failure: Error | undefined;
  let diagnostics = '';

  function signalChild(signal: NodeJS.Signals) {
    if (!child?.pid) return;
    try {
      if (process.platform === 'win32') child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  }

  async function shutdown() {
    if (stopped) return done;
    stopped = true;
    if (!child || !done || exited) return;
    signalChild('SIGTERM');
    const timer = setTimeout(() => signalChild('SIGKILL'), 2000);
    try {
      await done;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async startup(context) {
      if (child || stopped) throw new Error('Appium cannot be started twice');
      context.signal.throwIfAborted();
      child = spawn(executable, ['--address', address, '--port', String(port), '--log-no-colors'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
      // Only probe the port once this child has announced a successful bind.
      const announcement = `Appium REST http interface listener started on ${address}:${port}`;
      let listening = false;
      for (const stream of [child.stdout, child.stderr]) {
        let suffix = '';
        stream?.on('data', (chunk) => {
          const message = String(chunk);
          diagnostics = (diagnostics + message).slice(-4096);
          if (!listening) {
            const text = suffix + message;
            listening = text.includes(announcement);
            suffix = text.slice(1 - announcement.length);
          }
        });
      }
      done = new Promise((resolve) => {
        child!.once('error', (error) => {
          failure = new Error(`Appium failed: ${error.message}`);
        });
        child!.once('close', (code, signal) => {
          exited = true;
          if (!stopped) {
            failure ??= new Error(`Appium exited ${code ?? signal}: ${diagnostics.trim()}`);
            if (ready) context.reportFailure(failure);
          }
          resolve();
        });
      });

      const deadline = AbortSignal.timeout(Math.ceil(timeout));
      const signal = AbortSignal.any([context.signal, deadline]);
      try {
        while (!signal.aborted && !stopped && !failure) {
          if (listening) {
            try {
              const response = await fetch(`http://${address}:${port}/wd/hub/status`, {
                signal: AbortSignal.any([signal, AbortSignal.timeout(500)]),
                redirect: 'error',
              });
              if (response.ok && healthyStatus(await response.json())) {
                signal.throwIfAborted();
                if (stopped || failure) break;
                ready = true;
                return;
              }
              if (!response.bodyUsed) await response.body?.cancel();
            } catch {
              // The listener may accept connections before the status endpoint is ready.
            }
          }
          await sleep(100, undefined, { signal });
        }
        throw failure ?? new Error('Appium startup interrupted');
      } catch (error) {
        await shutdown();
        context.signal.throwIfAborted();
        if (deadline.aborted) throw new Error('Appium readiness timed out');
        throw error;
      }
    },
    check() {
      if (failure) throw failure;
      if (!ready || stopped) throw new Error('Appium is not running');
      return false;
    },
    shutdown,
  };
}
