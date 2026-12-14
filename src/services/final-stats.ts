import {defaultPercentiles, histogramPercentiles, percentileKey} from '../consolidator-percentiles.js';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Reporter, SampleEvent } from '@maxoperf/miniperf-sdk';
import type { BuiltinOptions } from '../services.js';
import type { ResultAggregator, ResultSummary, SampleKind } from '../results.js';
import type { CloudFinalReport } from './hosted.js';
import { parseCsvRows } from '../csv.js';
import { shareableText } from '../artifacts.js';

export const xml = (value: unknown) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const hostedLevels = [0,50,90,95,99,100];
type Row = Pick<
  ResultSummary,
  | 'count'
  | 'knownFailures'
  | 'unknownVerdicts'
  | 'avgRtSeconds'
  | 'stddevRtMs'
  | 'avgLatencySeconds'
  | 'avgConnectSeconds'
  | 'bytes'
  | 'concurrency'
  | 'responseCodes'
> & {
  label: string;
  passed: number;
  messages: string[];
  percentiles: Record<number, number | null>;
};
interface Stats {
  summary?: Row;
  labels: Row[];
  duration: number | null;
  cloud?: CloudFinalReport;
  tier?: SampleKind;
}

function localRow(label: string, results: ResultAggregator, levels:readonly number[], sampleKind: SampleKind): Row {
  const data = results.snapshot({sampleKind, label:label || undefined});
  return {
    ...data,
    concurrency: sampleKind === 'transaction' ? results.reportConcurrency(data,label) : data.concurrency,
    label: sampleKind === 'transaction' ? label : shareableText(label),
    passed: data.outcomes.passed,
    messages: [...new Set(data.errors.map((e) => sampleKind === 'transaction' ? e.message : shareableText(e.message)))],
    percentiles: histogramPercentiles(data.rtHist,levels),
  };
}

function summaries(results: ResultAggregator, levels:readonly number[]): Stats {
  // Choose one population before ramp exclusions. Never substitute child
  // requests for transactions that were recorded but filtered out.
  let tier: SampleKind = 'transaction';
  let index = results.scopeIndex(tier);
  for (const fallback of ['request', 'step'] as const) {
    if (index.observedSeconds.length) break;
    tier = fallback;
    index = results.scopeIndex(tier);
  }
  const { scenarios, observedSeconds } = index;
  const labels = new Set<string>();
  for (const scenario of scenarios.values())
    for (const label of scenario.labels) {
      if (label && label !== 'COMBINED') labels.add(label);
    }
  const named = [...labels]
    .sort()
    .map((label) => localRow(label,results,levels,tier))
    .filter((row) => row.count);
  const duration = observedSeconds.length ? (observedSeconds.at(-1)! - observedSeconds[0]!) / 1000 : null;
  return { tier, summary: localRow('',results,levels,tier), labels: named, duration };
}
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const measured = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
const seconds = (v: unknown): number | null => (measured(v) === null ? null : Number(v) / 1000);

function cloudStats(cloud: CloudFinalReport): Stats {
  const stats: Stats = { labels: [], duration: null, cloud };
  const errors = new Map<string, Set<string>>();
  for (const group of Array.isArray(cloud.errors) ? cloud.errors : []) {
    if (!record(group) || typeof group._id !== 'string') continue;
    const messages = new Set<string>();
    for (const [field, key] of [
      ['errors', 'm'],
      ['assertions', 'failureMessage'],
    ] as const) {
      for (const e of Array.isArray(group[field]) ? group[field] : [])
        if (record(e) && typeof e[key] === 'string') messages.add(shareableText(e[key]));
    }
    errors.set(group._id, messages);
  }
  for (const data of Array.isArray(cloud.aggregate) ? cloud.aggregate : []) {
    if (!record(data) || typeof data.labelName !== 'string') continue;
    const count = measured(data.samples);
    if (count === null || !Number.isSafeInteger(count) || count === 0) continue;
    const failures = measured(data.errorsCount);
    if (failures !== null && (!Number.isSafeInteger(failures) || failures > count))
      throw new Error('Invalid cloud report failure count');
    const label = data.labelName;
    const row: Row = {
      label: shareableText(label),
      count,
      knownFailures: failures ?? 0,
      unknownVerdicts: failures === null ? count : 0,
      passed: failures === null ? 0 : count - failures,
      avgRtSeconds: seconds(data.avgResponseTime),
      stddevRtMs: measured(data.stDev),
      avgLatencySeconds: seconds(data.avgLatency),
      avgConnectSeconds: null,
      bytes: null,
      concurrency: null,
      responseCodes: null,
      messages: [...(errors.get(label) ?? [])],
      percentiles: {
        0: seconds(data.minResponseTime),
        50: seconds(data.medianResponseTime),
        90: seconds(data['90line']),
        95: seconds(data['95line']),
        99: seconds(data['99line']),
        100: seconds(data.maxResponseTime),
      },
    };
    if (label === 'ALL') stats.summary = { ...row, label: '' };
    else stats.labels.push(row);
  }
  stats.labels.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  return stats;
}

// Each value is a provider-produced table. The master dump protocol uses comma-separated cells.
function cloudCsv(tables: unknown): string {
  if (!record(tables)) throw new Error('Cloud CSV report has no tables');
  const output: string[] = [];
  for (const [name, text] of Object.entries(tables)) {
    if (typeof text !== 'string') throw new Error('Invalid cloud CSV table');
    const rows = parseCsvRows(text, true, 'cloud CSV table');
    if (!rows.length) continue;
    const headers = rows[0]!;
    output.push([shareableText(name), ...headers.map(() => '')].map(csvCell).join(','));
    for (const row of rows) if (!row[0]) row[0] = 'ALL';
    const all = rows.findIndex((row, index) => index > 0 && row[0] === 'ALL');
    if (all > 1) rows.splice(1, 0, rows.splice(all, 1)[0]!);
    for (const row of rows)
      output.push(
        row
          .map((cell, index) => csvCell(shareableText(cell, row === headers ? '' : headers[index])))
          .join(','),
      );
  }
  return output.length ? output.join('\r\n') + '\r\n' : '';
}

async function dumpStats(
  spec: Record<string, unknown>,
  options: BuiltinOptions,
  { summary, labels, duration, cloud }: Stats,
): Promise<void> {
  for (const key of ['dump-csv', 'dump-xml'])
    if (spec[key] !== undefined && typeof spec[key] !== 'string')
      throw new TypeError(`${key} must be a path`);
  if (!spec['dump-xml'] && !spec['dump-csv']) return;
  const levels = cloud ? hostedLevels : options.percentiles ?? defaultPercentiles;
  const rows = summary ? [summary, ...labels] : labels;
  const codes = [...new Set(rows.flatMap((r) => Object.keys(r.responseCodes ?? {})))].sort();
  const fields = [
    'label',
    'throughput',
    'succ',
    'fail',
    'avg_rt',
    'stdev_rt',
    'avg_lt',
    'avg_ct',
    'bytes',
    'concurrency',
    ...levels.map(p => 'perc_'+percentileKey(p)),
    ...codes.map((c) => `rc_${c}`),
  ];
  const values = rows.map(
    (r) =>
      ({
        label: r.label,
        throughput: r.count,
        succ: r.unknownVerdicts ? null : r.passed,
        fail: r.unknownVerdicts ? null : r.knownFailures,
        avg_rt: r.avgRtSeconds,
        stdev_rt: r.stddevRtMs === null ? null : r.stddevRtMs / 1000,
        avg_lt: r.avgLatencySeconds,
        avg_ct: r.avgConnectSeconds,
        bytes: r.bytes,
        concurrency: r.concurrency,
        ...Object.fromEntries(levels.map((p) => ['perc_' + percentileKey(p), r.percentiles[p]])),
        ...Object.fromEntries(codes.map((c) => [`rc_${c}`, r.responseCodes?.[c] ?? ''])),
      }) as Record<string, unknown>,
  );
  if (typeof spec['dump-csv'] === 'string' && spec['dump-csv']) {
    const format = (v: unknown) => (typeof v === 'number' && !Number.isInteger(v) ? v.toFixed(5) : v);
    await writeFile(
      resolve(options.projectDir, spec['dump-csv']),
      cloud
        ? cloudCsv(await cloud.csv(spec['dump-csv']))
        : [
            fields.join(','),
            ...values.map((row) => fields.map((k) => csvCell(format(row[k]))).join(',')),
          ].join('\n') + '\n',
    );
  }
  if (typeof spec['dump-xml'] === 'string' && spec['dump-xml']) {
    const reportUrl = cloud ? `<ReportURL>${xml(cloud.reportUrl)}</ReportURL>` : '';
    const groups = values
      .map(
        (row) =>
          `<Group label="${xml(row.label)}">${fields
            .filter((f) => f !== 'label' && row[f] !== null && row[f] !== undefined && row[f] !== '')
            .map((f) => {
              const val = xml(row[f]);
              const split = f.startsWith('perc_')
                ? ['perc', f.slice(5)]
                : f.startsWith('rc_')
                  ? ['rc', f.slice(3)]
                  : [f];
              const tag = split[0]!;
              const param = split[1] === undefined ? '' : ` param="${xml(split[1])}"`;
              return `<${tag} value="${val}"${param}><name>${xml(split.join('/'))}</name><value>${val}</value></${tag}>`;
            })
            .join('')}</Group>`,
      )
      .join('');
    await writeFile(
      resolve(options.projectDir, spec['dump-xml']),
      `<?xml version="1.0" encoding="UTF-8"?>\n<FinalStatus>${duration === null ? '' : `<TestDuration>${duration.toFixed(1)}</TestDuration>`}${reportUrl}${groups}</FinalStatus>\n`,
    );
  }
}
export function createFinalStats(spec: Record<string, unknown>, options: BuiltinOptions): Reporter {
  const failuresOnly = (spec['report-tests'] ?? 'failed') === 'failed';
  let total = 0;
  const cases: { name: string; status: string; message: string; trace: string }[] = [];
  return {
    onSample(event: SampleEvent) {
      if (!options.functionalMode || event.kind !== 'functional-case') return;
      if (
        typeof event.label !== 'string' ||
        typeof event.status !== 'string' ||
        !['passed', 'failed', 'skipped', 'broken', 'unknown'].includes(event.status)
      )
        throw new Error('Invalid functional case');
      total++;
      if (failuresOnly && event.status !== 'broken' && event.status !== 'failed') return;
      const name =
        typeof event.caseName === 'string'
          ? event.caseName
          : [event.scenarioRef, event.label].filter(Boolean).join('.');
      const message = typeof event.message === 'string' ? shareableText(event.message) : '';
      const trace =
        typeof event.stacktrace === 'string' && (failuresOnly || spec['print-stacktrace'] !== false)
          ? shareableText(event.stacktrace)
          : '';
      cases.push({ name, status: event.status.toUpperCase(), message, trace });
    },
    async flush() {
      if (options.terminationSignal?.aborted) return;
      if (spec['test-duration'] !== false && options.durationSeconds) {
        const elapsed = options.durationSeconds(),
          days = Math.floor(elapsed / 86400);
        const two = (value: number) => String(value).padStart(2, '0');
        const dayCount = days ? `${days} day${days === 1 ? '' : 's'}, ` : '';
        const clock = [
          Math.floor(elapsed / 3600) % 24,
          two(Math.floor(elapsed / 60) % 60),
          two(elapsed % 60),
        ].join(':');
        options.output(`Test duration: ${dayCount}${clock}`);
      }
      if (options.functionalMode) {
        if (!total) {
          options.output('No functional cases recorded');
          return;
        }
        options.output(`Total: ${total} test${total === 1 ? '' : 's'}`);
        for (const item of cases) {
          if (failuresOnly)
            (options.warning ?? options.output)(
              `Test ${item.name} failed: ${item.message}${item.trace ? '\n' + item.trace : ''}`,
            );
          else {
            options.output(`Test ${item.name} - ${item.status}`);
            if (item.trace) options.output('Stacktrace:\n' + item.trace);
          }
        }
        return;
      }
      const cloud = options.cloudReport?.();
      if (options.provisioning === 'cloud' && !cloud) {
        options.output('Cloud final report unavailable');
        return;
      }
      const stats = cloud ? cloudStats(cloud) : summaries(options.results,options.percentiles ?? defaultPercentiles);
      const { summary, labels } = stats;
      if (!cloud && !summary?.count) {
        options.output(stats.duration === null ? 'No samples recorded' : 'No samples matched the reporting window');
        return;
      }
      if (spec.summary !== false && summary?.count) {
        const tier = stats.tier && stats.tier !== 'transaction' ? ` (${stats.tier} tier)` : '';
        const rate = ((summary.knownFailures * 100) / summary.count).toFixed(2);
        options.output(
          summary.unknownVerdicts
            ? `Samples count: ${summary.count}, ${summary.knownFailures} known failures, ${summary.unknownVerdicts} verdict${summary.unknownVerdicts === 1 ? '' : 's'} unavailable${tier}`
            : `Samples count: ${summary.count}, ${rate}% failures${tier}`,
        );
      } else if (spec.summary !== false && cloud) options.output('Cloud total unavailable');
      if (spec.percentiles !== false && summary) {
        if (summary.avgRtSeconds !== null)
          options.output(`Average response time: ${summary.avgRtSeconds.toFixed(3)}s`);
        for (const p of cloud ? [95,99] : options.percentiles ?? defaultPercentiles) {
          const value = summary.percentiles[p];
          if (value != null) options.output(`Percentile ${p}%: ${value.toFixed(3)}s`);
        }
      }
      if (spec['summary-labels'] !== false && (labels.length || summary)) {
        options.output('Request label stats:\nlabel | status | succ | avg_rt | error');
        for (const row of cloud && summary ? [{ ...summary, label: 'ALL' }, ...labels] : labels) {
          const status = row.knownFailures ? 'FAIL' : row.unknownVerdicts ? 'UNKNOWN' : 'OK';
          const success = row.unknownVerdicts
            ? 'unavailable'
            : ((row.passed * 100) / row.count).toFixed(2) + '%';
          options.output(
            [
              row.label,
              status,
              success,
              row.avgRtSeconds?.toFixed(3) ?? 'unavailable',
              row.messages.join(', '),
            ].join(' | '),
          );
        }
      }
      if (spec['failed-labels'] === true) {
        for (const row of labels)
          if (row.knownFailures) {
            options.output(
              `${row.knownFailures} ${row.unknownVerdicts ? 'known ' : ''}failed samples: ${row.label}`,
            );
          }
      }
      await dumpStats(spec, options, stats);
    },
  };
}
