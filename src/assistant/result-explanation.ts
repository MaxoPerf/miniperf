import type {HistoricalSummary} from '../kpi-rows.js';
import type {ResultFilter,ResultSummary} from '../results.js';

type Summary = HistoricalSummary | ResultSummary;
type Population = {count:number|null; p95Ms:number|null};

function population(summary:Summary):Population {
  if ('selectionUnavailable' in summary && summary.selectionUnavailable) return {count:null,p95Ms:null};
  return {count:summary.count,p95Ms:summary.p95Ms};
}

/** Compare canonical histograms at the same scope. The returned fields contain only counts and milliseconds. */
export function explainResultScope(query:(filter:ResultFilter)=>Summary, filter:ResultFilter, summary=query(filter)) {
  const selected=population(summary);
  const scope=filter.outcome ?? 'all';
  const all=scope==='all' ? selected : population(query({...filter,outcome:'all'}));
  const passed=scope==='passed' ? selected : population(query({...filter,outcome:'passed'}));
  const classified='knownOutcomes' in summary ? summary.knownOutcomes : summary.outcomes;
  const failures=selected.count===null ? null : {
    assertion:classified.failed_assertion,
    errorCode:classified.failed_error_code,
    unclassified:summary.knownFailures-classified.failed_assertion-classified.failed_error_code,
  };
  return {selected,all,passed,failures,knownFailures:selected.count===null ? null : summary.knownFailures,
    unknownVerdicts:selected.count===null ? null : summary.unknownVerdicts,
    p95DifferenceMs:all.p95Ms===null || passed.p95Ms===null ? null : all.p95Ms-passed.p95Ms};
}

/** Cite a contributing histogram bin, never a reconstructed individual request. */
export function p95Evidence(query:(filter:ResultFilter)=>Summary, filter:ResultFilter, summary:Summary,
  rows:readonly {timestamp:number}[]) {
  const binMs = summary.p95Ms;
  if (binMs === null || !Number.isSafeInteger(binMs)) return null;
  const binCount = summary.rtHist?.[binMs];
  if (!binCount) return null;
  const seconds = [...new Set(rows.map(row => row.timestamp*1000))]
    .filter(ms => ms >= (filter.fromMs ?? 0) && ms < (filter.toMs ?? Infinity))
    .sort((a,b)=>a-b);
  if (!seconds.length || !Number.isSafeInteger(seconds.at(-1)!+1000)) return null;
  // Search prefixes through the same query so rollups, derived pass counts and
  // untimed sidecars share the original selection. Avoid a full scan per second.
  let low = 0, high = seconds.length-1;
  while (low < high) {
    const mid = Math.floor((low+high)/2);
    if (query({...filter,toMs:seconds[mid]+1000}).rtHist?.[binMs]) high = mid;
    else low = mid+1;
  }
  const fromMs = seconds[low], toMs = fromMs+1000;
  const matches = query({...filter,fromMs,toMs}).rtHist?.[binMs];
  return matches ? {binMs,binCount,firstWindow:{fromMs,toMs,binCount:matches}} : null;
}
