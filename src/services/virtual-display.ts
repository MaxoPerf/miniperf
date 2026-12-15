import { spawn, type ChildProcess } from 'node:child_process';
import type { LifecycleInstance } from '@maxoperf/miniperf-sdk';

let displayOwner: symbol | undefined;
function dimension(value: unknown, fallback: number, name: string): number {
  const result = value ?? fallback;
  if (typeof result !== 'number' || !Number.isSafeInteger(result) || result < 1 || result > 8192)
    throw new Error(`Invalid virtual display ${name}`);
  return result;
}
/** A run owns one Xvfb instance, made visible to all of its local child processes. */
export function createVirtualDisplay(
  spec: Record<string, unknown>,
  settings: Record<string, unknown>,
  output: (message: string) => void = () => {},
): LifecycleInstance {
  const width = dimension(spec.width, 1024, 'width'),
    height = dimension(spec.height, 768, 'height');
  const extra = Object.keys(spec).filter((k) => !['module', 'width', 'height'].includes(k));
  if (extra.length) throw new Error(`Unsupported virtual display options: ${extra.join(', ')}`);
  if (settings.path !== undefined && typeof settings.path !== 'string')
    throw new Error('Virtual display path must be a string');
  const executable = (settings.path as string | undefined) ?? 'Xvfb',
    owner = Symbol('virtual display');
  let child: ChildProcess | undefined,
    closing: Promise<void> | undefined,
    closed = false,
    exited = false,
    failure: Error | undefined,
    display: string | undefined,
    previous: string | undefined;
  let closePromise: Promise<void> | undefined;
  async function close(): Promise<void> {
    if (closing) return closing;
    closing = (async () => {
      closed = true;
      if (child && !exited) {
        child.kill('SIGTERM');
        const timer = setTimeout(() => {
          if (!exited) child?.kill('SIGKILL');
        }, 2000);
        try {
          await closePromise;
        } finally {
          clearTimeout(timer);
        }
      }
      if (display && process.env.DISPLAY === display) {
        if (previous === undefined) delete process.env.DISPLAY;
        else process.env.DISPLAY = previous;
      }
      if (displayOwner === owner) displayOwner = undefined;
    })();
    return closing;
  }
  return {
    async startup(context) {
      if (process.platform === 'win32') {
        output('Virtual display is unavailable on Windows');
        return;
      }
      if (closed || child) throw new Error('Virtual display cannot be started twice');
      if (context.signal.aborted) throw context.signal.reason ?? new Error('Virtual display cancelled');
      if (displayOwner) throw new Error('Another virtual display already owns this process');
      displayOwner = owner;
      previous = process.env.DISPLAY;
      try {
        child = spawn(
          executable,
          ['-displayfd', '3', '-screen', '0', `${width}x${height}x24`, '-noreset', '-nolisten', 'tcp'],
          { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] },
        );
        let diagnostics = '';
        child.stderr?.on('data', (data) => {
          if (diagnostics.length < 2048) diagnostics += String(data).slice(0, 2048 - diagnostics.length);
        });
        closePromise = new Promise((resolve) => {
          child!.once('close', (code, signal) => {
            exited = true;
            if (!closed) {
              failure ??= new Error(
                `Virtual display exited ${code ?? signal}${diagnostics ? `: ${diagnostics.trim()}` : ''}`,
              );
              if (display) context.reportFailure(failure);
            }
            resolve();
          });
          child!.once('error', (error) => {
            failure = new Error(`Xvfb failed: ${error.message}`);
          });
        });
        const port = await new Promise<string>((resolveReady, reject) => {
          let data = '';
          const pipe = child!.stdio[3];
          if (!pipe || !('on' in pipe)) {
            reject(new Error('Xvfb readiness pipe unavailable'));
            return;
          }
          const finish = (error?: Error, value?: string) => {
            clearTimeout(timer);
            context.signal.removeEventListener('abort', cancel);
            child!.off('error', onError);
            child!.off('close', onClose);
            pipe.removeListener('data', onData);
            error ? reject(error) : resolveReady(value!);
          };
          const cancel = () => finish(new Error('Virtual display startup cancelled'));
          const onError = (error: Error) => finish(new Error(`Xvfb failed: ${error.message}`));
          const onClose = () => finish(failure ?? new Error('Virtual display exited before readiness'));
          const onData = (chunk: Buffer) => {
            data += chunk.toString('utf8');
            if (data.length > 32) {
              finish(new Error('Invalid Xvfb readiness response'));
              return;
            }
            if (data.includes('\n')) {
              const value = data.trim();
              if (!/^\d+$/.test(value)) {
                finish(new Error('Invalid Xvfb display number'));
                return;
              }
              finish(undefined, value);
            }
          };
          const timer = setTimeout(() => finish(new Error('Xvfb readiness timed out')), 10000);
          context.signal.addEventListener('abort', cancel, { once: true });
          child!.once('error', onError);
          child!.once('close', onClose);
          pipe.on('data', onData);
          if (context.signal.aborted) cancel();
        });
        if (closed || exited || failure)
          throw failure ?? new Error('Virtual display exited before readiness');
        display = `:${port}`;
        process.env.DISPLAY = display;
      } catch (error) {
        await close();
        throw error;
      }
    },
    check() {
      if (process.platform === 'win32') return false;
      if (failure) throw failure;
      if (closed || !child || !display) throw new Error('Virtual display has not started');
      return false;
    },
    shutdown: close,
  };
}
