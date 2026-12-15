import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunPlan } from './plan.js';
import type { GapReason, MonitoringSample } from './services/monitoring.js';
import { workloadService } from './workload-keys.js';
import { evaluateMonitoring } from './monitor-replay.js';
import { seriesSuffix } from './services/monitor-response.js';

type Event = { service: number } & (
  | { sample: MonitoringSample }
  | { gap: { source: string; metric: string; reason?: GapReason } }
);
const limit = 16 * 1024 * 1024;

// Store threshold inputs only. Never copy a service, endpoint, credential binding,
// command, query or extension payload into the recording.
export function monitorRecording(plan: RunPlan, directory: string) {
  const monitors = plan.services.filter((service) => service.module === 'monitoring');
  if (!monitors.some((service) => service.replay === true)) return;
  const services = monitors.map((service) => ({
    module: 'monitoring',
    criteria: service.replay === true ? (workloadService(service).criteria ?? []) : [],
  }));
  const selected = services.map(({ criteria }) => {
    if (!Array.isArray(criteria)) throw Error('Expected monitor criteria');
    return new Set(criteria.map(({ source, metric }) => JSON.stringify([source, metric])));
  });
  if (!selected.some((keys) => keys.size)) throw Error('Monitor replay requires at least one criterion');
  // A failed poll reports the whole signal, so it also belongs to a criterion on one of its series.
  const gapped = selected.map(
    (keys) =>
      new Set(
        [...keys].flatMap((key) => {
          const [source, metric] = JSON.parse(key) as [string, string];
          return [key, JSON.stringify([source, String(metric).replace(seriesSuffix, '')])];
        }),
      ),
  );
  const events: Event[] = [];
  let bytes = Buffer.byteLength(JSON.stringify(services));
  let overflow = false;
  function record(event: Event) {
    if (overflow) return;
    const { source, metric } = 'gap' in event ? event.gap : event.sample;
    const rules = ('gap' in event ? gapped : selected)[event.service];
    if (![metric, metric.replace(seriesSuffix, '')].some((name) => rules?.has(JSON.stringify([source, name])))) return;
    bytes += 1 + Buffer.byteLength(JSON.stringify(event));
    if (bytes > limit || events.length >= 100000) {
      overflow = true;
      return;
    }
    events.push(event);
  }
  return {
    add(service: number, { source, metric, ts, value, unit }: MonitoringSample) {
      record({ service, sample: { source, metric, ts, value, unit } });
    },
    gap(service: number, source: string, metric: string, reason?: GapReason) {
      record({ service, gap: { source, metric, ...(reason && { reason }) } });
    },
    async save(endMs: number) {
      const data = { version: 1, endMs, services, events };
      const text = JSON.stringify(data) + '\n';
      if (overflow || Buffer.byteLength(text) > limit) throw Error('Monitor replay exceeds recording limits');
      // Ensure the exact serialized file can be evaluated, including after numeric conversion.
      evaluateMonitoring(JSON.parse(text));
      await writeFile(join(directory, 'monitor-replay.json'), text, { flag: 'wx', mode: 0o600 });
    },
  };
}
