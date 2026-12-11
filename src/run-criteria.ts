import type { UntimedKpiRow } from './untimed.js';
import { CriteriaEvaluator, type CriterionConfig, type CriteriaState } from './criteria.js';
import { ResultAggregator, type MeasuredObservation, type HistoricalErrorRow } from './results.js';
import type { HistoricalKpiRow } from './kpi-rows.js';
import { isObject, type RunPlan } from './plan.js';

export class CriteriaExit extends Error {
  constructor(readonly exitCode: 0 | 3, message: string) { super(message); }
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
class CriterionPopulation extends ResultAggregator {
  constructor(private readonly countedWithoutConnect: WeakSet<MeasuredObservation>) { super(); }
  protected override countUnmeasuredConnect(sample: MeasuredObservation): boolean {
    return this.countedWithoutConnect.has(sample);
  }
}

export class RunCriteria {
  private readonly countedWithoutConnect = new WeakSet<MeasuredObservation>();
  private readonly scopes: { id?:string; evaluator:CriteriaEvaluator; data: ResultAggregator }[] = [];
  constructor(plan:RunPlan, private readonly onStop: (verdict:CriteriaExit)=>void, percentiles?:readonly number[]) {
    const global = [...plan.services,...plan.reporting].filter(item=>item.module==='passfail').flatMap(item=>rules(item.criteria));
    if (global.length) this.scopes.push({evaluator:new CriteriaEvaluator(global,percentiles),data:new CriterionPopulation(this.countedWithoutConnect)});
    plan.executions.forEach((exec,index)=>{
      const scoped = [...rules(exec.settings.criteria),...rules(exec.scenario.criteria)];
      if (scoped.length) this.scopes.push({id:localScenarioId(exec.settings.scenario,exec.settings,index),evaluator:new CriteriaEvaluator(scoped,percentiles),data:new CriterionPopulation(this.countedWithoutConnect)});
    });
  }
  add(sample: MeasuredObservation, countWithoutConnect = false) {
    if (sample.sampleKind === 'transaction' && sample.executor === 'playwright' && sample.responseCode === undefined && 'verdictCode' in sample &&
        (sample.verdictCode === '200' || sample.verdictCode === '500')) {
      // The reference reader uses a verdict bucket only for KPI rules when there was no HTTP status.
      sample = {...sample, responseCode:sample.verdictCode};
    }
    if (countWithoutConnect) this.countedWithoutConnect.add(sample);
    for (const scope of this.scopes) {
      if ((scope.id && scope.id !== sample.scenarioId) || !scope.evaluator.usesTier(sample.sampleKind)) continue;
      if (sample.outcome === 'unclassified') scope.data.addHistorical(sample);
      else scope.data.add(sample);
    }
  }
  addHistoricalRows(rows: readonly HistoricalKpiRow[], errors: readonly HistoricalErrorRow[], sidecar: readonly UntimedKpiRow[] = []) {
    for (const scope of this.scopes) {
      const selected = (row: Pick<HistoricalKpiRow,'sample_kind'|'scenario_id'>) =>
        (!scope.id || row.scenario_id === scope.id) && scope.evaluator.usesTier(row.sample_kind ?? 'transaction');
      scope.data.addHistoricalRows(rows.filter(selected), errors.filter(selected));
      scope.data.addUntimedRows(sidecar.filter(selected));
    }
  }
  private verdict(state: CriteriaState): CriteriaExit {
    const message = state.triggered.map(rule=>rule.message || `${rule.subject} ${rule.condition} ${rule.threshold}`).join(', ');
    return new CriteriaExit(state.failed ? 3 : 0, message || 'Criterion triggered');
  }
  closeSecond(time:number) {
    for (const {evaluator,data} of this.scopes) {
      const state=evaluator.observeSecond(time,data);
      if (state.shouldStop) this.onStop(this.verdict(state));
    }
  }
  reports() { return this.scopes.flatMap(scope=>scope.evaluator.reports()); }
  finish() {
    for (const {evaluator,data} of this.scopes) {
      const state=evaluator.finish(data);
      if (state.failed) throw this.verdict(state);
    }
  }
}
