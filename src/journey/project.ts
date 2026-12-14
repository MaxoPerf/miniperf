import {validateRetry} from './http.js';
import {normalizeProjectKeys} from './yaml-keys.js';
import {timingKeys} from './timing-keys.js';
import {checkGuidance,checkSourceActions} from './source-actions.js';
import {isObject} from '../plan.js';
import {BrowserSelectionError,isBrowserStep,validateBrowser} from './browser.js';
import {elementSelectors,loadLoopFiles,type LoopFiles} from './data-loop.js';
import {tunnelNames} from './tunnels.js';
import {estimateRuntime,sharedBudget} from './decision-budget.js';
import {readSnapshot,type Pins} from './flow-storage.js';
import {parsePacing} from './pacing.js';
import {readFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {LineCounter,parseDocument} from 'yaml';
import {resolveFlows,type Directive,type Resolution} from './flows.js';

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
export function nativeApiEngines(){return ['k6','jmeter','locust','gatling'] as const;}
export type NativeApiEngine=ReturnType<typeof nativeApiEngines>[number];
export function isNativeApiEngine(value:unknown):value is NativeApiEngine {
  return nativeApiEngines().some(engine=>engine===value);
}
export interface Journey {
  driver?:NativeApiEngine;
  loopFiles?:LoopFiles;
  sources?:ReturnType<typeof resolveFlows>['sources'];
  runtimeNodes?:Map<object,import('./runtime-step.js').RuntimeNode>;
  name:string; executor:string; scenarioId?:string; flowPins:Pins; pageUses?:ReturnType<typeof resolveFlows>['pageUses']; otherFiles?:Set<string>; resolution:Resolution[]; flowHashes:Record<string,string>; scenario:Fields; steps:unknown[]; concurrency:number; pacing:ReturnType<typeof parsePacing>; browsers:string[];
}

// Shared by doctor and the managed inspector. Some API steps need a browser
// even when the project has no navigation or interaction steps.
export function requiresBrowser(step:Fields):boolean {
  return isBrowserStep(step)||step.ai!==undefined||!!elementSelectors(step['for-each'])||
    (isObject(step.assert)&&Object.hasOwn(step.assert,'css'))||
    (step.request!==undefined&&(!isObject(step.request)||Boolean(step.request.cookieTransfer)));
}

export function browserConfiguration(project:Fields,scenario:Fields) {
  function layer(value:unknown):Fields {
    return typeof value==='string'?{name:value}:fields(value??{},'browser');
  }
  const {name='chrome',...options}={...layer(project.browser),...layer(scenario.browser)};
  return {name,options};
}

export function readProject(file:string,selected?:string,browserOverride?:string[],temporary?:string[]) {
  return parseProject(readFileSync(file,'utf8'),file,selected,browserOverride,temporary);
}

export function parseProject(text:string,file:string,selected?:string,browserOverride?:string[],temporary?:string[],upstream:boolean|Pins=false) {
  const lines=new LineCounter();
  const doc=parseDocument(text,{prettyErrors:false,lineCounter:lines});
  const dependencies=new Map<string,string>();
  const issue=doc.errors[0]??doc.warnings[0];
  if(issue){const {line,col}=lines.linePos(issue.pos[0]);throw Error(file+':'+line+':'+col+' '+issue.code);}
  const project=fields(normalizeProjectKeys(doc.toJS({maxAliasCount:50})),'project');
  checkGuidance(doc,file,lines,doc.contents,'project','project');
  checkGuidance(doc,file,lines,doc.get('workspace',true),'project','project');
  only(project,['variablesLifetime','workspace','version','name','execution','scenarios','ai','headers','profiles','config','variables','datasets','tools','mcp','hooks','browser','directives','instructions','pages'],'project');
  if (project.version!==undefined && project.version!==1) throw Error('Unsupported journey version');
  const root=dirname(file);
  const workspace=fields(project.workspace??{},'workspace');
  only(workspace,['ai','directives','instructions'],'workspace');
  function layer(config:Fields){
    const ai=fields(config.ai??{},'ai');
    return {mode:ai.mode as string|undefined,instructions:config.instructions as string[]|undefined,
      directives:config.directives as Directive[]|undefined};
  }
  const scenarios=fields(project.scenarios,'scenarios');
  const plans:Journey[]=[];
  const cache={files:new Map(),remaining:16*1024*1024};
  const execution=list(project.execution??Object.keys(scenarios).map(scenario=>({scenario})),'execution');
  for(const entry of execution) {
    const row=fields(entry,'execution entry');
    only(row,['scenario','concurrency','iterations','duration',...timingKeys,'executor','driver'],'execution');
    const name=row.scenario;
    if(typeof name!=='string'||!name.trim()||!Object.hasOwn(scenarios,name)) throw Error('Unknown or empty scenario');
    const driver=isNativeApiEngine(row.driver)?row.driver:undefined;
    if(driver&&(row.executor!=='http'||execution.length!==1||Object.keys(scenarios).length!==1||
       row.duration!==undefined||timingKeys.some(key=>Object.hasOwn(row,key))))
      throw Error('A native API driver requires one executor: http scenario with fixed iterations');
    if(selected!==undefined && selected!==name) continue;
    if(row.executor!==undefined && (typeof row.executor!=='string'||!['browser','http','journey'].includes(row.executor))) throw Error('Use the native script entry point for external executors');
    if(!driver&&row.driver!==undefined&&row.driver!=='playwright'&&row.driver!=='native')throw Error('Unsupported journey driver');
    const pacing=parsePacing(row);
    const scenario=fields(scenarios[name],name);
    if(browserOverride!==undefined||project.browser!==undefined||scenario.browser!==undefined||scenario.browsers!==undefined){
      if(driver)throw Error('Native API drivers cannot select a browser');
      if(pacing.rampWorkers!==undefined)throw Error('rampWorkers cannot select a browser');
    }
    checkSourceActions(doc,file,lines,name);
    only(scenario,['variablesLifetime','flowSnapshot','steps','headers','variables','browser','browsers','hooks','ai','directives','instructions'],name);
    for(const layer of [project,scenario]){
      if(layer.variablesLifetime!==undefined&&layer.variablesLifetime!=='iteration'&&layer.variablesLifetime!=='virtualUser')
        throw Error('variablesLifetime must be iteration or virtualUser');
    }
    const snapshot=typeof upstream==='object'?{pins:upstream,hashes:{}}:
      !upstream&&scenario.flowSnapshot!==undefined?readSnapshot(root,scenario.flowSnapshot):undefined;
    const {steps,pins,sources,resolution,pageUses,otherFiles}=resolveFlows(list(scenario.steps,name+'.steps'),root,{
      pins:snapshot?.pins,frozen:!!snapshot,...layer(project),workspace:layer(workspace),scenario:layer(scenario),temporary,
      pages:project.pages as Record<string,string>|undefined
    });
    countSteps(steps,row=>{
      if(pacing.rampWorkers!==undefined && row.ai===undefined && requiresBrowser(row))
        throw Error('rampWorkers requires HTTP steps without browser actions or cookie transfer');
      if(isObject(row.request))validateRetry(row.request);
    });
    if(snapshot&&Object.keys(pins).length!==Object.keys(snapshot.pins).length)
      throw Error('Flow snapshot has unused references. Review and refresh this scenario.');
    const flowHashes=snapshot?.hashes??Object.fromEntries(Object.entries(pins).map(([key,pin])=>[key,pin.sha256]));
    for(const [path,digest] of Object.entries(flowHashes)){
      if(dependencies.has(path)&&dependencies.get(path)!==digest) throw Error('Dependency changed during planning');
      dependencies.set(path,digest);
    }
    const config=browserConfiguration(project,scenario);
    const browsers=browserOverride??list(scenario.browsers??[config.name],name+'.browsers');
    const channels=new Set<string>();
    for(const browser of browsers){
      if(typeof browser!=='string'||!browser.trim()) throw new BrowserSelectionError('Expected a non-empty browser name.');
      const {normalized}=validateBrowser(browser,config.options);
      channels.add(normalized==='edge'?'msedge':normalized);
    }
    if(!channels.size||channels.size!==browsers.length) throw new BrowserSelectionError('Expected distinct browser names. Choose Edge or msedge once.');
    plans.push({...(driver&&{driver}),loopFiles:loadLoopFiles(root,steps,cache),name,executor:row.executor??'journey',flowPins:pins,sources,pageUses,otherFiles,resolution,flowHashes,scenario,steps,browsers:browsers as string[],concurrency:positive(row.concurrency??1,'concurrency',10000),pacing});
  }
  if(!plans.length) throw Error('No matching execution');
  return {project,root,plans,file,dependencies};
}
export type Project=ReturnType<typeof readProject>;

export const sharedFields:Record<string,string[]>={
  publish:['name','value'],await:['variable','timeout','timeoutMs'],
  increment:['name','by'],push:['queue','value'],pop:['queue','timeout','timeoutMs'],
  barrier:['name','count','timeout','timeoutMs']
};

export function coordination(project:Project['project'],hasSharedAction:boolean){
  return hasSharedAction||Object.hasOwn(project.variables??{},'shared')?{coordination:'shared-v1' as const}:{};
}

export function countSteps(steps:unknown[],visit?:(row:Fields)=>void):number {
  const count=(items:unknown[])=>countSteps(items,visit);
  return steps.reduce<number>((total,step)=>{
    const row=fields(step,'step');
    if(row.if!==undefined) return total+count(list(row.then,'then'))+count(list(row.else??[],'else'));
    if(row.transaction!==undefined||row.repeat!==undefined||row['for-each']!==undefined) return total+count(list(row.steps??row.do,'steps'));
    visit?.(row);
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
  return bundle.plans.map(({name,driver,browsers,concurrency,pacing,steps})=>{
    let shared=false;
    const count=countSteps(steps,row=>{shared ||= Object.keys(sharedFields).some(key=>Object.hasOwn(row,key));});
    return {name,...(driver&&{driver}),browsers,concurrency,...pacing,steps:count,...coordination(bundle.project,shared)};
  });
}
