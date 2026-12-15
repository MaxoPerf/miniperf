import {combineResponseCodes} from './kpi-response-codes.js';
import {gaugeReadings, mergeGauges, type GaugeState} from './kpi-gauges.js';
/** Averages use seconds and sample-count weights. Bytes are a sum over the same population. */
type Metrics = GaugeState & {
  count: number | null;
  responseCodes: Record<string,number> | null;
  bytes: number | null;
  avgLatencySeconds: number | null;
  avgConnectSeconds: number | null;
};
export function combineNativeMetrics(parts: readonly Metrics[]) {
  const values = parts.filter((p) => p.count !== 0);
  const count = values.reduce((n, p) => n + (p.count ?? 0), 0);
  function total(field: 'bytes' | 'avgLatencySeconds' | 'avgConnectSeconds') {
    if (!count || values.some((p) => p.count === null || p[field] === null)) return null;
    return values.reduce((n, p) => n + p[field]! * (field === 'bytes' ? 1 : p.count!), 0);
  }
  const latency = total('avgLatencySeconds'),
    connect = total('avgConnectSeconds');
  return {
    ...mergeGauges(parts),
    responseCodes: combineResponseCodes(values.map(part => part.count === null ? null : part.responseCodes)),
    bytes: total('bytes'),
    avgLatencySeconds: latency === null ? null : latency / count,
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
    ...(metrics.avgLatencySeconds !== null && { avg_lt: metrics.avgLatencySeconds, Latency: metrics.avgLatencySeconds * 1000 }),
    ...(metrics.avgConnectSeconds !== null && { avg_ct: metrics.avgConnectSeconds, Connect: metrics.avgConnectSeconds * 1000 }),
  };
}
