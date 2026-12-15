// Pure SLO evaluation. The benchmark script and the CI gate share it, and the
// unit test feeds it fixed rows, so a threshold change is one reviewed edit.
const limitNames=['minRateRatio','maxP95OverheadMs','maxP99OverheadMs','maxPeakRssMb',
  'maxHostCpuMsPer1kRequests','maxDroppedRequests','maxLeakedWorkers','maxFaultFalsePasses'];

export function limitsFor(slo,engine){
  const limits={...slo.limits,...slo.engines?.[engine]};
  for(const name of limitNames)
    if(typeof limits[name]!=='number'||!Number.isFinite(limits[name])||limits[name]<0)
      throw Error('SLO is missing a numeric '+name);
  return limits;
}

/** Returns one message per violated SLO. An empty list means the gate passes. */
export function evaluateSlo(results,slo){
  if(results?.schemaVersion!==1||!Array.isArray(results.runs))throw Error('Not an API engine benchmark result');
  const violations=[];
  const engines=new Set(results.runs.map(run=>run.engine));
  if(!engines.size)violations.push('No engine was measured');
  for(const run of results.runs){
    const limits=limitsFor(slo,run.engine);
    const name=run.engine+' '+run.kind;
    const fail=text=>violations.push(name+': '+text);
    if(run.fault){
      if(run.falsePass)fail('a failed '+run.fault+' counted as a pass');
      if(run.leakedWorkers>limits.maxLeakedWorkers)fail(run.leakedWorkers+' leaked workers');
      continue;
    }
    if(run.droppedRequests>limits.maxDroppedRequests)fail(run.droppedRequests+' dropped requests');
    if(run.leakedWorkers>limits.maxLeakedWorkers)fail(run.leakedWorkers+' leaked workers');
    const ratio=run.sustainedRps/run.baseline.sustainedRps;
    if(!(ratio>=limits.minRateRatio))fail('rate '+ratio.toFixed(2)+' of baseline, below '+limits.minRateRatio);
    const p95=run.p95Ms-run.baseline.p95Ms,p99=run.p99Ms-run.baseline.p99Ms;
    if(p95>limits.maxP95OverheadMs)fail('p95 overhead '+p95.toFixed(1)+' ms exceeds '+limits.maxP95OverheadMs);
    if(p99>limits.maxP99OverheadMs)fail('p99 overhead '+p99.toFixed(1)+' ms exceeds '+limits.maxP99OverheadMs);
    if(run.peakRssBytes/1048576>limits.maxPeakRssMb)fail('peak memory '+Math.round(run.peakRssBytes/1048576)+' MB exceeds '+limits.maxPeakRssMb);
    // Startup dominates short runs, so only the sustained run is judged on CPU.
    if(run.kind==='sustained'&&run.hostCpuMsPer1kRequests>limits.maxHostCpuMsPer1kRequests)
      fail('host CPU '+Math.round(run.hostCpuMsPer1kRequests)+' ms per 1000 requests exceeds '+limits.maxHostCpuMsPer1kRequests);
  }
  return violations;
}
