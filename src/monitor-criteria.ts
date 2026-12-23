import { redactResultText } from './ldjson.js';
import { durationMs, isObject, type RunPlan } from './plan.js';
import type { MonitoringSample } from './services/monitoring.js';
import { workloadService } from './workload-keys.js';
import { apmPreset } from './services/apm-presets.js';
import { seriesSuffix } from './services/monitor-response.js';

const operators = { above: '>', below: '<', 'at-least': '>=', 'at-most': '<=' } as const;
type Operator = keyof typeof operators;
const keys = new Set([
  'source',
  'metric',
  ...Object.keys(operators),
  'for',
  'max-gap',
  'required',
  'policy',
  'window',
  'reducer',
  'grace',
  'when',
]);
const units = new Set<MonitoringSample['unit']>([
  'percent',
  'bytes/s',
  'count',
  'ratio',
  'seconds',
  'milliseconds',
  'unspecified',
]);
type Verdict = { rule: number; message: string };
type Service = RunPlan['services'][number];

/** What a check saw when it first failed. `ts` and `since` are seconds since the epoch. */
export interface MonitorBreach {
  source: string;
  metric: string;
  comparison: '>' | '<' | '>=' | '<=';
  threshold: number;
  reason: 'threshold' | 'unavailable';
  detail: string;
  observed?: number;
  unit?: MonitoringSample['unit'];
  ts?: number;
  since?: number;
}

/** Breaches in the order they were observed. Checks that never saw a sample come last. */
export function monitorTimeline<T extends { breach?: MonitorBreach; name: string; policy: string }>(checks: T[]) {
  return checks
    .flatMap(({ name, policy, breach }) => (breach ? [{ name, policy, ...breach }] : []))
    .sort((a, b) => (a.ts ?? Infinity) - (b.ts ?? Infinity));
}

export function formatBreach(b: ReturnType<typeof monitorTimeline>[number]) {
  const at = b.ts === undefined ? 'no sample' : new Date(Math.round(b.ts * 1000)).toISOString();
  const seen = b.observed === undefined ? '' : ` observed ${b.observed} ${b.unit}`;
  return `${at} [${b.policy}] ${b.source}.${b.metric}${seen} (limit ${b.comparison} ${b.threshold}) ${b.detail}`;
}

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
      const unit = config.unit ?? apmPreset(key, config)?.unit;
      if (unit !== 'seconds' && unit !== 'milliseconds')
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
  const grace = input.grace === undefined ? 0 : duration(input.grace, false).milliseconds;
  const when = input.when === undefined ? 'always' : input.when;
  if (when !== 'always' && when !== 'end') throw new TypeError('Invalid monitor evaluation time');
  if (when === 'end' && (sustained || policy === 'stop'))
    throw new TypeError('An end monitor check cannot use for or stop');
  const window = input.window === undefined ? 0 : duration(input.window, true).milliseconds;
  const reducer = input.reducer;
  if (
    window
      ? typeof reducer !== 'string' || !/^(?:min|max|mean|p(?:[1-9]\d?|100))$/.test(reducer)
      : reducer !== undefined
  )
    throw new TypeError('Monitor window requires a matching reducer (min, max, mean, p1 to p100)');
  let name = `Monitor ${redactResultText(source)}.${redactResultText(metric)} ${operators[op]} ${raw}${sustained ? ' for ' + input.for : ''}`;
  if (window) name += ' (' + reducer + ' over ' + input.window + ')';
  if (grace) name += ' after ' + input.grace;
  if (when === 'end') name += ' at end';
  return {
    source,
    metric,
    op,
    threshold,
    maxGap,
    sustained,
    policy,
    grace,
    end: when === 'end',
    window,
    reducer,
    required: input.required !== false,
    name,
  };
}

interface Entry {
  service: number;
  rule: number;
  config: ReturnType<typeof parseRule>;
  last?: MonitoringSample;
  firstTime?: number;
  points?: { time: number; value: number }[];
  since?: number;
  message?: string;
  unavailable?: boolean;
  breach?: MonitorBreach;
  /** A rule applies to every series of a `reducer: each` signal on its own. */
  series?: Map<string, Entry>;
}

// Use the recorded clock for both live and replayed checks. The left edge is
// exclusive so adjacent windows do not share the observation on their boundary.
function expire(entry: Entry, time: number, chargeWindow?: (points: number) => void) {
  const points = entry.points!;
  let expired = 0;
  while (expired < points.length && time - points[expired].time >= entry.config.window) expired++;
  if (expired) {
    // Removing the head shifts the remaining points, even for end-only windows.
    chargeWindow?.(points.length);
    points.splice(0, expired);
  }
}

function aggregate(entry: Entry) {
  if (!entry.points) return entry.last!.value;
  const values = entry.points.map((point) => point.value);
  const reducer = entry.config.reducer;
  if (reducer === 'min') return Math.min(...values);
  if (reducer === 'max') return Math.max(...values);
  if (reducer === 'mean') {
    // Averaging identical readings must preserve exact threshold equality.
    // Avoid overflow for large finite values on opposite sides of zero.
    return values.reduce((mean, value, i) => {
      const delta = value - mean;
      return Number.isFinite(delta) ? mean + delta / (i + 1) : mean * (i / (i + 1)) + value / (i + 1);
    });
  }
  const rank = Number(String(reducer).slice(1));
  return values.sort((a, b) => a - b)[Math.ceil((rank * values.length) / 100) - 1];
}

// Only rolling checks retain a bounded history, independent of the session's display buffer.
export class MonitorCriteria {
  private readonly entries: Entry[] = [];
  constructor(
    services: Service[],
    offset: number,
    private readonly stop: (verdict: Verdict) => void,
    private readonly warn?: (message: string) => void,
    private readonly chargeWindow?: (points: number) => void,
  ) {
    services
      .filter((item) => item.module === 'monitoring')
      .forEach((spec, service) => {
        if (spec.criteria === undefined) return;
        if (!Array.isArray(spec.criteria)) throw new TypeError('Monitor criteria must be a list');
        const normalized = workloadService(spec);
        for (const rule of normalized.criteria as unknown[]) {
          const config = parseRule(normalized, rule);
          this.entries.push({
            service,
            rule: offset + this.entries.length + 1,
            config,
            points: config.window ? [] : undefined,
          });
        }
      });
  }

  private trigger(entry: Entry, reason: string, missing = false, observed?: number) {
    const { config, rule, last } = entry;
    if (entry.message || (missing && !config.required)) return;
    const unit = last?.unit;
    entry.breach = {
      source: redactResultText(config.source),
      metric: redactResultText(config.metric),
      comparison: operators[config.op],
      // A duration limit is reported in the unit of the observation it is compared with.
      threshold:
        typeof config.threshold === 'number'
          ? config.threshold
          : unit === 'seconds'
            ? config.threshold.seconds
            : config.threshold.milliseconds,
      reason: missing ? 'unavailable' : 'threshold',
      detail: reason,
      ...(last && { unit, ts: last.ts }),
      ...(observed !== undefined && { observed }),
      ...(!missing && entry.since !== undefined && { since: entry.since / 1000 }),
    };
    entry.message = config.name + ': ' + reason;
    entry.unavailable = missing;
    if (config.policy === 'warn') this.warn?.(entry.message);
    if (config.policy === 'stop') this.stop({ rule, message: entry.message });
  }

  private missing(e: Entry, reason: string) {
    e.since = undefined;
    if (e.points) e.points.length = 0;
    this.trigger(e, 'evidence unavailable (' + reason + ')', true);
  }

  private matching(source: string, service: number) {
    return this.entries.filter((e) => e.service === service && e.config.source === source);
  }

  private all(): Entry[] {
    return this.entries.flatMap((e) => (e.series ? [...(e.message ? [e] : []), ...e.series.values()] : [e]));
  }

  private child(rule: Entry, metric: string) {
    rule.series ??= new Map();
    let entry = rule.series.get(metric);
    if (entry) return entry;
    if (rule.series.size >= 1000) return void this.missing(rule, 'series limit exceeded');
    const name = rule.config.name + ' ' + redactResultText(metric.slice(rule.config.metric.length));
    entry = {
      service: rule.service,
      rule: rule.rule,
      config: { ...rule.config, metric, name },
      points: rule.config.window ? [] : undefined,
    };
    rule.series.set(metric, entry);
    return entry;
  }

  gap(source: string, metric: string, service: number, reason?: string) {
    const cause = 'collection gap' + (reason ? ': ' + reason : '');
    // A rule with a max-gap tolerates a failed poll inside that budget. A longer silence is caught
    // by the next sample ('maximum gap exceeded') or by the final check ('stale final sample').
    const lose = (e: Entry) => {
      if (!Number.isFinite(e.config.maxGap)) this.missing(e, cause);
    };
    for (const rule of this.matching(source, service)) {
      if (rule.config.metric !== metric && rule.config.metric.replace(seriesSuffix, '') !== metric) {
        const child = rule.series?.get(metric);
        if (child) lose(child);
      } else for (const e of rule.series?.values() ?? [rule]) lose(e);
    }
  }

  add(sample: MonitoringSample, service: number) {
    for (const rule of this.matching(sample.source, service)) {
      let entry: Entry | undefined = rule;
      if (sample.metric !== rule.config.metric) {
        if (sample.metric.replace(seriesSuffix, '') !== rule.config.metric) continue;
        entry = this.child(rule, sample.metric);
      }
      if (entry) this.observe(entry, sample);
    }
  }

  private observe(e: Entry, sample: MonitoringSample) {
    const { unit, value, ts } = sample;
    const time = Math.round(ts * 1000);
    const c = e.config;
    if (e.message) return;
    const previous = e.last;
    if (
      !Number.isFinite(ts) ||
      ts < 0 ||
      !Number.isSafeInteger(time) ||
      !Number.isFinite(value) ||
      !units.has(unit) ||
      (typeof c.threshold !== 'number' && unit !== 'milliseconds' && unit !== 'seconds') ||
      (previous && (previous.unit !== unit || ts < previous.ts))
    )
      return this.missing(e, 'invalid or late sample');
    // A cached poll has the same timestamp. It cannot extend a sustained breach.
    if (previous && previous.ts === ts && previous.value === value) return;
    if (previous && time - Math.round(previous.ts * 1000) > c.maxGap) {
      this.missing(e, 'maximum gap exceeded');
      if (e.message) return;
    }
    e.last = { ...sample };
    e.firstTime ??= time;
    if (time - e.firstTime < c.grace) return;
    if (e.points) {
      expire(e, time, this.chargeWindow);
      if (e.points.length >= 4096) return this.missing(e, 'monitor window exceeds 4096 observations');
      this.chargeWindow?.(1);
      e.points.push({ time, value });
    }
    if (!c.end) this.evaluate(e);
  }

  private evaluate(e: Entry) {
    const c = e.config;
    const { ts, unit } = e.last!;
    const time = Math.round(ts * 1000);
    if (e.points) this.chargeWindow?.(e.points.length);
    const value = aggregate(e);
    if (!Number.isFinite(value)) return this.missing(e, 'invalid monitor aggregate');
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
      return;
    }
    e.since ??= time;
    if (time - e.since >= c.sustained) this.trigger(e, `observed ${value} ${unit} at ${ts}`, false, value);
  }

  private finishRule(e: Entry, endMs?: number) {
    if (!e.last) return this.missing(e, 'no samples');
    const time = Math.round(e.last.ts * 1000);
    // endMs is when the work ended. A final reading taken later is fresh, however slow other sources were.
    const end = Math.max(endMs ?? time, time);
    if (end - time > e.config.maxGap) return this.missing(e, 'stale final sample');
    if (time - e.firstTime! < e.config.grace) return this.missing(e, 'no samples after grace');
    if (!e.config.end) return;
    if (!Number.isFinite(end)) return this.missing(e, 'invalid end time');
    if (e.points) {
      expire(e, end, this.chargeWindow);
      if (!e.points.length) return this.missing(e, 'empty final window');
    }
    this.evaluate(e);
  }

  finish(endMs?: number): Verdict | undefined {
    let first: Verdict | undefined;
    for (const e of this.all()) {
      if (!e.message) this.finishRule(e, endMs);
      if (e.message && e.config.policy !== 'warn') first ??= { rule: e.rule, message: e.message };
    }
    return first;
  }

  /** `numbered` adds each row's rule number, as a verdict names it. Saved files do not carry it. */
  reports(numbered = false) {
    return this.all().map(({ config, message, unavailable, breach, rule }) => ({
      ...(numbered && { number: rule }),
      name: config.name,
      source: redactResultText(config.source),
      metric: redactResultText(config.metric),
      policy: config.policy,
      ...(breach && { breach }),
      triggered: !!message,
      fail: config.policy !== 'warn',
      unavailable: !!unavailable && config.policy !== 'warn',
      message,
    }));
  }
}
