import {MonitorCriteria} from './monitor-criteria.js';
import type {MonitoringSample} from './services/monitoring.js';
import type {CriterionPosition} from './schemas/run-verdict.js';
import type { UntimedKpiRow } from './untimed.js';
import { CriteriaEvaluator, type CriterionConfig, type CriterionReport, type WrittenRule } from './criteria.js';
import { ResultAggregator, type MeasuredObservation, type HistoricalErrorRow } from './results.js';
import type { HistoricalKpiRow } from './kpi-rows.js';
import { isObject, type RunPlan } from './plan.js';
import {redactResultText} from './ldjson.js';
import {safe} from './terminal/chart.js';
import {criterionLines} from './journey/failures.js';
import {redact} from './result-profile.js';

export class CriteriaExit extends Error {
  constructor(readonly exitCode: 0 | 3, message: string, readonly position: CriterionPosition) { super(message); }
}
function rules(value: unknown): (string | CriterionConfig)[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TypeError('criteria must be a list');
  return value.map(entry => {
    if (typeof entry === 'string') return entry;
    if (isObject(entry) && typeof entry.subject === 'string') return entry as unknown as CriterionConfig;
    throw new TypeError('Each criterion must be a string or mapping with a subject');
  });
}
export function localScenarioId(name: unknown, spec: Record<string,unknown>, index: number): string {
  const id = spec['scenario-id'] ?? spec.scenarioId ?? (typeof name === 'string' ? name : undefined) ?? `execution-${index+1}`;
  if (typeof id !== 'string' || !id) throw new TypeError('Scenario ID must be a nonempty string');
  return id;
}
// Locust measures requests only. For a transaction rule, the default, each request is its own
// transaction. Without this `fail>0` passes a Locust run whose every assertion failed.
const locustTransactions = <T extends {executor?:string}>(items:readonly T[], isRequest:(item:T)=>boolean, asTransaction:(item:T)=>T) =>
  items.filter(item=>item.executor==='locust' && isRequest(item)).map(asTransaction);
class CriterionPopulation extends ResultAggregator {
  constructor(private readonly countedWithoutConnect: WeakSet<MeasuredObservation>) { super(); }
  protected override countUnmeasuredConnect(sample: MeasuredObservation): boolean {
    return this.countedWithoutConnect.has(sample);
  }
}

/** A label from a result file or a server, safe to print on one line. */
const printable=(label:string)=>{const text=safe(redactResultText(label));return text.length>200?text.slice(0,200)+'…':text;};

export class RunCriteria {
  private readonly monitors:MonitorCriteria;
  private stopVerdict?: CriteriaExit;
  /** Rules whose missing label fails the run, as `execution:rule`. */
  private readonly missingFails = new Set<string>();
  /** The run's ramp-up boundary, which closed seconds must not be folded across. */
  cumulativeStart?: () => number | undefined;
  private readonly countedWithoutConnect = new WeakSet<MeasuredObservation>();
  private readonly scopes: { id?:string; execution?:number; evaluator:CriteriaEvaluator; data: ResultAggregator; measured:Set<string>; unread:Set<string> }[] = [];
  // The third argument is unused: every rule computes the percentile it names.
  // A managed runner only warns for a missing label: one runner of several can miss it legitimately.
  constructor(plan:RunPlan, private readonly onStop: (verdict:CriteriaExit)=>void, _percentiles?:readonly number[], private readonly warning?:(message:string)=>void, private readonly managed=false) {
    const global = [...plan.services,...plan.reporting].filter(item=>item.module==='passfail').flatMap(item=>rules(item.criteria));
    this.monitors = new MonitorCriteria(plan.services,global.length,({rule,message})=>{
      if(this.stopVerdict) return;
      this.stopVerdict = new CriteriaExit(3,message,{rule});
      this.onStop(this.stopVerdict);
    },warning);
    if (global.length) this.scopes.push({evaluator:new CriteriaEvaluator(global),data:new CriterionPopulation(this.countedWithoutConnect),measured:new Set(),unread:new Set()});
    plan.executions.forEach((exec,index)=>{
      const scoped = [...rules(exec.settings.criteria),...rules(exec.scenario.criteria)];
      if (scoped.length) this.scopes.push({execution:index+1,id:localScenarioId(exec.settings.scenario,exec.settings,index),evaluator:new CriteriaEvaluator(scoped),data:new CriterionPopulation(this.countedWithoutConnect),measured:new Set(),unread:new Set()});
    });
  }
  addMonitoring(sample:MonitoringSample,service=0) { this.monitors.add(sample,service); }
  monitorReports() { return this.monitors.reports(); }
  monitoringGap(source:string,metric:string,service=0,reason?:string) { this.monitors.gap(source,metric,service,reason); }
  add(sample: MeasuredObservation, countWithoutConnect = false) {
    if (sample.sampleKind === 'transaction' && sample.executor === 'playwright' && sample.responseCode === undefined && 'verdictCode' in sample &&
        (sample.verdictCode === '200' || sample.verdictCode === '500')) {
      // The reference reader uses a verdict bucket only for KPI rules when there was no HTTP status.
      sample = {...sample, responseCode:sample.verdictCode};
    }
    if (countWithoutConnect) this.countedWithoutConnect.add(sample);
    for (const scope of this.scopes) {
      if (scope.id && scope.id !== sample.scenarioId) continue;
      const copies = scope.evaluator.usesTier('transaction')
        ? locustTransactions([sample], s=>s.sampleKind==='request', s=>({...s, sampleKind:'transaction' as const})) : [];
      for (const copy of copies) if (countWithoutConnect) this.countedWithoutConnect.add(copy);
      for (const view of [sample, ...copies]) {
        if (!scope.evaluator.usesTier(view.sampleKind)) { scope.unread.add(view.sampleKind); continue; }
        scope.measured.add(view.sampleKind);
        if (view.outcome === 'unclassified') scope.data.addHistorical(view);
        else scope.data.add(view);
      }
    }
  }
  addHistoricalRows(rows: readonly HistoricalKpiRow[], errors: readonly HistoricalErrorRow[], sidecar: readonly UntimedKpiRow[] = []) {
    for (const scope of this.scopes) {
      const selected = (row: Pick<HistoricalKpiRow,'sample_kind'|'scenario_id'>) => {
        if (scope.id && row.scenario_id !== scope.id) return false;
        const kind = row.sample_kind ?? 'transaction', used = scope.evaluator.usesTier(kind);
        (used ? scope.measured : scope.unread).add(kind);
        return used;
      };
      const withLocust = <T extends HistoricalKpiRow | HistoricalErrorRow | UntimedKpiRow>(items:readonly T[]):readonly T[] =>
        scope.evaluator.usesTier('transaction')
          ? [...items, ...locustTransactions<T>(items, row=>row.sample_kind==='request', row=>({...row, sample_kind:'transaction'}))] : items;
      scope.data.addHistoricalRows(withLocust(rows).filter(selected), withLocust(errors).filter(selected));
      scope.data.addUntimedRows(withLocust(sidecar).filter(selected));
    }
  }
  closeSecond(time:number) {
    for (const {execution,evaluator,data} of this.scopes) {
      evaluator.observeSecond(time,data);
      // Rules only read the second being closed; earlier ones are needed as totals.
      data.compactBefore(time+1000,this.cumulativeStart?.());
      if (this.stopVerdict) continue;
      const verdict = evaluator.firstVerdict(rule => rule.stop);
      if (verdict) {
        this.stopVerdict = new CriteriaExit(verdict.failed ? 3 : 0, verdict.message,{rule:verdict.rule,...(execution && {execution})});
        this.onStop(this.stopVerdict);
      }
    }
  }
  /** Rows of every scope, each with the position a verdict would name it by. */
  reports() {
    const rules = this.scopes.flatMap(({execution,evaluator})=>evaluator.reports().map((row,index)=>(
      {...row, position:{rule:index+1,...(execution && {execution})} as CriterionPosition,
        ...(this.missingFails.has(`${execution}:${index+1}`) && {missingFails:true as const})})));
    // One monitoring rule can report several series, so rows carry their rule number.
    const monitors = this.monitors.reports(true).map(({number,...row})=>(
      {...row, rule:row.name, actual:null, unit:'count' as CriterionReport['unit'], position:{rule:number!} as CriterionPosition}));
    return [...rules, ...monitors];
  }
  finish(cumulativeStartMs?:number,monitorEndMs?:number) {
    let failure = this.stopVerdict?.exitCode === 3 ? this.stopVerdict : undefined;
    for (const {execution,evaluator,data,measured,unread} of this.scopes) {
      evaluator.finish(data,cumulativeStartMs);
      // Distinguish an empty tier from a missing label. A final hits != rule can still require a count.
      for (const tier of ['transaction','request','step'] as const)
        if (evaluator.usesTier(tier) && !measured.has(tier) && unread.size)
          this.warning?.(`Criteria on the ${tier} tier had no data. This run measured only: ${[...unread].sort().join(', ')}. Set tier on the criterion.`);
      for (const {rule,text,seconds} of evaluator.unjudged())
        this.warning?.(`Criterion ${rule}${execution ? ` of execution ${execution}` : ''} (${text}) could not be judged${seconds}: the tool did not report this value for every sample.`);
      const verdict = evaluator.firstVerdict(rule => rule.fail && (!rule.timeframeSeconds || !rule.stop));
      if (verdict) failure ??= new CriteriaExit(3, verdict.message,{rule:verdict.rule,...(execution && {execution})});
      for (const {rule,criterion} of evaluator.missingLabels()) {
        const absent = `no ${criterion.tier} is named ${JSON.stringify(printable(criterion.label!))}`;
        if (criterion.optional) { this.warning?.(`Failure criterion ${rule} skipped: ${absent} (optional).`); continue; }
        const seen = [...data.groups({sampleKind:criterion.tier, fromMs:0}, sample=>sample.label || undefined).keys()].slice(0,5);
        const message = `Failure criterion ${rule} has no data: ${absent}. Seen: ${seen.map(printable).join(', ') || 'none'}. If the label may be absent, use the mapping form with optional: true.`;
        // After an early stop the run may simply not have reached the label yet.
        if (this.managed || this.stopVerdict || !criterion.fail) this.warning?.(message);
        else {
          this.missingFails.add(`${execution}:${rule}`);
          failure ??= new CriteriaExit(3, message,{rule,...(execution && {execution})});
        }
      }
    }
    const monitor = this.monitors.finish(monitorEndMs);
    if (monitor) failure ??= new CriteriaExit(3,monitor.message,{rule:monitor.rule});
    if (failure) throw failure;
  }
}

export interface CriterionResult {
  rule: number; execution?: number; label?: string; text: string; outcome: 'breached' | 'ok' | 'no-data' | 'skipped'; fail: boolean;
  actual: number | null; threshold: number; unit: 's' | '%' | 'bytes' | 'count'; written?: WrittenRule;
}
type ResultRow = Parameters<typeof criterionLines>[0][number] & { label?: string; threshold?: number; written?: WrittenRule; breach?: { threshold: number } };
const cut = (text: string) => [...redact(text)].slice(0, 200).join('');

/**
 * What every pass or fail rule decided. `finished` is false when the run ended before the rules were judged:
 * a rule that did not trigger is then `skipped`, never `ok`. A monitoring rule is listed once it has a limit to show.
 */
export function criteriaResults(rows: readonly ResultRow[], { journey = false, finished }: { journey?: boolean; finished: boolean }): CriterionResult[] {
  const out: CriterionResult[] = [];
  rows.forEach((row, index) => {
    const monitor = row.policy !== undefined;
    const threshold = monitor ? row.breach?.threshold : row.threshold;
    if (typeof threshold !== 'number' || !Number.isFinite(threshold)) return;
    const position = row.position ?? { rule: index + 1 };
    const [line] = criterionLines([{ ...row, position }], { journey: journey && !monitor });
    let outcome: CriterionResult['outcome'], failing = row.fail ?? row.policy !== 'warn';
    if (line!.status === 'failed' || line!.status === 'notice') { outcome = 'breached'; failing = line!.status === 'failed'; }
    else if (line!.status === 'ok') outcome = finished ? 'ok' : 'skipped';
    else outcome = row.skipped || !finished ? 'skipped' : 'no-data';
    if (!finished && !row.triggered) outcome = 'skipped';
    const written = row.written && Object.fromEntries(Object.entries(row.written).map(([key, value]) => [key, cut(value)])) as unknown as WrittenRule;
    out.push({ rule: position.rule, ...(position.execution && { execution: position.execution }),
      ...(row.label && { label: cut(row.label) }), text: cut(row.rule), outcome, fail: failing,
      actual: typeof row.actual === 'number' && Number.isFinite(row.actual) ? row.actual : null, threshold,
      unit: row.unit ?? 'count', ...(written && { written }) });
  });
  return out.slice(0, 1000);
}
