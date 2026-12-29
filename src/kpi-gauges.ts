/** A complete bucket retains one gauge observation from each producer: the highest reading of its newest second.
 * Event time, then sample order, resolves equal values, including observations in different labels. */
export interface GaugeReading {
  partition_id: string;
  runner_id?: string;
  timestamp_ms: number;
  sequence: number;
  value: number;
}
export const gaugeReadings = Symbol('concurrency partitions');
export interface GaugeState { [gaugeReadings]?: GaugeReading[] }
export const newerGauge = (next: GaugeReading, prior: GaugeReading) =>
  (Math.floor(next.timestamp_ms / 1000) - Math.floor(prior.timestamp_ms / 1000) || next.value - prior.value ||
    next.timestamp_ms - prior.timestamp_ms || next.sequence - prior.sequence) > 0;
const key = (reading: GaugeReading) => JSON.stringify([reading.runner_id ?? null, reading.partition_id]);

export function mergeGauges(parts: readonly (GaugeState & {count:number|null})[]) {
  const sources = parts.filter(part => part.count !== 0);
  if (!sources.length || sources.some(part => part.count === null || !part[gaugeReadings]?.length))
    return {concurrency:null, [gaugeReadings]:undefined};
  const latest = new Map<string,GaugeReading>();
  for (const part of sources) for (const reading of part[gaugeReadings]!) {
    const id = key(reading), prior = latest.get(id);
    if (prior && reading.timestamp_ms === prior.timestamp_ms && reading.sequence === prior.sequence && reading.value !== prior.value)
      throw Error('Conflicting concurrency readings from the same producer');
    if (!prior || newerGauge(reading, prior)) latest.set(id, reading);
  }
  const readings = [...latest].sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([,reading]) => reading);
  return {concurrency:readings.reduce((sum,reading) => sum + reading.value,0), [gaugeReadings]:readings};
}

export interface GaugeRow {
  count: number; timestamp: number; runner_id?: string;
  concurrency?: number|null; allThreads?: number|null; grpThreads?: number|null;
  concurrency_partitions?: GaugeReading[];
}
export function readGauges(row: GaugeRow): GaugeState {
  const readings = row.concurrency_partitions;
  if (readings === undefined) return {};
  if (!Array.isArray(readings) || !readings.length || readings.length > row.count) throw Error('Invalid concurrency partition count');
  const seen = new Set<string>();
  const resolved = readings.map(reading => {
    if (!reading || typeof reading.partition_id !== 'string' || !reading.partition_id ||
        (reading.runner_id !== undefined && (typeof reading.runner_id !== 'string' || !reading.runner_id)) ||
        !Number.isSafeInteger(reading.timestamp_ms) || Math.floor(reading.timestamp_ms / 1000) !== row.timestamp ||
        !Number.isSafeInteger(reading.sequence) || reading.sequence < 0 || !Number.isFinite(reading.value) || reading.value < 0)
      throw Error('Invalid concurrency partition reading');
    const result = reading.runner_id || !row.runner_id ? reading : {...reading,runner_id:row.runner_id};
    const id = key(result);
    if (seen.has(id)) throw Error('Duplicate concurrency partition');
    seen.add(id);
    return result;
  });
  const total = resolved.reduce((sum,reading) => sum + reading.value,0);
  for (const field of [row.concurrency,row.allThreads,row.grpThreads]) if (field != null && field !== total)
    throw Error('Concurrency facets disagree with their partitions');
  return {[gaugeReadings]:resolved};
}
