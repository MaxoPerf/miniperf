import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { open, rm, stat } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { addAbortSignal } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { LifecycleInstance } from '@maxoperf/miniperf-sdk';
import { durationMs } from '../plan.js';

const execute = promisify(execFile);

// The CLI's child executors inherit these environment values. Release them in
// ownership order, including when a second service is shut down first.
type EnvEntry = { value: string; active: boolean };
const environments = new Map<string, { original: string | undefined; entries: EnvEntry[] }>();
function expose(name: string, value: string): () => void {
  const state = environments.get(name) ?? { original: process.env[name], entries: [] };
  const entry = { value, active: true };
  state.entries.push(entry);
  environments.set(name, state);
  process.env[name] = value;
  return () => {
    entry.active = false;
    const previous = state.entries.at(-1)?.value;
    while (state.entries.length && !state.entries.at(-1)!.active) state.entries.pop();
    if (process.env[name] === previous) {
      const current = state.entries.at(-1)?.value ?? state.original;
      if (current === undefined) delete process.env[name];
      else process.env[name] = current;
    }
    if (!state.entries.length) environments.delete(name);
  };
}

async function consoleSerial(socket: Socket, signal: AbortSignal): Promise<string> {
  let port = '';
  try {
    for await (const chunk of addAbortSignal(signal, socket)) {
      port += chunk.toString('ascii');
      if (port.length > 12) throw new Error('Invalid Android emulator console report');
    }
    port = port.replace(/\0$/, '').trim();
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)
      throw new Error('Invalid Android emulator console port');
    return 'emulator-' + port;
  } finally {
    socket.destroy();
  }
}

export function createAndroidEmulator(
  spec: Record<string, unknown>,
  settings: Record<string, unknown>,
  options: { projectDir: string; artifactsDir: string; provisioning?: string },
): LifecycleInstance {
  const runAt = spec['run-at'];
  if (runAt != null && runAt !== (options.provisioning ?? 'local'))
    return {
      check() {
        return false;
      },
    };
  const stop = new AbortController();
  const exited = new AbortController();
  let child: ChildProcess | undefined, done: Promise<void> | undefined, closing: Promise<void> | undefined;
  let executable = '',
    sdk = '',
    adb = '',
    ready = false,
    failure: Error | undefined;
  let restoreHome: (() => void) | undefined, restoreSerial: (() => void) | undefined;
  const logs: string[] = [];
  const timeout = durationMs(settings.timeout ?? 30);
  if (timeout <= 0 || timeout > 2147483647) throw new Error('Invalid Android emulator timeout');

  function shutdown(): Promise<void> {
    return (closing ??= (async () => {
      stop.abort();
      try {
        if (child && done && child.exitCode === null && child.signalCode === null) {
          child.kill('SIGTERM');
          const timer = setTimeout(() => child?.kill('SIGKILL'), 1500);
          try {
            await done;
          } finally {
            clearTimeout(timer);
          }
        }
      } finally {
        restoreSerial?.();
        restoreHome?.();
        for (const path of logs) if ((await stat(path).catch(() => undefined))?.size === 0) await rm(path, { force: true });
      }
    })());
  }
  return {
    async prepare(context) {
      const signal = AbortSignal.any([context.signal, stop.signal]);
      signal.throwIfAborted();
      const configured = settings.path;
      if (configured !== undefined && typeof configured !== 'string')
        throw new Error('Invalid Android emulator path');
      if (!configured && !process.env.ANDROID_HOME)
        throw new Error('Set modules.android-emulator.path or ANDROID_HOME');
      const path =
        typeof configured === 'string' && configured
          ? configured
          : join(
              process.env.ANDROID_HOME!,
              'tools',
              process.platform === 'win32' ? 'emulator.exe' : 'emulator',
            );
      executable = resolve(options.projectDir, path.startsWith('~/') ? join(homedir(), path.slice(2)) : path);
      sdk = dirname(dirname(executable));
      try {
        await execute(executable, ['-list-avds'], {
          cwd: options.projectDir,
          env: { ...process.env, ANDROID_HOME: sdk },
          signal,
          timeout: Math.ceil(timeout),
          killSignal: 'SIGKILL',
        });
      } catch (error) {
        context.signal.throwIfAborted();
        throw new Error('Cannot list Android virtual devices with ' + executable, { cause: error });
      }
      const bundled = join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
      const sdkAdb = await stat(bundled).catch((error) => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      });
      adb = sdkAdb?.isFile() ? bundled : 'adb';
      signal.throwIfAborted();
      if (configured) restoreHome = expose('ANDROID_HOME', sdk);
    },
    async startup(context) {
      const avd = settings.avd;
      if (typeof avd !== 'string' || !avd || avd.includes('/') || avd.includes('\\') || avd.includes('\0'))
        throw new Error('Choose an AVD name with modules.android-emulator.avd');
      if (child || stop.signal.aborted)
        throw new Error('Android emulator service already started or stopped');
      const deadline = AbortSignal.timeout(Math.ceil(timeout));
      const signal = AbortSignal.any([context.signal, stop.signal, exited.signal, deadline]);
      const consoleServer = createServer();
      let clientSocket: Socket | undefined;
      try {
        signal.throwIfAborted();
        consoleServer.listen({ host: '127.0.0.1', port: 0 });
        await once(consoleServer, 'listening', { signal });
        const address = consoleServer.address();
        if (!address || typeof address === 'string')
          throw new Error('Cannot listen for Android emulator console report');
        const connection = once(consoleServer, 'connection', { signal }).then(([socket]): Socket => {
          clientSocket = socket;
          return socket;
        });
        connection.catch(() => {}); // Startup can fail before the connection is awaited.
        const outPath = join(options.artifactsDir, 'emulator-' + avd + '.out');
        const errPath = join(options.artifactsDir, 'emulator-' + avd + '.err');
        const out = await open(outPath, 'a', 0o600);
        logs.push(outPath);
        try {
          const err = await open(errPath, 'a', 0o600);
          logs.push(errPath);
          try {
            signal.throwIfAborted();
            child = spawn(executable, ['-avd', avd, '-report-console', 'tcp:' + address.port], {
              cwd: options.projectDir,
              env: { ...process.env, ANDROID_HOME: sdk },
              stdio: ['ignore', out.fd, err.fd],
            });
            done = new Promise<void>((finish) => {
              child!.once('error', (error) => {
                failure = new Error('Android emulator launch failed', { cause: error });
                exited.abort(failure);
              });
              child!.once('close', (code, term) => {
                if (!stop.signal.aborted) {
                  failure ??= new Error(`Android emulator exited ${code ?? term}`);
                  exited.abort(failure);
                  if (ready) context.reportFailure(failure);
                }
                finish();
              });
            });
          } finally {
            await err.close();
          }
        } finally {
          await out.close();
        }
        signal.throwIfAborted();
        const serial = await consoleSerial(await connection, signal);
        const env = { ...process.env, ANDROID_HOME: sdk, ANDROID_SERIAL: serial };
        while (!signal.aborted) {
          try {
            const { stdout } = await execute(adb, ['shell', 'getprop', 'sys.boot_completed'], {
              env,
              cwd: options.projectDir,
              signal,
              killSignal: 'SIGKILL',
              maxBuffer: 65536,
            });
            if (stdout.trim() === '1') {
              signal.throwIfAborted();
              restoreSerial = expose('ANDROID_SERIAL', serial);
              ready = true;
              return;
            }
          } catch (error) {
            signal.throwIfAborted();
            if (typeof (error as NodeJS.ErrnoException).code !== 'number')
              throw new Error('Cannot probe Android emulator boot state with ' + adb, { cause: error });
          }
          await sleep(1000, undefined, { signal });
        }
        signal.throwIfAborted();
      } catch (error) {
        await shutdown();
        context.signal.throwIfAborted();
        if (deadline.aborted) throw new Error('Android emulator ' + avd + ' did not boot before timeout');
        throw failure ?? error;
      } finally {
        clientSocket?.destroy();
        consoleServer.close();
      }
    },
    check() {
      if (failure) throw failure;
      return false;
    },
    shutdown,
  };
}
