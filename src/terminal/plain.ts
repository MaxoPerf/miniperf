import {displayNames} from '../display-names.js';
import type { ResultAggregator, SampleKind, SampleOutcome } from '../results.js';

type Population = SampleOutcome | 'all';
const printable = (text: string) => displayNames(text).replace(/[\x00-\x1f\x7f-\x9f]/g,' ');

export function plainSummary(aggregate: ResultAggregator, outcome: Population, tier: SampleKind = 'transaction'): string {
  const result = aggregate.snapshot({outcome,sampleKind:tier});
  const count = result.selectionUnavailable ? 'unavailable' : String(result.count);
  const latency = result.p95Ms === null ? 'unavailable' : `${result.p95Ms} ms`;
  const failures = result.selectionUnavailable ? 'unavailable' : result.knownFailures;
  return `${outcome} ${tier}s ${count}, known failures ${failures}, p95 ${latency}`;
}

export function plainScenarios(aggregate: ResultAggregator, outcome: Population, tier: SampleKind = 'transaction'): string[] {
  return [...aggregate.sampleIndex(tier,outcome).scenarios].sort(([a],[b]) => a.localeCompare(b)).map(([id,scenario]) => {
    const stats = aggregate.snapshot({scenarioId:id,outcome,sampleKind:tier});
    const count = stats.selectionUnavailable ? 'unavailable' : String(stats.count);
    return `${printable(scenario.scenarioRef ?? id)} (${printable(scenario.executor)}): ${count} ${tier}s, p95 ${stats.p95Ms === null ? 'unavailable' : stats.p95Ms+' ms'}`;
  });
}

/** Append status lines. Ordinary terminal signal handling stays in effect. */
export function attachPlainTerminal(aggregate: ResultAggregator, output: NodeJS.WriteStream = process.stdout, outcome:Population = 'all') {
  let nextUpdate = 0;
  let lastLine = '';
  let closed = false;
  function write(status: string) {
    if (closed) return;
    const line = `miniperf ${status}. ${plainSummary(aggregate,outcome)}`;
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
