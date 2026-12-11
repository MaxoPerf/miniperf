import {beginGracefulShutdown} from './graceful-marker.js';
import type { LifecycleContext, LifecycleInstance } from '@maxoperf/miniperf-sdk';

export interface ScheduleEntry {
  module: LifecycleInstance;
  /** Minimum admission time relative to the run start. */
  delayMs?: number;
  startAtMs?: number;
}

export interface ScheduleGroup {
  modules: (LifecycleInstance | ScheduleEntry)[];
  /** Delay relative to completion of the previous group, in milliseconds. */
  delayMs?: number;
}

export interface SchedulerOptions {
  signal?: AbortSignal;
  context?: Omit<LifecycleContext, 'signal'>;
  checkIntervalMs?: number;
  maxConcurrency?: number;
  clock?: { sleep(ms: number, signal: AbortSignal): Promise<void>; now?(): number };
}

const defaultClock = {
  sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason); return; }
      const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      signal.addEventListener('abort', abort, { once: true });
    });
  },
};

/** Run groups in order, with members of each group running concurrently. */
export async function runSchedule(groups: ScheduleGroup[], options: SchedulerOptions = {}): Promise<void> {
  const interval = options.checkIntervalMs ?? 100;
  if (!Number.isFinite(interval) || interval < 0 || groups.some(g => !Number.isFinite(g.delayMs ?? 0) || (g.delayMs ?? 0) < 0)) {
    throw new RangeError('Scheduler delays must be finite non-negative numbers');
  }
  const entries = groups.map(group => group.modules.map(item => 'module' in item ? item : { module: item }));
  const modules = entries.flat().map(entry => entry.module);
  const capacity = options.maxConcurrency ?? Infinity;
  if (!(capacity === Infinity || (Number.isInteger(capacity) && capacity > 0))) throw new RangeError('maxConcurrency must be a positive integer');
  for (const entry of entries.flat()) {
    if ([entry.delayMs ?? 0, entry.startAtMs ?? 0].some(value => !Number.isFinite(value) || value < 0)) throw new RangeError('Admission times must be finite non-negative numbers');
  }
  const now = options.clock?.now ?? (() => performance.now());
  const runStart = now();
  if (new Set(modules).size !== modules.length) throw new Error('A module instance can only appear once in a schedule');
  const controller = new AbortController();
  let failed = false;
  let firstError: unknown;
  const fail = (error: unknown) => {
    if (!failed) { failed = true; firstError = error; controller.abort(error); }
  };
  const externalAbort = () => fail(options.signal?.reason ?? new Error('Run aborted'));
  options.signal?.addEventListener('abort', externalAbort, { once: true });
  if (options.signal?.aborted) externalAbort();
  const context: LifecycleContext = {
    ...options.context,
    signal: controller.signal,
    emit: options.context?.emit ?? (async () => { throw new Error('No sample consumer configured'); }),
    reportFailure: error => { fail(error); options.context?.reportFailure(error); },
  };
  const active = new Set<Promise<unknown>>();
  const track = <T>(fn: () => T | Promise<T>): Promise<T> => {
    const task = Promise.resolve().then(fn).catch(error => { fail(error); throw error; });
    active.add(task);
    void task.then(() => active.delete(task), () => active.delete(task));
    return task;
  };
  let abortListener: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    abortListener = () => reject(firstError);
    if (controller.signal.aborted) abortListener();
    else controller.signal.addEventListener('abort', abortListener, { once: true });
  });
  void aborted.catch(() => {});
  const wait = <T>(task: Promise<T>): Promise<T> => Promise.race([task, aborted]);
  let occupied = 0;
  const queue: (() => void)[] = [];
  const acquire = async () => {
    if (occupied >= capacity) {
      await wait(new Promise<void>(resolve => queue.push(resolve)));
      if (controller.signal.aborted) throw firstError;
      return;
    }
    if (controller.signal.aborted) throw firstError;
    occupied++;
  };
  const release = () => {
    const next = queue.shift();
    if (next) next(); else occupied--;
  };
  const prepared: LifecycleInstance[] = [];
  try {
    if (failed) throw firstError;
    await wait(Promise.all(modules.map(module => {
      prepared.push(module);
      return track(() => module.prepare?.(context));
    })));
    for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
      const group = groups[groupIndex];
      if (group.delayMs) await wait(track(() => (options.clock ?? defaultClock).sleep(group.delayMs!, controller.signal)));
      await wait(Promise.all(entries[groupIndex].map(entry => track(async () => {
        const due = Math.max(entry.delayMs ?? 0, entry.startAtMs ?? 0);
        const remaining = Math.max(0, due - (now() - runStart));
        if (remaining) await (options.clock ?? defaultClock).sleep(remaining, controller.signal);
        await acquire();
        try {
          await entry.module.startup?.(context);
          while (!controller.signal.aborted) {
            if (await entry.module.check(context)) return;
            await (options.clock ?? defaultClock).sleep(interval, controller.signal);
          }
        } catch (error) { fail(error); throw error; }
        finally { release(); }
      }))));
    }
  } catch (error) {
    fail(error);
  } finally {
    try {beginGracefulShutdown();} catch (error) {fail(error);}
    // Stop children before awaiting checks: shutdown can release a blocked check.
    await Promise.all(prepared.map(async module => {
      try { await module.shutdown?.(context); } catch (error) { fail(error); }
    }));
    await Promise.allSettled([...active]);
    for (const module of prepared) {
      try { await module.postProcess?.(context); } catch (error) { fail(error); }
    }
    if (abortListener) controller.signal.removeEventListener('abort', abortListener);
    options.signal?.removeEventListener('abort', externalAbort);
  }
  if (failed) throw firstError;
}
