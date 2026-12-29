import {combineResponseCodes} from './kpi-response-codes.js';
import {gaugeReadings, mergeGauges, type GaugeState} from './kpi-gauges.js';
/** The number of samples behind the average latency, when some samples have none: they failed without an answer.
 * A passed sample without a latency leaves the average unknown, and this unset. */
export const latencySamples = Symbol('samples with a latency');
/** Averages use seconds and sample-count weights. Latency weighs only the samples that have one.
 * Bytes are a sum over the same population. */
type Metrics = GaugeState & {
  [latencySamples]?: number;
  count: number | null;
  responseCodes: Record<string,number> | null;
  bytes: number | null;
  avgLatencySeconds: number | null;
  avgConnectSeconds: number | null;
};
export function combineNativeMetrics(parts: readonly Metrics[]) {
  const values = parts.filter((p) => p.count !== 0);
  const count = values.reduce((n, p) => n + (p.count ?? 0), 0);
  function total(field: 'bytes' | 'avgConnectSeconds') {
    if (!count || values.some((p) => p.count === null || p[field] === null)) return null;
    return values.reduce((n, p) => n + p[field]! * (field === 'bytes' ? 1 : p.count!), 0);
  }
  const connect = total('avgConnectSeconds');
  const weight = (p: Metrics) => p[latencySamples] ?? (p.avgLatencySeconds === null ? null : p.count!);
  const known = !!count && values.every((p) => p.count !== null && weight(p) !== null);
  const samples = known ? values.reduce((n, p) => n + weight(p)!, 0) : 0;
  const latency = values.reduce((n, p) => n + (p.avgLatencySeconds ?? 0) * (weight(p) ?? 0), 0);
  return {
    ...mergeGauges(parts),
    responseCodes: combineResponseCodes(values.map(part => part.count === null ? null : part.responseCodes)),
    bytes: total('bytes'),
    avgLatencySeconds: samples ? latency / samples : null,
    ...(known && samples < count && { [latencySamples]: samples }),
    avgConnectSeconds: connect === null ? null : connect / count,
  };
}
export function wireNativeMetrics(metrics: Omit<Metrics, 'count'> & {concurrency:number|null}, second?:number) {
  const readings=metrics[gaugeReadings];
  // A v1 partition reading belongs to its measured second. A moved reporting bucket can carry the aggregate gauge only.
  const inSecond=second===undefined || readings?.every(g=>Math.floor(g.timestamp_ms/1000)===second);
  return {
    ...(readings?.length && {...(inSecond && {concurrency_partitions:readings}),
      concurrency:metrics.concurrency, allThreads:metrics.concurrency, grpThreads:metrics.concurrency}),
    ...(metrics.responseCodes !== null && {response_code_counts:metrics.responseCodes}),
    ...(metrics.bytes !== null && { bytes: metrics.bytes }),
    ...(metrics.avgLatencySeconds !== null && { avg_lt: metrics.avgLatencySeconds, Latency: metrics.avgLatencySeconds * 1000,
      ...(metrics[latencySamples] !== undefined && { latency_count: metrics[latencySamples] }) }),
    ...(metrics.avgConnectSeconds !== null && { avg_ct: metrics.avgConnectSeconds, Connect: metrics.avgConnectSeconds * 1000 }),
  };
}
