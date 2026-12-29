import {combineNativeMetrics, wireNativeMetrics} from './kpi-native-metrics.js';
import {transactionHistogramMedian} from './hdr.js';
import {summarizeKpiRows, type HistoricalKpiRow} from './kpi-rows.js';
import {expandOutcomeRows} from './outcome-segments.js';
import {isUntimedMarker, type UntimedKpiRow} from './untimed.js';
type Wire = Record<string,unknown>;
export type OutputRows = {kpis:Wire[]; errors:Wire[]; untimed:UntimedKpiRow[]};
const groupKey = (r:Wire) => JSON.stringify([r.timestamp,r.scenario_id,r.scenario_ref,r.executor,r.sample_kind ?? 'transaction',r.step_label || '']);
const classes = ['passed','failed_error_code','failed_assertion'] as const;
function grouped(rows:readonly Wire[], key:(r:Wire)=>string):Map<string,Wire[]> {
  const groups=new Map<string,Wire[]>();
  for (const r of rows) {const k=key(r), group=groups.get(k); if (group) group.push(r); else groups.set(k,[r]);}
  return groups;
}
const isAll = (r:Wire) => !r.outcome || r.outcome==='all';
/** Coalesce independent producers for a receiver with a single outer runner identity. */
function mergeMeasured(parts:Wire[][], label:string):Wire[] {
  const first=parts[0][0];
  const knownFields=new Set(['schema_version','source_kind','run_id','runner_id','timestamp','scenario_id','scenario_ref','executor',
    'sample_kind','step_label','label','outcome','count','rt_hist','sum_rt_ms','sumsq_rt_ms','min_rt_ms','max_rt_ms',
    'response_code_counts','concurrency_partitions','concurrency','allThreads','grpThreads','Latency','Connect','bytes','avg_ct','avg_lt','latency_count','throughput','elapsed','avg_rt','stdev_rt','succ','fail','maxoperf_ldjson_file']);
  if (parts.some(rows=>rows.some(row=>Object.keys(row).some(key=>!knownFields.has(key)))))
    throw Error('Cannot merge overlapping managed KPI rows with additional metrics of unknown aggregation semantics');
  const base={schema_version:1,source_kind:'kpi',timestamp:first.timestamp,scenario_id:first.scenario_id,
    scenario_ref:first.scenario_ref,executor:first.executor,sample_kind:first.sample_kind ?? 'transaction',
    step_label:first.step_label ?? '',label};
  if (parts.some(rows=>!rows.some(isAll))) throw Error('Cannot merge overlapping managed KPI segments without a blended denominator');
  const output:Wire[]=[];
  for (const outcome of ['all',...classes] as const) {
    const summaries=parts.map(rows=>summarizeKpiRows(rows as unknown as HistoricalKpiRow[],
      {label:String(rows[0].label),sampleKind:base.sample_kind as HistoricalKpiRow['sample_kind'],outcome}));
    if (summaries.some(s=>s.count===null)) continue;
    const measured=summaries.filter(s=>s.count);
    if (!measured.length) continue;
    if (measured.some(s=>!s.rtHist || s.minRtMs===null || s.maxRtMs===null || s.sumRtMs===null || s.sumsqRtMs===null)) {
      if (outcome==='all' || parts.some(rows=>rows.some(r=>r.outcome===outcome)))
        throw Error('Cannot merge overlapping managed KPI rows without complete measured histograms and moments');
      continue;
    }
    const hist:Record<string,number>={};
    for (const s of measured) for (const [ms,n] of Object.entries(s.rtHist!)) hist[ms]=(hist[ms]??0)+n;
    const count=measured.reduce((n,s)=>n+s.count!,0), sum=measured.reduce((n,s)=>n+s.sumRtMs!,0);
    const squares=measured.reduce((n,s)=>n+s.sumsqRtMs!,0);
    const row:Wire={...base,...wireNativeMetrics(combineNativeMetrics(measured)),outcome,count,elapsed:sum/count,rt_hist:hist,sum_rt_ms:sum,sumsq_rt_ms:squares,
      min_rt_ms:Math.min(...measured.map(s=>s.minRtMs!)),max_rt_ms:Math.max(...measured.map(s=>s.maxRtMs!))};
    if (outcome==='all') {
      const mean=sum/count;
      const variance=base.sample_kind==='transaction'
        ? Object.entries(hist).reduce((n,[v,w])=>n+w*(transactionHistogramMedian(Number(v))-mean)**2,0)/count
        : Math.max(0,squares/count-mean**2);
      Object.assign(row,{throughput:count,avg_rt:mean/1000,stdev_rt:Math.sqrt(variance)/1000});
      if (measured.every(s=>!s.unknownVerdicts)) Object.assign(row,{
        succ:measured.reduce((n,s)=>n+s.knownOutcomes.passed,0), fail:measured.reduce((n,s)=>n+s.knownFailures,0)});
    }
    output.push(row);
  }
  return output;
}
export function combineOutput(fresh:OutputRows, retained:OutputRows, runnerId:string|undefined, managed:boolean):OutputRows {
  if (!fresh.kpis.length && !managed) return retained;
  const merged:OutputRows={kpis:[],errors:[],untimed:[...fresh.untimed,...retained.untimed]};
  const previous=grouped(expandOutcomeRows(retained.kpis),groupKey);
  const localRows=(rows:Wire[])=>runnerId ? rows.map(row=>({...row,runner_id:runnerId})) : rows;
  const current=grouped(fresh.kpis,groupKey);
  // Error rows share the outer scenario scope across sample kinds.
  const errorScope=(row:Wire)=>JSON.stringify([row.timestamp,row.scenario_id,row.scenario_ref,row.executor]);
  const partitionedErrorScopes=new Set<string>();
  for (const key of new Set([...current.keys(),...previous.keys()])) {
    const old=previous.get(key) ?? [], newRows=current.get(key) ?? [];
    if (!old.length) {for (const row of newRows) merged.kpis.push(row);continue;}
    const byRunner=grouped(old,r=>String(r.runner_id ?? ''));
    // The old local sidecar keys omit runner id. A timed bucket and a timing-unavailable
    // marker in the same scope cannot be made disjoint by tagging one of them.
    if (!newRows.length && (!managed || byRunner.size===1)) {for (const row of old) merged.kpis.push(row);continue;}
    const newLabels=new Set(newRows.map(r=>r.label)), oldLabels=new Set(old.map(r=>r.label));
    if (newRows.some(r=>isUntimedMarker(r) && oldLabels.has(r.label)) || old.some(r=>isUntimedMarker(r) && newLabels.has(r.label)))
      throw Error('Overlapping timing-unavailable KPI scopes cannot preserve independent runner partitions in the v1 sidecar');
    if (!managed && runnerId && !byRunner.has(runnerId)) {
      partitionedErrorScopes.add(errorScope(newRows[0]));
      for (const row of localRows(newRows)) merged.kpis.push(row);
      for (const row of old) merged.kpis.push(row);
      if (newLabels.has('COMBINED')) for (const partition of byRunner.values()) {
        const labels=grouped(partition,r=>String(r.label));
        if (labels.has('COMBINED')) continue;
        if (labels.size===1) {
          for (const row of partition) merged.kpis.push({...row,label:'COMBINED'});
        } else {
          const identity={...(partition[0].runner_id !== undefined && {runner_id:partition[0].runner_id}),
            ...(partition[0].run_id !== undefined && {run_id:partition[0].run_id})};
          for (const row of mergeMeasured([...labels.values()],'COMBINED')) merged.kpis.push({...row,...identity});
        }
      }
      continue;
    }
    if (newRows.length && runnerId && byRunner.has(runnerId))
      throw Error('Overlapping KPI rows from the same runner cannot establish independent samples');
    const inputs=[...(newRows.length ? [newRows] : []),...byRunner.values()].map(rows=>grouped(rows,r=>String(r.label)));
    const labels=new Set(inputs.flatMap(table=>[...table.keys()]));
    if (inputs.some(table=>table.has('COMBINED') && table.size===1) && inputs.some(table=>[...table.keys()].some(label=>label!=='COMBINED')))
      throw Error('A combined-only managed partition cannot be assigned to the named labels of another partition');
    for (const label of labels) {
      // A producer without an explicit rollup still contributes all of its named groups.
      const sets=inputs.flatMap(table=>table.has(label) ? [table.get(label)!] : label==='COMBINED' ? [...table.values()] : []);
      if (sets.length===1 && sets[0][0].label===label) merged.kpis.push(...sets[0]);
      else merged.kpis.push(...mergeMeasured(sets,label));
    }
  }
  const errorKey=(r:Wire)=>JSON.stringify([groupKey(r),r.label,r.errorType,r.responseCode,r.responseMessage]);
  const freshErrors=fresh.errors.map(row=>partitionedErrorScopes.has(errorScope(row))
    ? {...row,runner_id:runnerId} : row);
  const allErrors=[...freshErrors,...retained.errors];
  for (const group of grouped(allErrors,r=>JSON.stringify([managed ? null : r.runner_id,errorKey(r)])).values()) {
    if (group.length===1) merged.errors.push(group[0]);
    else {
      const count=group.reduce((n,r)=>n+Number(r.sample_count),0);
      merged.errors.push({...group[0],sample_count:count,fail:count,throughput:count});
    }
  }
  return merged;
}
