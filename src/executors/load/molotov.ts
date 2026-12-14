import { randomUUID } from 'node:crypto';
import { durationMs, isObject } from '../../plan.js';

type Fields = Record<string, unknown>;

export function molotovArgs(config: Fields, scenario: Fields): string[] {
  if (config.throughput !== undefined) throw Error('Molotov throughput control is unsupported');
  if (config['fail-on-error'] !== undefined && typeof config['fail-on-error'] !== 'boolean')
    throw Error('fail-on-error must be boolean');
  if (config.iterations === undefined && config['hold-for'] === undefined)
    throw Error('Molotov requires iterations or hold-for');

  const count = (value: unknown, key: string) => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
      throw Error(`${key} must be a positive integer`);
    return String(value);
  };
  const workers = isObject(config.concurrency) ? config.concurrency.local : config.concurrency ?? 1;
  const args = ['--workers', count(workers, 'concurrency')];
  if (config.processes !== undefined) args.push('--processes', count(config.processes, 'processes'));
  if (config.iterations !== undefined) args.push('--max-runs', count(config.iterations, 'iterations'));
  // The compatibility schedule rounds hold and ramp separately. Only the
  // scenario delay keeps fractional seconds. Execution delay belongs to the scheduler.
  const hold = Math.ceil(durationMs(config['hold-for']) / 1000);
  const ramp = Math.ceil(durationMs(config['ramp-up']) / 1000);
  const delay = durationMs(scenario['think-time']) / 1000;
  if (!Number.isSafeInteger(hold) || !Number.isSafeInteger(ramp) || !Number.isFinite(delay))
    throw Error('Invalid Molotov timing');
  if (config['hold-for'] !== undefined) args.push('--duration', count(hold, 'hold-for'));
  if (ramp) args.push('--ramp-up', String(ramp));
  if (delay) args.push('--delay', String(delay));
  if (config['fail-on-error']) args.push('--fail', '1');
  return [...args, '--use-extension=miniperf_molotov_hook'];
}

// The parent process reports one global gauge shared across all child PIDs.
export class MolotovGauge {
  private readonly partitionId = randomUUID();
  private concurrency?: number;

  update(workers: number) {
    if (!Number.isSafeInteger(workers) || workers < 0) throw Error('Invalid Molotov worker count');
    this.concurrency = workers;
  }

  metrics(kind: string, code: string) {
    return {
      ...(this.concurrency !== undefined && { concurrency: this.concurrency, partitionId: this.partitionId }),
      ...(kind === 'request' && /^[1-5]\d\d$/.test(code) && { responseCode: code }),
    };
  }
}
