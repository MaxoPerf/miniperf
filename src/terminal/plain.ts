import {activity} from './activity.js';
import {detectLook} from './chart.js';
import {runStream, runSummary, type ReportOptions, type ReportOutcome} from './report.js';
import type { ResultAggregator, SampleKind, SampleOutcome } from '../results.js';

type Population = SampleOutcome | 'all';
const printable = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f]/g,' ');

function describe(stats: ReturnType<ResultAggregator['snapshot']>) {
  const available = (value: number | null, unit = '') =>
    stats.selectionUnavailable || value === null ? 'unavailable' : value + unit;
  // Too few samples for a percentile to mean anything: show the average instead.
  const few = !stats.selectionUnavailable && stats.count !== null && stats.count < 20;
  return {
    count: available(stats.count),
    failures: 'known failures ' + available(stats.knownFailures),
    latency: few ? (stats.avgRtSeconds == null ? '' : `avg ${Math.round(stats.avgRtSeconds * 1000)} ms`) : `p95 ${available(stats.p95Ms, ' ms')}, p99 ${available(stats.p99Ms, ' ms')}`,
  };
}

export function plainSummary(aggregate: ResultAggregator, outcome: Population, tier: SampleKind = 'transaction', stats=aggregate.snapshot({outcome,sampleKind:tier})): string {
  const {count, failures, latency} = describe(stats);
  return `${outcome} ${tier}s ${count}, ${failures}` + (latency && ', ' + latency);
}

export function plainActivity(aggregate:ResultAggregator,outcome:Population,whole=aggregate.snapshot({outcome})):string {
  const {latestMs}=aggregate.transactionIndex(outcome);
  const current=latestMs===undefined ? undefined : aggregate.snapshot({outcome,fromMs:latestMs,toMs:latestMs+1000});
  const {recent,total}=activity(aggregate,latestMs,current,whole);
  return 'Latest second '+recent+' | All-run '+total;
}

export function plainScenarios(aggregate: ResultAggregator, outcome: Population, tier: SampleKind = 'transaction'): string[] {
  return [...aggregate.sampleIndex(tier,outcome).scenarios].sort(([a],[b]) => a.localeCompare(b)).map(([id,scenario]) => {
    const {count, failures, latency} = describe(aggregate.snapshot({scenarioId:id,outcome,sampleKind:tier}));
    const executor = scenario.multipleExecutors ? 'Multiple' : printable(scenario.executor);
    return `${printable(scenario.scenarioRef ?? id)} (${executor}): ${count} ${tier}${count==='1'?'':'s'}, ${latency && latency + ', '}${failures}`;
  });
}

/** Append measured rows, then the summary. Ordinary terminal signal handling stays in effect. */
export function attachPlainTerminal(aggregate: ResultAggregator, output: NodeJS.WriteStream = process.stdout, outcome:Population = 'all',
  report: Pick<ReportOptions,'title'|'meta'|'users'> & {directory?: string} = {}) {
  const {directory, ...described} = report;
  const options = {...described, filter:outcome, look:detectLook(output), columns:Math.max(60, Math.min(output.columns || 120, 120))};
  const stream = runStream(aggregate, text => { output.write(text); }, options);
  let nextUpdate = 0;
  let closed = false;
  return {
    interactive: false,
    hold: async () => {},
    refresh() {
      const now = Date.now();
      if (closed || now < nextUpdate) return;
      if (stream.row()) nextUpdate = now + 5000;
    },
    /** `before` goes between the last measured row and the summary. */
    finish(status: 'completed' | 'failed' | 'saved', result?: ReportOutcome & {exitCode?: number}, before = '') {
      if (closed) return;
      closed = true;
      stream.row();
      output.write(before + runSummary(aggregate, options, {outcome:result ?? {failed:status === 'failed'}, exitCode:result?.exitCode, directory}));
    },
    dispose() { closed = true; },
  };
}
