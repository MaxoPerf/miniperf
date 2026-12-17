import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { ScenarioKpiUntimedV1_0_0 } from '../schemas/catalog.js';
import type { HistoricalKpiRow } from './kpi-rows.js';
import { inferVersion, validate } from './schemas/index.js';

export type UntimedKpiRow = ScenarioKpiUntimedV1_0_0;
type Dimension = Pick<HistoricalKpiRow, 'timestamp'|'scenario_id'|'scenario_ref'|'executor'|'label'|'sample_kind'|'step_label'>;
export interface UntimedMarker extends Dimension {
  timing_unavailable: true;
  outcome: 'all';
  throughput: number;
  succ?: number;
  fail?: number;
}
export function isUntimedMarker(row: object): row is UntimedMarker {
  return row !== null && typeof row === 'object' && 'timing_unavailable' in row && row.timing_unavailable === true;
}
export function populationKey(row: Dimension): string {
  return JSON.stringify([row.timestamp,row.scenario_id,row.scenario_ref,row.executor,row.label,row.sample_kind ?? 'transaction',row.step_label ?? '']);
}
export function sidecarPath(kpiPath: string): string {
  const match = /^maxoperf-kpis((?:\.\d+)?\.ldjson)$/.exec(basename(kpiPath));
  if (!match) throw new Error('Untimed sidecar required alongside its original maxoperf-kpis filename');
  return join(dirname(kpiPath), 'miniperf-untimed' + match[1]);
}
export function parseUntimedSidecar(text: string): UntimedKpiRow[] {
  if (text && !text.endsWith('\n')) throw new Error('Untimed sidecar has an incomplete final line');
  return text.split('\n').filter(Boolean).map((line, i) => {
    const row: unknown = JSON.parse(line);
    const problems = validate('scenario-kpi-untimed', inferVersion('scenario-kpi-untimed',row), row);
    if (problems.length) throw new Error(`Invalid untimed row at line ${i+1}: ${problems.join('; ')}`);
    return row as UntimedKpiRow;
  });
}
export async function readUntimedSidecar(kpiPath: string): Promise<UntimedKpiRow[]> {
  const path = sidecarPath(kpiPath);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
    if (error.code === 'ENOENT') throw new Error('Untimed sidecar required for timing-unavailable KPI counts');
    throw error;
  });
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 64*1024*1024) throw new Error('Untimed sidecar must be a regular file no larger than 64 MiB');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const {bytesRead} = await handle.read(bytes,offset,bytes.length-offset,offset);
      if (!bytesRead) throw new Error('Untimed sidecar changed while reading');
      offset += bytesRead;
    }
    return parseUntimedSidecar(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  } finally { await handle.close(); }
}
/** A marker and every outcome in its sidecar describe the same population. */
export function reconcileUntimed(kpis: readonly (HistoricalKpiRow|UntimedMarker)[], rows: readonly UntimedKpiRow[]): HistoricalKpiRow[] {
  const groups = new Map<string,UntimedKpiRow[]>();
  for (const row of rows) {
    const key = populationKey(row);
    const group = groups.get(key) ?? [];
    if (group.some(r => r.outcome === row.outcome)) throw new Error('Duplicate untimed result population');
    group.push(row);
    groups.set(key,group);
  }
  const timed: HistoricalKpiRow[] = [];
  for (const row of kpis) {
    if (!isUntimedMarker(row)) { timed.push(row); continue; }
    const key = populationKey(row);
    const group = groups.get(key);
    if (!group || !group.some(r => r.timed_count < r.count)) throw new Error('Untimed KPI marker lacks matching sidecar population');
    if (row.outcome !== 'all' || row.throughput !== group.reduce((n,r) => n+r.count,0)) throw new Error('Untimed KPI count does not match sidecar');
    const passed = group.filter(r => r.outcome === 'passed').reduce((n,r) => n+r.count,0);
    const failed = group.reduce((n,r) => n+(r.outcome === 'unclassified' ? r.known_failures : r.outcome === 'passed' ? 0 : r.count),0);
    const known = row.throughput === passed+failed;
    if (row.succ !== (known ? passed : undefined) || row.fail !== (known ? failed : undefined)) throw new Error('Untimed KPI outcomes do not match sidecar');
    groups.delete(key);
  }
  if (groups.size) throw new Error('Untimed sidecar populations lack matching KPI marker');
  const keys = new Set(rows.map(populationKey));
  if (timed.some(row => keys.has(populationKey(row)))) throw new Error('Overlapping KPI and untimed populations');
  return timed;
}
