import {bindAssignment,type Assignment} from './managed.js';
import {liveDriver} from './live-compile.js';
import {createTools} from './tools.js';
import {dependencyHashes} from './dependencies.js';
import {resolve} from 'node:path';
import {beginCompilation,compileSteps,lockPath,type CompileOptions} from './compile.js';
import {executeProject} from './engine.js';
import {explainProject,readProject,summarizeProject,type Project} from './project.js';

type Selection={scenario?:string;browsers?:string[];directives?:string[]};
type Runtime=Parameters<typeof executeProject>[1];
type Settings=Selection & Pick<Runtime,'provider'|'signal'|'trustTools'|'secrets'|'env'> & {providerId?:string;frozen?:boolean};
type CompileSettings=Settings & {onQuestion?:import('./questions.js').QuestionHandler;live?:boolean;sharePage?:boolean;allowGenerated?:boolean;profile?:string} & Pick<CompileOptions,'step'|'until'|'changed'|'preview'|'onProgress'>;

type PlanOptions=Selection & {explain?:boolean;showGuidance?:boolean};
export function planJourney(path:string,options:PlanOptions & {explain:true}):ReturnType<typeof explainProject>;
export function planJourney(path:string,options?:PlanOptions):Array<ReturnType<typeof summarizeProject>[number] & Partial<Pick<ReturnType<typeof explainProject>[number],'resolution'>>>;
export function planJourney(path:string,options:PlanOptions={}) {
  if(options.showGuidance&&!options.explain) throw Error('Use --explain with --show-guidance');
  const bundle=readProject(resolve(path),options.scenario,options.browsers,options.directives);
  return options.explain?explainProject(bundle,options.showGuidance):summarizeProject(bundle);
}

async function prepare(bundle:Project,options:CompileSettings) {
  const {step,until,changed,preview,signal,providerId,frozen=false}=options;
  if((step!==undefined||until!==undefined)&&bundle.plans.length!==1) throw Error('Select one scenario with --scenario');
  if(options.onQuestion&&!options.live) throw Error('Compiler questions require live compilation');
  if(options.sharePage&&!options.live) throw Error('--share-page requires --live');
  if(options.live&&(preview||frozen)) throw Error('Live compilation cannot be combined with preview or frozen mode');
  const batch=beginCompilation(bundle.file);
  const generated:string[]=[];
  const snapshots=bundle.plans.map(plan=>dependencyHashes(bundle,plan));
  const live=options.live?liveDriver(bundle,options):undefined;
  const tools=options.trustTools&&options.provider&&!preview&&!frozen?createTools(bundle.project,bundle.root,signal):undefined;
  const sensitive=[...Object.values(options.secrets??{}),...Object.values(options.env??{})];
  try {
    for(const [index,plan] of bundle.plans.entries()) {
      signal.throwIfAborted();
      plan.steps=await compileSteps(plan.steps,{
        live,onProgress:options.onProgress,dependencyHashes:snapshots[index],file:bundle.file,scenario:plan.name,frozen,signal,step,until,changed,preview,
        provider:preview?undefined:options.provider?.compile,providerId,
        toolAccess:tools?names=>tools.aiAccess(names,{phase:'compile',scenario:plan.name},sensitive):undefined,
        onProviderActions:id=>generated.push(plan.name+'.'+id)
      },batch);
    }
  } finally {await Promise.all([live?.close(),tools?.close()]);}
  // Live compilation can already have side effects. Check again before publishing the lock.
  if((options.provider||live)&&!preview&&!frozen){
    const fresh=readProject(bundle.file,options.scenario,options.browsers,options.directives);
    for(const [index,plan] of fresh.plans.entries()){
      if(JSON.stringify(dependencyHashes(fresh,plan))!==JSON.stringify(snapshots[index]))
        throw Error('Dependencies changed during compilation. Review and recompile first.');
    }
  }
  signal.throwIfAborted();
  batch.commit();
  return generated;
}

export async function compileJourney(path:string,options:CompileSettings) {
  const bundle=readProject(resolve(path),options.scenario,options.browsers,options.directives);
  const generated=await prepare(bundle,options);
  const scenarios=summarizeProject(bundle);
  return {steps:scenarios.reduce((n,s)=>n+s.steps,0),scenarios,generated};
}

export async function runJourney(path:string,options:Settings & Runtime & {allowGenerated?:boolean;assignment?:Assignment}) {
  if(options.controls&&!options.assignment) throw Error('Journey controls require a managed assignment');
  if(options.assignment&&options.scenario!==undefined) throw Error('Managed runs require all assigned scenarios');
  const bundle=readProject(resolve(path),options.scenario,options.browsers,options.directives);
  const assignment=options.assignment?await bindAssignment(bundle,options.assignment):undefined;
  const {provider,providerId,signal,frozen}=options;
  const generated=await prepare(bundle,{provider,providerId,signal,frozen,scenario:options.scenario,browsers:options.browsers,directives:options.directives,trustTools:options.trustTools,secrets:options.secrets,env:options.env});
  if(generated.length&&!frozen&&!options.allowGenerated) {
    throw Error('Review generated actions in '+lockPath(bundle.file)+' for '+generated.join(', ')+'. Run with --frozen after review, or explicitly opt into --allow-generated.');
  }
  return executeProject(bundle,options,assignment);
}
