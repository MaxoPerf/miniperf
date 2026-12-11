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
