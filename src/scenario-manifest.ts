import { readFile } from 'node:fs/promises';
import { isObject, mapping, type RunPlan } from './plan.js';

export interface ScenarioManifestEntry {
  scenarioId:string; scenarioRef:string; executor:string; executionIndex:number; artifactStem:string;
}
export function parseScenarioManifest(text:string):ScenarioManifestEntry[] {
  const manifest:unknown = JSON.parse(text);
  if (!isObject(manifest) || manifest.version !== 1 || !Array.isArray(manifest.scenarios)) throw new Error('Unsupported scenario manifest');
  const indices = new Set<number>(), ids = new Set<string>(), stems = new Set<string>();
  return manifest.scenarios.map(entry => {
    if (!isObject(entry)) throw new Error('Invalid scenario manifest entry');
    const {scenarioId,scenarioRef,executor,executionIndex,artifactStem} = entry;
    if (typeof executionIndex !== 'number' || !Number.isSafeInteger(executionIndex) || executionIndex < 0 ||
        typeof scenarioId !== 'string' || !scenarioId.trim() || typeof scenarioRef !== 'string' || !scenarioRef.trim() ||
        typeof executor !== 'string' || !executor.trim() || typeof artifactStem !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(artifactStem) ||
        indices.has(executionIndex) || ids.has(scenarioId) || stems.has(artifactStem)) throw new Error('Mismatched or ambiguous scenario manifest entry');
    indices.add(executionIndex); ids.add(scenarioId); stems.add(artifactStem);
    return {scenarioId,scenarioRef,executor,executionIndex,artifactStem};
  });
}
export async function bindScenarioManifest(plan: RunPlan, path: string): Promise<RunPlan> {
  const entries = parseScenarioManifest(await readFile(path,'utf8'));
  const bound = plan.executions.slice();
  for (const {executionIndex:index,scenarioId,scenarioRef,artifactStem,executor} of entries) {
    const execution = plan.executions[index];
    if (!execution || execution.executor !== executor) throw new Error('Mismatched or ambiguous scenario manifest entry');
    const env = mapping(execution.settings.env, 'execution.env');
    if ((env.MAXOPERF_SCENARIO_ID !== undefined && env.MAXOPERF_SCENARIO_ID !== scenarioId) ||
        (env.MAXOPERF_ARTIFACT_STEM !== undefined && env.MAXOPERF_ARTIFACT_STEM !== artifactStem)) throw new Error('Execution identity conflicts with the scenario manifest');
    bound[index] = {...execution, settings:{...execution.settings, 'scenario-id':scenarioId, 'scenario-ref':scenarioRef, artifactStem}};
  }
  if (entries.length !== bound.length) throw new Error('Scenario manifest does not cover every execution');
  return {...plan, executions:bound};
}
