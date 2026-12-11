/** Averages use seconds and sample-count weights. Bytes are a sum over the same population. */
type Metrics = {
  count: number | null;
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
    bytes: total('bytes'),
    avgLatencySeconds: latency === null ? null : latency / count,
    avgConnectSeconds: connect === null ? null : connect / count,
  };
}
export function wireNativeMetrics(metrics: Omit<Metrics, 'count'>) {
  return {
    ...(metrics.bytes !== null && { bytes: metrics.bytes }),
    ...(metrics.avgLatencySeconds !== null && { avg_lt: metrics.avgLatencySeconds }),
    ...(metrics.avgConnectSeconds !== null && { avg_ct: metrics.avgConnectSeconds }),
  };
}
