import {readFile} from 'node:fs/promises';
import {parseScenarioManifest} from '../scenario-manifest.js';
import type {Project} from './project.js';

export interface Assignment {runId:string;runnerId:string;manifestPath:string}

function validate(assignment:Assignment) {
  const validId=(id:string)=>typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id);
  if(!validId(assignment.runId)||!validId(assignment.runnerId)||
    typeof assignment.manifestPath!=='string'||!assignment.manifestPath.trim())
    throw Error('Incomplete or invalid managed journey assignment');
}

export function assignmentFromEnv():Assignment|undefined {
  const {MAXOPERF_RUN_ID:runId,MAXOPERF_RUNNER_ID:runnerId,MAXOPERF_SCENARIO_MANIFEST:manifestPath}=process.env;
  if(runId===undefined&&runnerId===undefined&&manifestPath===undefined) return;
  const assignment={runId:runId??'',runnerId:runnerId??'',manifestPath:manifestPath??''};
  validate(assignment);
  return assignment;
}

// Bind to execution order, even when two executions reference the same scenario.
export async function bindAssignment({plans}:Project,input:Assignment) {
  const {runId,runnerId,manifestPath}=input;
  validate({runId,runnerId,manifestPath});
  const entries=parseScenarioManifest(await readFile(manifestPath,'utf8'));
  if(entries.length!==plans.length||entries.length>100)
    throw Error('Managed manifest must cover every execution with a two-digit artifact index');
  for(const entry of entries){
    const {executionIndex,scenarioId,scenarioRef,executor,artifactStem}=entry;
    const plan=plans[executionIndex];
    if(!plan||plan.name!==scenarioRef||plan.executor!==executor||
      !/^scn-[a-f0-9]{10}$/.test(scenarioId)||artifactStem!==String(executionIndex).padStart(2,'0')+'-'+scenarioId)
      throw Error('Managed manifest does not match journey execution '+executionIndex);
    plan.scenarioId=scenarioId;
  }
  return {runId,runnerId};
}
