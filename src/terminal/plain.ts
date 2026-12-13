import {activity} from './activity.js';
import {displayNames} from '../display-names.js';
import type { ResultAggregator, SampleKind, SampleOutcome } from '../results.js';

type Population = SampleOutcome | 'all';
const printable = (text: string) => displayNames(text).replace(/[\x00-\x1f\x7f-\x9f]/g,' ');

function describe(stats: ReturnType<ResultAggregator['snapshot']>) {
  const available = (value: number | null, unit = '') =>
    stats.selectionUnavailable || value === null ? 'unavailable' : value + unit;
  return {
    count: available(stats.count),
    failures: 'known failures ' + available(stats.knownFailures),
    latency: `p95 ${available(stats.p95Ms, ' ms')}, p99 ${available(stats.p99Ms, ' ms')}`,
  };
}

export function plainSummary(aggregate: ResultAggregator, outcome: Population, tier: SampleKind = 'transaction', stats=aggregate.snapshot({outcome,sampleKind:tier})): string {
  const {count, failures, latency} = describe(stats);
  return `${outcome} ${tier}s ${count}, ${failures}, ${latency}`;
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
    return `${printable(scenario.scenarioRef ?? id)} (${executor}): ${count} ${tier}${count==='1'?'':'s'}, ${latency}, ${failures}`;
  });
}

/** Append status lines. Ordinary terminal signal handling stays in effect. */
export function attachPlainTerminal(aggregate: ResultAggregator, output: NodeJS.WriteStream = process.stdout, outcome:Population = 'all') {
  let nextUpdate = 0;
  let lastLine = '';
  let closed = false;
  function write(status: string) {
    if (closed) return;
    const whole=aggregate.snapshot({outcome});
    const line = `miniperf ${status}. ${plainSummary(aggregate,outcome,'transaction',whole)} | ${plainActivity(aggregate,outcome,whole)}`;
    if (line !== lastLine) output.write(line+'\n');
    lastLine = line;
  }
  return {
    refresh() {
      const now = Date.now();
      if (now < nextUpdate) return;
      nextUpdate = now + 5000;
      write('running');
    },
    finish(status: 'completed' | 'failed' | 'saved') {
      if (closed) return;
      write(status);
      for (const line of plainScenarios(aggregate,outcome)) output.write(line+'\n');
      closed = true;
    },
    dispose() { closed = true; },
  };
}
