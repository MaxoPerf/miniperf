import {loadLoopFiles,type LoopFiles} from './data-loop.js';
import {tunnelNames} from './tunnels.js';
import {estimateRuntime,sharedBudget} from './decision-budget.js';
import {readSnapshot,type Pins} from './flow-storage.js';
import {parsePacing} from './pacing.js';
import {readFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {parseDocument} from 'yaml';
import {resolveFlows,type Resolution} from './flows.js';

export type Fields = Record<string,unknown>;
export function fields(value:unknown, where:string):Fields {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw Error(where+' must be a mapping');
  return value as Fields;
}
export function list(value:unknown, where:string):unknown[] {
  if (!Array.isArray(value)) throw Error(where+' must be a list');
  return value;
}
export function positive(value:unknown, where:string, max=Number.MAX_SAFE_INTEGER):number {
  if (!Number.isSafeInteger(value) || Number(value)<1 || Number(value)>max) throw Error(where+' must be between 1 and '+max);
  return Number(value);
}
export function only(value:Fields, allowed:string[], where:string) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw Error(where+': unsupported option '+key);
}
export interface Journey {
  loopFiles?:LoopFiles;
  name:string; executor:string; scenarioId?:string; flowPins:Pins; pageUses?:ReturnType<typeof resolveFlows>['pageUses']; otherFiles?:Set<string>; resolution:Resolution[]; flowHashes:Record<string,string>; scenario:Fields; steps:unknown[]; concurrency:number; pacing:ReturnType<typeof parsePacing>; browsers:string[];
}

export function readProject(file:string,selected?:string,browserOverride?:string[],temporary?:string[]) {
  return parseProject(readFileSync(file,'utf8'),file,selected,browserOverride,temporary);
}

export function parseProject(text:string,file:string,selected?:string,browserOverride?:string[],temporary?:string[],upstream:boolean|Pins=false) {
  const doc=parseDocument(text,{prettyErrors:false});
  const dependencies=new Map<string,string>();
  const issue=doc.errors[0]??doc.warnings[0];
  if(issue) throw Error(file+' at offset '+issue.pos[0]+': '+issue.code);
  const project=fields(doc.toJS({maxAliasCount:50}),'project');
  only(project,['variablesLifetime','workspace','version','name','execution','scenarios','ai','headers','profiles','config','variables','datasets','tools','mcp','hooks','browser','directives','instructions','pages'],'project');
  if (project.version!==undefined && project.version!==1) throw Error('Unsupported journey version');
  const root=dirname(file);
  const workspace=fields(project.workspace??{},'workspace');
  only(workspace,['ai','directives','instructions'],'workspace');
  function layer(config:Fields){
    const ai=fields(config.ai??{},'ai');
    return {mode:ai.mode as string|undefined,instructions:config.instructions as string[]|undefined,
      directives:config.directives as string[]|undefined};
  }
  const scenarios=fields(project.scenarios,'scenarios');
  const plans:Journey[]=[];
  const cache={files:new Map(),remaining:16*1024*1024};
  const execution=project.execution??Object.keys(scenarios).map(scenario=>({scenario}));
  for(const entry of list(execution,'execution')) {
    const row=fields(entry,'execution entry');
    only(row,['scenario','concurrency','iterations','ramp-up','hold-for','duration','arrivalRate','executor','driver'],'execution');
    const name=row.scenario;
    if(typeof name!=='string'||!name.trim()||!Object.hasOwn(scenarios,name)) throw Error('Unknown or empty scenario');
    if(selected!==undefined && selected!==name) continue;
    if(row.executor!==undefined && (typeof row.executor!=='string'||!['browser','http','journey'].includes(row.executor))) throw Error('Use the native script entry point for external executors');
    if(row.driver!==undefined && !['playwright','native'].includes(String(row.driver))) throw Error('Unsupported journey driver');
    const scenario=fields(scenarios[name],name);
    only(scenario,['variablesLifetime','flowSnapshot','steps','headers','variables','browser','browsers','hooks','ai','directives','instructions'],name);
    for(const layer of [project,scenario]){
      if(layer.variablesLifetime!==undefined&&layer.variablesLifetime!=='iteration'&&layer.variablesLifetime!=='virtualUser')
        throw Error('variablesLifetime must be iteration or virtualUser');
    }
    const snapshot=typeof upstream==='object'?{pins:upstream,hashes:{}}:
      !upstream&&scenario.flowSnapshot!==undefined?readSnapshot(root,scenario.flowSnapshot):undefined;
    const {steps,pins,resolution,pageUses,otherFiles}=resolveFlows(list(scenario.steps,name+'.steps'),root,{
      pins:snapshot?.pins,frozen:!!snapshot,...layer(project),workspace:layer(workspace),scenario:layer(scenario),temporary,
      pages:project.pages as Record<string,string>|undefined
    });
    if(snapshot&&Object.keys(pins).length!==Object.keys(snapshot.pins).length)
      throw Error('Flow snapshot has unused references. Review and refresh this scenario.');
    const flowHashes=snapshot?.hashes??Object.fromEntries(Object.entries(pins).map(([key,pin])=>[key,pin.sha256]));
    for(const [path,digest] of Object.entries(flowHashes)){
      if(dependencies.has(path)&&dependencies.get(path)!==digest) throw Error('Dependency changed during planning');
      dependencies.set(path,digest);
    }
    const target=scenario.browser??project.browser??'chrome';
    const browsers=browserOverride??list(scenario.browsers??[typeof target==='string'?target:fields(target,'browser').name??'chrome'],name+'.browsers');
    if(!browsers.length||browsers.some(v=>typeof v!=='string'||!v.trim())||new Set(browsers).size!==browsers.length) throw Error(name+': expected distinct browser names');
    plans.push({loopFiles:loadLoopFiles(root,steps,cache),name,executor:row.executor??'journey',flowPins:pins,pageUses,otherFiles,resolution,flowHashes,scenario,steps,browsers:browsers as string[],concurrency:positive(row.concurrency??1,'concurrency',10000),pacing:parsePacing(row)});
  }
  if(!plans.length) throw Error('No matching execution');
  return {project,root,plans,file,dependencies};
}
export type Project=ReturnType<typeof readProject>;

export function countSteps(steps:unknown[]):number {
  return steps.reduce<number>((total,step)=>{
    const row=fields(step,'step');
    if(row.if!==undefined) return total+countSteps(list(row.then,'then'))+countSteps(list(row.else??[],'else'));
    if(row.transaction!==undefined||row.repeat!==undefined||row['for-each']!==undefined) return total+countSteps(list(row.steps??row.do,'steps'));
    return total+1;
  },0);
}

export function explainProject(bundle:Project,showGuidance=false,profile?:string){
  const summaries=summarizeProject(bundle);
  const estimates=bundle.plans.map(estimateRuntime);
  const runBudget=sharedBudget(estimates);
  return summaries.map((summary,index)=>({...summary,
    ...(bundle.plans[index].scenario.flowSnapshot?{flowSnapshot:bundle.plans[index].scenario.flowSnapshot}:{}),
    pageUses:bundle.plans[index].pageUses??[],
    tunnels:tunnelNames(bundle,bundle.plans[index],profile),
    runtimeAI:{...estimates[index],runBudget},
    resolution:bundle.plans[index].resolution.map(({guidance,...item})=>({
      ...item,guidance:guidance.map(({text,...origin})=>showGuidance?{...origin,text}:origin)
    }))
  }));
}

export function summarizeProject(bundle:Project) {
  return bundle.plans.map(({name,browsers,concurrency,pacing,steps})=>({name,browsers,concurrency,...pacing,steps:countSteps(steps)}));
}
