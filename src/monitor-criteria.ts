import { redactResultText } from './ldjson.js';
import { durationMs, isObject, type RunPlan } from './plan.js';
import type { MonitoringSample } from './services/monitoring.js';
import { workloadService } from './workload-keys.js';

const operators = { above: '>', below: '<', 'at-least': '>=', 'at-most': '<=' } as const;
type Operator = keyof typeof operators;
const keys = new Set(['source', 'metric', ...Object.keys(operators), 'for', 'max-gap', 'required', 'policy']);
type Verdict = { rule: number; message: string };
type Service = RunPlan['services'][number];

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\x00-\x1f\x7f]/.test(value))
    throw new TypeError('Monitor criteria require a source and metric');
  return value;
}

function duration(value: unknown, positive: boolean) {
  // A number in a comparison is in the source unit. Only explicit units indicate a duration.
  const parsed = typeof value === 'string' && value.length <= 64 && /^(\d+)(?:\.(\d+))?(ms|s|m|h|d)$/.exec(value);
  if (!parsed) throw new TypeError('Expected a monitor duration with a unit');
  // Scale decimal digits before conversion to avoid rounding 1.001s below 1001ms.
  const [, whole, fraction = '', unit] = parsed;
  const digits = BigInt(whole + fraction) * BigInt(durationMs('1' + unit));
  const ms = Number(digits + 'e-' + fraction.length);
  if ((positive && !ms) || ms > Number.MAX_SAFE_INTEGER) throw new RangeError('Monitor duration out of range');
  return { milliseconds: ms, seconds: Number(digits + 'e-' + (fraction.length + 3)) };
}

function checkDeclaredUnit(service: Service, source: string, metric: string) {
  for (const [key, configs] of Object.entries(service)) {
    if (key === 'criteria' || !Array.isArray(configs)) continue;
    for (const config of configs) {
      if (!isObject(config) || (config.label || (key === 'local' ? 'local' : undefined)) !== source) continue;
      if (config.metric !== metric && !(Array.isArray(config.metrics) && config.metrics.includes(metric))) continue;
      if (config.unit !== 'seconds' && config.unit !== 'milliseconds')
        throw new TypeError('A monitor duration threshold requires a seconds or milliseconds unit');
    }
  }
}

function parseRule(service: Service, input: unknown) {
  if (!isObject(input) || Object.keys(input).some((key) => !keys.has(key)))
    throw new TypeError('Invalid monitor criterion fields');
  const source = identifier(input.source),
    metric = identifier(input.metric);
  const selected = (Object.keys(operators) as Operator[]).filter((key) => Object.hasOwn(input, key));
  if (selected.length !== 1) throw new TypeError('Specify exactly one monitor threshold');
  const op = selected[0],
    raw = input[op];
  if (typeof raw !== 'string' && (typeof raw !== 'number' || !Number.isFinite(raw)))
    throw new TypeError('Invalid monitor threshold');
  const threshold = typeof raw === 'string' ? duration(raw, false) : raw;
  if (typeof threshold !== 'number') checkDeclaredUnit(service, source, metric);
  const sustained = input.for === undefined ? 0 : duration(input.for, true).milliseconds;
  const maxGap = input['max-gap'] === undefined ? Infinity : duration(input['max-gap'], true).milliseconds;
  if (input.required !== undefined && typeof input.required !== 'boolean')
    throw new TypeError('Monitor required must be boolean');
  const policy = input.policy === undefined ? 'fail' : input.policy;
  if (policy !== 'warn' && policy !== 'fail' && policy !== 'stop') throw new TypeError('Invalid monitor policy');
  const name = `Monitor ${redactResultText(source)}.${redactResultText(metric)} ${operators[op]} ${raw}${sustained ? ' for ' + input.for : ''}`;
  return { source, metric, op, threshold, maxGap, sustained, policy, required: input.required !== false, name };
}

interface Entry {
  service: number;
  rule: number;
  config: ReturnType<typeof parseRule>;
  last?: MonitoringSample;
  since?: number;
  message?: string;
  unavailable?: boolean;
}

// Keep one timestamp and observation per check, independent of the session's rolling display buffer.
export class MonitorCriteria {
  private readonly entries: Entry[] = [];
  constructor(
    services: Service[],
    offset: number,
    private readonly stop: (verdict: Verdict) => void,
    private readonly warn?: (message: string) => void,
  ) {
    services
      .filter((item) => item.module === 'monitoring')
      .forEach((spec, service) => {
        if (spec.criteria === undefined) return;
        if (!Array.isArray(spec.criteria)) throw new TypeError('Monitor criteria must be a list');
        const normalized = workloadService(spec);
        for (const rule of normalized.criteria as unknown[]) {
          const config = parseRule(normalized, rule);
          this.entries.push({ service, rule: offset + this.entries.length + 1, config });
        }
      });
  }

  private trigger(entry: Entry, reason: string, missing = false) {
    const { config, rule } = entry;
    if (entry.message || (missing && !config.required)) return;
    entry.message = config.name + ': ' + reason;
    entry.unavailable = missing;
    if (config.policy === 'warn') this.warn?.(entry.message);
    if (config.policy === 'stop') this.stop({ rule, message: entry.message });
  }

  gap(source: string, metric: string, service: number) {
    for (const e of this.entries)
      if (e.service === service && e.config.source === source && e.config.metric === metric) {
        e.since = undefined;
        this.trigger(e, 'evidence unavailable (collection gap)', true);
      }
  }

  add(sample: MonitoringSample, service: number) {
    const { source, metric, unit, value, ts } = sample;
    const time = Math.round(ts * 1000);
    for (const e of this.entries) {
      const c = e.config;
      if (e.message || e.service !== service || source !== c.source || metric !== c.metric) continue;
      const previous = e.last;
      if (
        !Number.isFinite(ts) ||
        ts < 0 ||
        !Number.isSafeInteger(time) ||
        !Number.isFinite(value) ||
        (typeof c.threshold !== 'number' && unit !== 'milliseconds' && unit !== 'seconds') ||
        (previous && (previous.unit !== unit || ts < previous.ts))
      ) {
        e.since = undefined;
        this.trigger(e, 'evidence unavailable (invalid or late sample)', true);
        continue;
      }
      // A cached poll has the same timestamp. It cannot extend a sustained breach.
      if (previous && previous.ts === ts && previous.value === value) continue;
      if (previous && time - Math.round(previous.ts * 1000) > c.maxGap) {
        e.since = undefined;
        this.trigger(e, 'evidence unavailable (maximum gap exceeded)', true);
      }
      e.last = { ...sample };
      const bound =
        typeof c.threshold === 'number'
          ? c.threshold
          : unit === 'seconds'
            ? c.threshold.seconds
            : c.threshold.milliseconds;
      const matches =
        c.op === 'above'
          ? value > bound
          : c.op === 'below'
            ? value < bound
            : c.op === 'at-least'
              ? value >= bound
              : value <= bound;
      if (!matches) {
        e.since = undefined;
        continue;
      }
      e.since ??= time;
      if (time - e.since >= c.sustained) this.trigger(e, `observed ${value} ${unit} at ${ts}`);
    }
  }

  finish(endMs?: number): Verdict | undefined {
    let first: Verdict | undefined;
    for (const e of this.entries) {
      if (!e.last) this.trigger(e, 'evidence unavailable (no samples)', true);
      else if (endMs !== undefined && endMs - Math.round(e.last.ts * 1000) > e.config.maxGap)
        this.trigger(e, 'evidence unavailable (stale final sample)', true);
      if (e.message && e.config.policy !== 'warn') first ??= { rule: e.rule, message: e.message };
    }
    return first;
  }

  reports() {
    return this.entries.map(({ config, message, unavailable }) => ({
      name: config.name,
      triggered: !!message,
      fail: config.policy !== 'warn',
      unavailable: !!unavailable && config.policy !== 'warn',
      message,
    }));
  }
}
