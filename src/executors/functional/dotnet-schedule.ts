import type { ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

interface Load {
  workers: number;
  iterations: number;
  duration: number;
  rampSeconds: number;
}
interface Worker { iteration: number; admittedAtMs: number; pending: boolean }

/** The CLR bridge executes one suite per command using a persistent native worker handle. */
export function dotnetSchedule(load: Load, channel: string) {
  const handles = new Map<number, Worker>();
  const spacing = Math.floor(load.rampSeconds / load.workers) * 1000;
  let input: ChildProcess['stdin'];
  let started: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  let inFlight = 0;
  let ended = false;
  let complete = false;
  let error: Error | undefined;

  function stop() {
    ended = true;
    clearTimeout(timer);
    if (input && !input.destroyed && !input.writableEnded) input.end();
  }

  function fail(reason: Error) {
    error ??= reason;
    stop();
  }

  function dispatch(worker: number, handle: Worker) {
    handle.pending = true;
    handle.iteration++;
    inFlight++;
    input!.write(JSON.stringify({
      Worker: worker, Iteration: handle.iteration, AdmittedAtMs: handle.admittedAtMs,
    }) + '\n');
  }

  function waitForRamp(deadline: number) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) admit();
    else timer = setTimeout(() => waitForRamp(deadline), Math.min(remaining, 2147483647));
  }

  function admit() {
    if (ended) return;
    do {
      const id = handles.size + 1;
      const worker = {iteration: 0, admittedAtMs: Date.now(), pending: false};
      handles.set(id, worker);
      dispatch(id, worker);
    } while (handles.size < load.workers && spacing === 0 && !input!.writableNeedDrain);

    if (handles.size < load.workers) {
      if (spacing === 0) input!.once('drain', admit);
      else waitForRamp(performance.now() + spacing);
    }
  }

  function acknowledge(line: string) {
    if (ended || !line.startsWith(channel + ' ')) return;
    const message = line.slice(channel.length + 1);
    if (message === 'READY' && started === undefined) {
      started = performance.now();
      admit();
      return;
    }
    if (message === 'ERROR') return fail(new Error('.NET native runner reported an execution error'));
    const match = /^DONE (\d+) (\d+)$/.exec(message);
    if (!match || started === undefined) return fail(new Error('Invalid .NET native acknowledgement'));
    const id = Number(match[1]);
    const worker = handles.get(id);
    if (!worker?.pending || worker.iteration !== Number(match[2])) {
      return fail(new Error('Unexpected .NET suite acknowledgement'));
    }
    worker.pending = false;
    inFlight--;
    const hasIterations = !load.iterations || worker.iteration < load.iterations;
    const hasTime = !load.duration || performance.now() - started <= load.duration * 1000;
    if (hasIterations && hasTime) dispatch(id, worker);
    else if (handles.size === load.workers && inFlight === 0) {
      complete = true;
      stop();
    }
  }

  return {
    bind(child: ChildProcess) {
      input = child.stdin;
      const lines = createInterface({input: child.stdout!, crlfDelay: Infinity});
      lines.on('line', acknowledge);
      lines.on('error', fail);
      input!.on('error', err => { if (!ended) fail(err); });
      child.once('close', () => {
        clearTimeout(timer);
        lines.close();
        ended = true;
      });
    },
    stop,
    verify() {
      if (error) throw error;
      if (!complete) throw new Error('.NET native process exited before all scheduled suites completed');
    },
  };
}
