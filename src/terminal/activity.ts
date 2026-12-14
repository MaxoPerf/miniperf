import type {ResultAggregator,ResultSummary} from '../results.js';

function average(summary:ResultSummary|undefined):string {
  return summary?.avgRtSeconds==null ? 'avg unavailable' : 'avg '+summary.avgRtSeconds.toFixed(3)+' s';
}

function failureRate({count,knownFailures,unknownVerdicts}:ResultSummary):string {
  if(unknownVerdicts)return 'failure rate unavailable';
  if(!knownFailures)return '0% failures';
  if(knownFailures===count)return '100% failures';
  // Reserve 0% and 100% for exact outcomes, even at very high volumes.
  const rate=100*knownFailures/count;
  const percent=rate<0.01 ? '<0.01' : rate>99.99 ? '>99.99' : Number(rate.toFixed(2));
  return percent+'% failures';
}

/** A read-only view over the same snapshots used by the terminal percentiles.
 * Never overwrite state buckets or infer a pass from missing outcome data. */
export function activity(aggregate:ResultAggregator,latest:number|undefined,current:ResultSummary|undefined,whole:ResultSummary){
  const vu=current && latest!==undefined ? aggregate.reportConcurrency(current,'',latest) : null;
  const users=vu==null ? 'VUs unavailable' : vu+' '+(vu===1?'VU':'VUs');
  const unknown=current?.unknownVerdicts ? ', '+current.unknownVerdicts+' unknown' : '';
  const recent=current?.selectionUnavailable ? 'unavailable' :
    users+', '+(current?.outcomes.passed??0)+' passed, '+(current?.knownFailures??0)+' failed'+unknown+', '+average(current);
  return {recent,total:whole.selectionUnavailable ? 'unavailable' : average(whole)+', '+failureRate(whole)};
}
