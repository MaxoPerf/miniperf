import type {ResultAggregator,ResultSummary} from '../results.js';

function average(summary:ResultSummary|undefined):string {
  return summary?.avgRtSeconds==null ? 'avg unavailable' : 'avg '+summary.avgRtSeconds.toFixed(3)+' s';
}

/** A read-only view over the same snapshots used by the terminal percentiles.
 * Never overwrite state buckets or infer a pass from missing outcome data. */
export function activity(aggregate:ResultAggregator,latest:number|undefined,current:ResultSummary|undefined,whole:ResultSummary){
  const vu=current && latest!==undefined ? aggregate.reportConcurrency(current,'',latest) : null;
  const users=vu==null ? 'VUs unavailable' : vu+' '+(vu===1?'VU':'VUs');
  const unknown=current?.unknownVerdicts ? ', '+current.unknownVerdicts+' unknown' : '';
  const recent=current?.selectionUnavailable ? 'unavailable' :
    users+', '+(current?.outcomes.passed??0)+' passed, '+(current?.knownFailures??0)+' failed'+unknown+', '+average(current);
  const failures=whole.unknownVerdicts ? 'failure rate unavailable' :
    (whole.count ? Math.floor(100*whole.knownFailures/whole.count) : 0)+'% failures';
  return {recent,total:whole.selectionUnavailable ? 'unavailable' : average(whole)+', '+failures};
}
