import { readFile } from 'node:fs/promises';
import { isObject, mapping, type RunPlan } from './plan.js';

export async function bindScenarioManifest(plan: RunPlan, path: string): Promise<RunPlan> {
  const manifest: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (!isObject(manifest) || manifest.version !== 1 || !Array.isArray(manifest.scenarios)) throw new Error('Unsupported scenario manifest');
  const bound = plan.executions.slice();
  const indices = new Set<number>(), ids = new Set<string>(), stems = new Set<string>();
  for (const entry of manifest.scenarios) {
    if (!isObject(entry) || typeof entry.executionIndex !== 'number' || !Number.isSafeInteger(entry.executionIndex)) throw new Error('Invalid execution index in scenario manifest');
    const index = entry.executionIndex, execution = plan.executions[index];
    const {scenarioId,scenarioRef,artifactStem} = entry;
    if (!execution || execution.executor !== entry.executor || typeof scenarioId !== 'string' || !scenarioId.trim() ||
        typeof scenarioRef !== 'string' || !scenarioRef.trim() || typeof artifactStem !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(artifactStem) ||
        indices.has(index) || ids.has(scenarioId) || stems.has(artifactStem)) throw new Error('Mismatched or ambiguous scenario manifest entry');
    const env = mapping(execution.settings.env, 'execution.env');
    if ((env.MAXOPERF_SCENARIO_ID !== undefined && env.MAXOPERF_SCENARIO_ID !== scenarioId) ||
        (env.MAXOPERF_ARTIFACT_STEM !== undefined && env.MAXOPERF_ARTIFACT_STEM !== artifactStem)) throw new Error('Execution identity conflicts with the scenario manifest');
    indices.add(index); ids.add(scenarioId); stems.add(artifactStem);
    bound[index] = {...execution, settings:{...execution.settings, 'scenario-id':scenarioId, 'scenario-ref':scenarioRef, artifactStem}};
  }
  if (indices.size !== bound.length) throw new Error('Scenario manifest does not cover every execution');
  return {...plan, executions:bound};
}
