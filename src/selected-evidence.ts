import { stableLabelCatalogId } from './error-identity.js';
import type { ResultAggregator, ResultFilter, SampleKind, SampleOutcome } from './results.js';
import type { ErrorBodyItem } from './schemas/index.js';

const failureOutcomes = ['failed_error_code','failed_assertion'] as const;
type FailureOutcome = typeof failureOutcomes[number];
export type InspectedEvidence = ErrorBodyItem & { evidence_match: 'error_group' | 'related_sample' };
interface FailureClass { outcome: FailureOutcome; groups: Set<string> }

function groupKey(code: string, message: string | null): string {
  return JSON.stringify([code,message]);
}

function failureClasses(aggregate: ResultAggregator, scope: ResultFilter): FailureClass[] {
  const all = aggregate.snapshot(scope);
  if (!all.count || all.selectionUnavailable || all.unclassified) return [];
  const classes: FailureClass[] = [];
  for (const outcome of failureOutcomes) {
    if (!all.outcomes[outcome]) continue;
    const cohort = aggregate.snapshot({...scope,outcome});
    if (cohort.selectionUnavailable) return [];
    classes.push({outcome,groups:new Set(cohort.errors.map(error => groupKey(error.code,error.message)))});
  }
  return classes;
}

/** Relate retained exchange roles to classified failures at their original tier, step and label. */
export function selectScopedEvidence(aggregate: ResultAggregator, items: readonly ErrorBodyItem[],
  tier: SampleKind, outcome: SampleOutcome | 'all', selectedScenario?: string): InspectedEvidence[] {
  if (outcome === 'passed' || !items.length) return [];
  const {scenarios} = aggregate.scopeIndex(tier);
  const populations = new Map<string,{catalogId:string; classes:FailureClass[]}>();
  const result: InspectedEvidence[] = [];
  for (const item of items) {
    if ((item.sample_kind ?? 'transaction') !== tier) continue;
    if (selectedScenario !== undefined && item.scenario_id !== selectedScenario) continue;
    const scenario = scenarios.get(item.scenario_id);
    const label = item.sample_label;
    if (!scenario || scenario.multipleExecutors || scenario.executor !== item.executor ||
        (scenario.scenarioRef ?? item.scenario_id) !== item.scenario_ref || !item.label_id ||
        !label || label === 'COMBINED' || !scenario.labels.has(label)) continue;

    // Legacy captures used the full transaction label. Typed captures identify an exact native step dimension.
    const stepLabel = item.sample_kind === undefined ? undefined : item.step_label ?? '';
    const identity = JSON.stringify([item.scenario_id,item.scenario_ref,item.executor,label,stepLabel]);
    let population = populations.get(identity);
    if (!population) {
      const classes = failureClasses(aggregate,{scenarioId:item.scenario_id,scenarioRef:scenario.scenarioRef,
        executor:item.executor,sampleKind:tier,stepLabel,label});
      population = {catalogId:stableLabelCatalogId(label),classes};
      populations.set(identity,population);
    }
    // Older writers can supply opaque IDs. A native catalog ID also identifies the label by its digest.
    if (/^lbl-[0-9a-f]{10}$/.test(item.label_id) && item.label_id !== population.catalogId) continue;
    const {classes} = population;
    const key = groupKey(item.response_code,item.response_message);
    const matching = classes.filter(failure => failure.groups.has(key));
    // A child exchange can carry a different response from its enclosing failed transaction.
    if (matching.length > 1) continue;
    const attributed = matching[0] ?? (classes.length === 1 ? classes[0] : undefined);
    if (attributed && (outcome === 'all' || outcome === attributed.outcome)) {
      result.push({...item,evidence_match:matching.length === 1 ? 'error_group' : 'related_sample'});
    }
  }
  return result;
}

export function selectTransactionEvidence(aggregate: ResultAggregator, items: readonly ErrorBodyItem[],
  outcome: SampleOutcome | 'all', selectedScenario?: string): InspectedEvidence[] {
  return selectScopedEvidence(aggregate, items, 'transaction', outcome, selectedScenario);
}
