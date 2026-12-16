import { resolve } from 'node:path';
import { reportFiles } from './executors/import-shards.js';
import { parseStrictJson } from './journey/strict-json.js';
import { MonitorCriteria, monitorTimeline } from './monitor-criteria.js';
import { isObject } from './plan.js';
import { inferVersion, validate as validateSchema } from './schemas/index.js';
import { gapReasons, type GapReason, type MonitoringSample } from './services/monitoring.js';

type Event = { service: number } & (
  | { sample: MonitoringSample }
  | { gap: Pick<MonitoringSample, 'source' | 'metric'> & { reason?: GapReason } }
);
type Recording = {
  version: 1;
  endMs: number;
  services: { module: 'monitoring'; criteria: unknown[] }[];
  events: Event[];
};

const units = new Set(['percent', 'bytes/s', 'count', 'ratio', 'seconds', 'milliseconds', 'unspecified']);

function signal(value: unknown) {
  return typeof value === 'string' && value.length <= 256 && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
}

function fields<K extends string>(value: unknown, ...names: K[]): value is Record<K, unknown> {
  return (
    isObject(value) && Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name))
  );
}

function validate(data: unknown): asserts data is Recording {
  if (
    !fields(data, 'version', 'endMs', 'services', 'events') ||
    data.version !== 1 ||
    typeof data.endMs !== 'number' ||
    !Number.isSafeInteger(data.endMs) ||
    data.endMs < 0 ||
    !Array.isArray(data.services) ||
    data.services.length > 128 ||
    !Array.isArray(data.events) ||
    data.events.length > 100000
  )
    throw Error('Invalid monitoring recording v1 (maximum 128 services, 100000 events)');
  let rules = 0;
  for (const spec of data.services) {
    if (!fields(spec, 'module', 'criteria') || spec.module !== 'monitoring' || !Array.isArray(spec.criteria))
      throw Error('Expected only monitoring services and criteria');
    rules += spec.criteria.length;
  }
  if (!rules || rules > 1024) throw Error('Expected 1 to 1024 monitoring checks');
  for (const [index, event] of data.events.entries()) {
    const invalid = () => Error('Invalid monitoring event ' + (index + 1));
    if (
      !isObject(event) ||
      typeof event.service !== 'number' ||
      !Number.isInteger(event.service) ||
      event.service < 0 ||
      event.service >= data.services.length
    )
      throw invalid();
    if (fields(event, 'service', 'gap')) {
      const gap = event.gap;
      if (
        !(fields(gap, 'source', 'metric') ||
          (fields(gap, 'source', 'metric', 'reason') && (gapReasons as readonly unknown[]).includes(gap.reason))) ||
        !signal(gap.source) ||
        !signal(gap.metric)
      )
        throw invalid();
    } else {
      if (!fields(event, 'service', 'sample')) throw invalid();
      const p = event.sample;
      if (
        !fields(p, 'source', 'metric', 'ts', 'value', 'unit') ||
        !signal(p.source) ||
        !signal(p.metric) ||
        typeof p.ts !== 'number' ||
        p.ts < 0 ||
        !Number.isSafeInteger(Math.round(p.ts * 1000)) ||
        !Number.isFinite(p.value) ||
        typeof p.unit !== 'string' ||
        !units.has(p.unit)
      )
        throw invalid();
    }
  }
}

/** Re-evaluate the delivered stream without instantiating any service or loading plugins. */
export function evaluateMonitoring(input: unknown) {
  validate(input);
  if (validateSchema('monitor-recording', inferVersion('monitor-recording', input), input).length) throw Error('Invalid monitoring recording');
  let stop: { rule: number; message: string } | undefined;
  // A small recording can fan out into many overlapping percentile sorts.
  let remaining = 16 * 1024 * 1024;
  let criteria: MonitorCriteria;
  try {
    criteria = new MonitorCriteria(
      input.services,
      0,
      (verdict) => {
        stop ??= verdict;
      },
      undefined,
      (points) => {
        remaining -= points;
        if (remaining < 0) throw Error('Monitoring replay exceeds rolling window work budget');
      },
    );
  } catch {
    throw Error('Invalid monitoring replay criteria');
  }
  let observations = 0,
    gaps = 0;
  // Preserve delivery order (including late points). Stop requests can be
  // followed by already in-flight observations before the collectors close.
  for (const event of input.events) {
    if ('sample' in event) {
      criteria.add(event.sample, event.service);
      observations++;
    } else {
      criteria.gap(event.gap.source, event.gap.metric, event.service, event.gap.reason);
      gaps++;
    }
  }
  const final = criteria.finish(input.endMs);
  const exitCode: 0 | 3 = stop || final ? 3 : 0;
  const checks = criteria.reports();
  return { exitCode, checks, observations, gaps, timeline: monitorTimeline(checks) };
}

export async function replayMonitoring(path: string) {
  let data: unknown;
  try {
    const { snapshot, verify } = reportFiles(new AbortController().signal);
    const bytes = await snapshot(resolve(path), 16 * 1024 * 1024);
    await verify();
    // At most seven keys per event and sixteen per criterion.
    data = parseStrictJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes), 750000);
  } catch {
    throw Error('Expected one regular monitoring JSON file up to 16 MiB with unique keys');
  }
  return evaluateMonitoring(data);
}
