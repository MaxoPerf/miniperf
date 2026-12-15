import type { ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { NativeControlRegistration } from '@maxoperf/miniperf-sdk';

interface Load { workers: number; iterations: number; duration: number; rampSeconds: number }
interface Worker {
  id: number;
  admittedAtMs: number;
  iteration: number;
  pending: boolean;
  active: boolean;
  draining: boolean;
  retiring: boolean;
}

export function dotnetSchedule(load: Load, channel: string) {
  const handles = new Map<number, Worker>();
  const listeners = new Set<() => void>();
  const spacing = Math.floor(load.rampSeconds / load.workers) * 1000;
  const budget = BigInt(load.workers) * BigInt(load.iterations);
  let input: ChildProcess['stdin'];
  let started: number | undefined;
  let rampTimer: NodeJS.Timeout | undefined;
  let deadlineTimer: NodeJS.Timeout | undefined;
  let nextId = 0, target = load.workers, issued = 0n, completed = 0;
  let controlled = false, finishing = false, ended = false, complete = false;
  let error: Error | undefined;

  const changed = () => { for (const listener of listeners) listener(); };
  const hasWork = () => !budget || issued < budget;
  const withinDuration = () => !load.duration || performance.now() - started! <= load.duration * 1000;

  function stop() {
    ended = true;
    clearTimeout(rampTimer);
    clearTimeout(deadlineTimer);
    if (input && !input.destroyed && !input.writableEnded) input.end();
    changed();
  }

  function fail(reason: Error) {
    error ??= reason;
    stop();
  }

  function dispatch(worker: Worker) {
    issued++;
    worker.pending = true;
    input!.write(JSON.stringify({
      Worker: worker.id, Iteration: ++worker.iteration, AdmittedAtMs: worker.admittedAtMs,
    }) + '\n');
  }

  function addWorker() {
    const worker = {id: ++nextId, admittedAtMs: Date.now(), iteration: 0, pending: false,
      active: false, draining: false, retiring: false};
    handles.set(worker.id, worker);
    dispatch(worker);
  }

  function retire(worker: Worker) {
    worker.draining = true;
    if (worker.pending || worker.retiring) return;
    worker.retiring = true;
    input!.write(JSON.stringify({Worker: worker.id, Retire: true}) + '\n');
  }

  function finishIfDrained() {
    if (handles.size || !(finishing || !hasWork() || (!controlled && nextId === load.workers))) return;
    complete = true;
    stop();
  }

  function finish() {
    finishing = true;
    clearTimeout(rampTimer);
    for (const worker of handles.values()) retire(worker);
    finishIfDrained();
    changed();
  }

  function timerAt(deadline: number, callback: () => void): NodeJS.Timeout {
    // Node timers have a signed 32-bit upper bound, while configuration is in seconds.
    return setTimeout(callback, Math.max(1, Math.min(deadline - performance.now(), 2147483647)));
  }

  function admitInitial(deadline = performance.now()) {
    if (ended || finishing || controlled) return;
    if (performance.now() < deadline) {
      rampTimer = timerAt(deadline, () => admitInitial(deadline));
      return;
    }
    do { addWorker(); }
    while (nextId < load.workers && spacing === 0 && !input!.writableNeedDrain);
    if (nextId < load.workers) {
      if (spacing === 0) input!.once('drain', () => admitInitial());
      else {
        const next = performance.now() + spacing;
        rampTimer = timerAt(next, () => admitInitial(next));
      }
    }
  }

  function monitorDeadline() {
    if (ended || finishing || !load.duration) return;
    if (withinDuration()) deadlineTimer = timerAt(started! + load.duration * 1000, monitorDeadline);
    else finish();
  }

  function fillCapacity() {
    if (!controlled || finishing || ended || !withinDuration()) return;
    // A native handle still draining occupies its slot until the CLR confirms disposal.
    while (handles.size < target && hasWork()) addWorker();
  }

  function resize(value: number) {
    if (!controlled) {
      controlled = true;
      clearTimeout(rampTimer);
      monitorDeadline();
    }
    target = value;
    if (finishing) return;
    const retained = [...handles.values()].filter(worker => !worker.draining);
    for (const worker of retained.slice(target)) retire(worker);
    fillCapacity();
    finishIfDrained();
    changed();
  }

  function snapshot() {
    const workers = [...handles.values()].filter(worker => worker.active).map(worker => ({
      id: 'worker_' + worker.id, busy: worker.pending, draining: worker.draining,
    }));
    return {running: started !== undefined && !ended, target, active: workers.length,
      busy: workers.filter(worker => worker.busy).length, draining: [...handles.values()].filter(worker => worker.draining).length,
      completed, finishing, complete, workers};
  }

  const control: NativeControlRegistration = {
    capabilities: [{kind:'concurrency'}, {kind:'stop'}],
    snapshot,
    async apply(command, signal) {
      const rejected = (reason: string) => ({status:'rejected' as const, observed:snapshot(), reason});
      if (started === undefined || ended || finishing) return rejected('Scheduled assembly is not accepting controls');
      if (signal.aborted) return rejected('Command cancelled before admission');
      if (command.kind === 'stop') {
        if ('mode' in command && command.mode !== undefined && command.mode !== 'graceful') return rejected('Only graceful suite stop is supported');
        target = 0;
        finish();
      } else if (command.kind === 'concurrency' && (command.unit === undefined || command.unit === 'workers') && Number.isSafeInteger(command.target) &&
          command.target! >= 0 && command.target! <= Math.max(1000, load.workers)) {
        if (target !== command.target) resize(command.target!);
      } else return rejected('Invalid suite worker target or control');
      const applied = () => {
        if (command.kind === 'stop') return complete;
        if (ended && !complete) return false;
        const observed = snapshot();
        return observed.active === command.target && handles.size === command.target && !observed.draining;
      };
      await new Promise<void>(resolve => {
        function observe() {
          if (!applied() && !ended && !signal.aborted && !(finishing && command.kind !== 'stop')) return;
          listeners.delete(observe);
          signal.removeEventListener('abort', observe);
          resolve();
        }
        listeners.add(observe);
        signal.addEventListener('abort', observe, {once:true});
        observe();
      });
      return applied() && !error ? {status:'applied', observed:snapshot()} :
        {status:'partial', observed:snapshot(), reason:'Requested worker capacity was not observed before completion or cancellation'};
    },
  };

  function acknowledge(line: string) {
    if (ended || !line.startsWith(channel + ' ')) return;
    const message = line.slice(channel.length + 1);
    if (message === 'READY' && started === undefined) {
      started = performance.now();
      admitInitial();
      return;
    }
    if (message === 'ERROR') return fail(new Error('.NET native runner reported an execution error'));
    const match = /^(START|DONE|RETIRED) (\d+)(?: (\d+))?$/.exec(message);
    const worker = match && handles.get(Number(match[2]));
    if (!match || !worker) return fail(new Error('Invalid .NET native acknowledgement'));
    switch (match[1]) {
      case 'START':
        if (worker.active || !worker.pending || match[3]) return fail(new Error('Unexpected .NET worker start'));
        worker.active = true;
        break;
      case 'DONE':
        if (!worker.active || !worker.pending || worker.iteration !== Number(match[3])) return fail(new Error('Unexpected .NET suite acknowledgement'));
        worker.pending = false;
        completed++;
        if (!worker.draining && !finishing && hasWork() && withinDuration() &&
            (controlled || !load.iterations || worker.iteration < load.iterations)) dispatch(worker);
        else retire(worker);
        break;
      case 'RETIRED':
        if (!worker.retiring || match[3]) return fail(new Error('Unexpected .NET worker retirement'));
        handles.delete(worker.id);
        fillCapacity();
        finishIfDrained();
        break;
    }
    changed();
  }

  return {
    control,
    bind(child: ChildProcess) {
      input = child.stdin;
      const lines = createInterface({input: child.stdout!, crlfDelay: Infinity});
      lines.on('line', acknowledge);
      lines.on('error', fail);
      input!.on('error', err => { if (!ended) fail(err); });
      child.once('close', () => { lines.close(); stop(); });
    },
    stop,
    verify() {
      if (error) throw error;
      if (!complete) throw new Error('.NET native process exited before all scheduled suites completed');
    },
  };
}
