import {condition} from './conditions.js';
import {journeyCriteria,resolveCriteria,type RefusedRule} from './criteria.js';
import {nativeApiExecutors,type NativeApiExecutor} from '../portable-executors.js';
import {profileValues,reservedVariable,resolvedDuration} from './variables.js';
import {browserActions,browserSpecKeys,browserStepKeys,controlHandlers,sharedFields,type SharedAction} from './declarations.js';
import {commentProblems,describeProblem,explainCut,flowComments,locate,profileProblems,sorted,stepProblems,unknownKeys,type Problem} from './validate.js';
import {validateRetry} from './http.js';
import {expandShortForms,normalizeProjectKeys,projectBaseURL,withBaseURL} from './yaml-keys.js';
import {timingKeys} from './timing-keys.js';
import {checkGuidance,checkSourceActions} from './source-actions.js';
import {isObject} from '../plan.js';
import {BrowserSelectionError,validateBrowser} from './browser.js';
import {elementSelectors,loadLoopFiles,type LoopFiles} from './data-loop.js';
import {tunnelNames} from './tunnels.js';
import {estimateRuntime,estimateBillable,sharedBudget,excessDecisionPath,decisionsPerRun} from './decision-budget.js';
import {readSnapshot,type Pins} from './flow-storage.js';
import {parseOnFailure,parsePacing,parseThinkTime} from './pacing.js';
import {readMonitors} from './monitors.js';
import {projectSource} from './request-list.js';
import {readFileSync} from 'node:fs';
import {basename,dirname} from 'node:path';
import {isMap,isNode,isScalar,LineCounter,parseDocument,visit} from 'yaml';
import {resolveFlows,type Directive,type Resolution} from './flows.js';
import {localPredicate} from './predicate.js';
import {childSlots,controlMode,controlTree,isQuestion,askHint,preparedControl,projectedControl,type PlannedControl} from './control.js';
import {checkDriverScheduler,checkPluginUse,whereIs} from './engine-parts.js';
import {labelProblems,mentionedNames} from './labels.js';

export type Fields = Record<string,unknown>;
// An authored explanation of an invalid journey, safe to show to an assistant.
export class InvalidJourney extends Error {}
export function fields(value:unknown, where:string):Fields {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new InvalidJourney(where+' must be a mapping');
  return value as Fields;
}
export function list(value:unknown, where:string):unknown[] {
  if (!Array.isArray(value)) throw new InvalidJourney(where+' must be a list');
  return value;
}
export function positive(value:unknown, where:string, max=Number.MAX_SAFE_INTEGER):number {
  if (!Number.isSafeInteger(value) || Number(value)<1 || Number(value)>max) throw new InvalidJourney(where+' must be between 1 and '+max);
  return Number(value);
}
export function only(value:Fields, allowed:string[], where:string) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new InvalidJourney(where+': unsupported option '+key+'. Supported here: '+allowed.join(', '));
}
export function nativeApiEngines(){return nativeApiExecutors;}
export type NativeApiEngine=NativeApiExecutor;
export function isNativeApiEngine(value:unknown):value is NativeApiEngine {
  return nativeApiEngines().some(engine=>engine===value);
}
export type NativeBrowserDriver='playwright'|'selenium'|'k6-browser';
export function isBrowserDriver(value:unknown):value is NativeBrowserDriver{
  return value==='playwright'||value==='selenium'||value==='k6-browser';
}
export function supportsControlEvidence(browser:string){
  return ['chrome','chromium','edge','msedge'].includes(browser.toLowerCase());
}

export interface Journey {
  nativeHookBundle?:ReturnType<typeof import('./exchange.js').journeyBundle> & {restore:(root:string)=>Promise<unknown>};
  browserDriver?:NativeBrowserDriver;
  controls?:PlannedControl[];
  evidenceOrigins?:Map<string,string>;
  driver?:NativeApiEngine;
  loopFiles?:LoopFiles;
  sources?:ReturnType<typeof resolveFlows>['sources'];
  runtimeNodes?:Map<object,import('./runtime-step.js').RuntimeNode>;
  mixed?:'protocol'|'browser';
  /** After a failed transaction the user goes on with the next one. */
  onFailure?:'next-transaction';
  name:string; executor:string; scenarioId?:string; flowPins:Pins; pageUses?:ReturnType<typeof resolveFlows>['pageUses']; otherFiles?:Set<string>; resolution:Resolution[]; flowHashes:Record<string,string>; scenario:Fields; steps:unknown[]; concurrency:number; pacing:ReturnType<typeof parsePacing>; browsers:string[];
}

export class InvalidStepAction extends Error {
  readonly diagnostic;
  constructor(message:string,advice='Expected exactly one supported action per journey step.') {
    super(message);
    this.diagnostic={code:'invalid_step_action',message:advice};
  }
}

type ControlHandler=typeof controlHandlers[keyof typeof controlHandlers];
export type ActionKind=Exclude<ControlHandler,'flow'>|'browser'|'shared';
const handlers=new Map<string,ActionKind|'flow'>(Object.entries(controlHandlers));
for(const key of browserActions) handlers.set(key,'browser');
for(const key of Object.keys(sharedFields)) handlers.set(key,'shared');

const argumentless=new Set(['reload','back','forward','closeWindow','switchWindow','maximizeWindow','screenshot',
  'clearCookies','storeUrl','storeTitle']);

// Resolve both spellings of browser actions and reject ambiguous generated rows
// too. Source YAML gets the more detailed line/column diagnostics before expansion.
export function checkStepAction(step:Fields,scenario='journey'):ActionKind {
  let selected:ActionKind|undefined;
  const invalid=()=>new InvalidStepAction('Expected exactly one step action in '+scenario);
  for(const key of Object.keys(step)){
    const kind=handlers.get(key);
    if(!kind&&key!=='action') continue;
    if(selected||kind==='flow'||step[key]===undefined) throw invalid();
    if(key==='action'){
      if(typeof step.action!=='string'||handlers.get(step.action)!=='browser') throw invalid();
      selected='browser';
    }else selected=kind;
  }
  if(!selected) throw invalid();
  // Only these actions work without arguments. The others would fail when the run reaches them.
  const [empty]=Object.entries(step).find(([key,value])=>handlers.get(key)==='browser'&&!argumentless.has(key)&&
    isObject(value)&&!Object.keys(value).length)??[];
  if(empty) throw new InvalidStepAction(empty+' requires arguments in '+scenario,'Give '+empty+' its selector or value.');
  if(selected==='call'&&(typeof step.call!=='string'||!step.call.trim()))
    throw new InvalidStepAction('call requires a namespace.method in '+scenario,'Use a namespace.method string for call and put arguments under with.');
  return selected;
}

// A misspelt modifier on a known browser action must not be dropped silently.
// mode, ai_fallback and heal are written by compile from an ai step's resolved policy.
export function checkBrowserKeys(step:Fields,scenario='journey') {
  const shorthand=step.action===undefined;
  const allowed=[...browserStepKeys,...browserActions,...(shorthand?[]:browserSpecKeys)];
  for(const key of Object.keys(step))
    if(!allowed.includes(key)) throw new InvalidStepAction('Unsupported option '+key+' on browser step in '+scenario,
      'Remove '+key+' or fix its spelling. Supported here: '+allowed.filter(k=>!browserActions.includes(k as never)).join(', ')+'.');
  const action=shorthand?Object.keys(step).find(key=>browserActions.includes(key as never)):undefined;
  const inner=action?step[action]:undefined;
  if(inner&&typeof inner==='object'&&!Array.isArray(inner))
    for(const key of Object.keys(inner))
      if(!browserSpecKeys.includes(key)) throw new InvalidStepAction('Unsupported option '+key+' on '+action+' in '+scenario,
        'Remove '+key+' or fix its spelling. Supported here: '+browserSpecKeys.join(', ')+'.');
}

export function sharedAction(step:Fields) {
  return Object.keys(step).find((key):key is SharedAction=>Object.hasOwn(sharedFields,key));
}

export function requiresBrowser(step:Fields,kind:ActionKind):boolean {
  return kind==='browser'||kind==='ai'||kind==='loop'&&!!elementSelectors(step['for-each'])||
    (kind==='assert'&&isObject(step.assert)&&Object.hasOwn(step.assert,'css'))||
    (kind==='request'&&(!isObject(step.request)||Boolean(step.request.cookieTransfer)));
}

export function browserConfiguration(project:Fields,scenario:Fields) {
  function layer(value:unknown):Fields {
    return typeof value==='string'?{name:value}:fields(value??{},'browser');
  }
  const {name='chrome',...options}={...layer(project.browser),...layer(scenario.browser)};
  return {name,options};
}

// Resolve line numbers only on a failed check, from the exact source already read.
// The expanded path distinguishes repeated calls of the same authored step.
export function stepSources(plan:Pick<Journey,'name'|'sources'|'flowPins'>,file:string,project:string){
  const docs=new Map<string,{doc:ReturnType<typeof parseDocument>;lines:LineCounter}>();
  return (path:string):{file:string;path:string;line?:number;column?:number;sentence?:string}|undefined=>{
    const source=plan.sources?.[path];
    if(!source)return;
    const label=source.file||basename(file);
    if(!docs.has(source.file)){
      const lines=new LineCounter();
      const text=source.file?plan.flowPins[source.file].content:project;
      docs.set(source.file,{doc:parseDocument(text,{lineCounter:lines,prettyErrors:false}),lines});
    }
    const {doc,lines}=docs.get(source.file)!;
    const keys=source.path.match(/[\w-]+/g)??[];
    const step=doc.getIn(source.file?keys:['scenarios',plan.name,...keys],true);
    if(!isNode(step)||!step.range)return {file:label,path:source.path};
    const {line,col}=lines.linePos(step.range[0]);
    // A step in words, as the author wrote it.
    const written=step.toJSON(),words=typeof written==='string'?written:written?.ai?.instruction??written?.ai;
    return {file:label,path:source.path,line,column:col,...(typeof words==='string'&&{sentence:words})};
  };
}

export function stepLocations(plan:Pick<Journey,'name'|'sources'|'flowPins'>,file:string,project:string,paths:Set<string>){
  const locate=stepSources(plan,file,project),result=[];
  for(const path of paths){
    const found=locate(path);
    if(!found)continue;
    const location=plan.name+'.'+path+' ('+found.file+':'+found.path+')';
    result.push(found.line===undefined?location:location+' at '+found.file+':'+found.line+':'+found.column);
    if(result.length===16)break;
  }
  return result;
}

/** Users and duration that replace those of the one execution row. */
export interface LoadOverride {users?:number;durationMs?:number}

export function readProject(file:string,selected?:string,browserOverride?:string[],temporary?:string[],load?:LoadOverride) {
  return parseProject(projectSource(file),file,selected,browserOverride,temporary,false,load);
}

export function parseProject(text:string,file:string,selected?:string,browserOverride?:string[],temporary?:string[],upstream:boolean|Pins|((key:string)=>string|undefined)=false,load?:LoadOverride) {
  const lines=new LineCounter();
  const doc=parseDocument(text,{prettyErrors:false,lineCounter:lines});
  const dependencies=new Map<string,string>();
  const issue=doc.errors[0]??doc.warnings[0];
  if(issue){const {line,col}=lines.linePos(issue.pos[0]);throw Error(file+':'+line+':'+col+' '+issue.code);}
  const project=fields(normalizeProjectKeys(doc.toJS({maxAliasCount:50})),'project');
  expandShortForms(project);
  checkGuidance(doc,file,lines,doc.contents,'project','project');
  checkGuidance(doc,file,lines,doc.get('workspace',true),'project','project');
  const closed=(value:Fields,allowed:string[],where:string,at:(string|number)[])=>{
    if(Object.keys(value).some(key=>!allowed.includes(key)))throw unknownKeys(value,allowed,where,basename(file),key=>locate(doc,lines,[...at,key]));
  };
  // `x-` keys are the author's own notes, as in an OpenAPI or a Compose file.
  closed(Object.fromEntries(Object.entries(project).filter(([key])=>!key.startsWith('x-'))),['variablesLifetime','workspace','version','name','execution','scenarios','ai','headers','headerRules','profiles','config','variables','datasets','tools','mcp','hooks','browser','directives','instructions','pages','monitors','reporting','plugins','outputs','baseURL'],'project',[]);
  let criteria:ReturnType<typeof journeyCriteria>;
  try{criteria=journeyCriteria(project.reporting);}
  catch(error){
    const page=' See https://miniperf.io/library/docs-failure-criteria.html';
    const {refused}=error as {refused?:RefusedRule[]};
    if(!refused)throw Object.assign(error as Error,{message:(error as Error).message+page});
    const problems=refused.map((rule):Problem=>({...locate(doc,lines,rule.at),severity:'error',code:'invalid_criterion',message:rule.message+page}));
    throw Object.assign(new InvalidJourney(problems.map(problem=>describeProblem(problem,basename(file))).join('\n')),{problems});
  }
  if (project.version!==undefined && project.version!==1) throw new InvalidJourney('Unsupported journey version');
  const root=dirname(file);
  const addressed=<T>(apply:()=>T):T=>{
    try{return apply();}catch(error){throw new InvalidJourney((error as Error).message);}
  };
  const baseURL=addressed(()=>projectBaseURL(project.baseURL));
  const workspace=fields(project.workspace??{},'workspace');
  only(workspace,['ai','directives','instructions'],'workspace');
  function layer(config:Fields){
    const ai=fields(config.ai??{},'ai');
    return {mode:ai.mode as string|undefined,instructions:config.instructions as string[]|undefined,
      directives:config.directives as Directive[]|undefined};
  }
  const scenarios=fields(project.scenarios,'scenarios');
  const plans:Journey[]=[];
  const allocated=new Map<string,string[]>();
  const cache={files:new Map(),remaining:16*1024*1024};
  const problems:Problem[]=profileProblems(project,key=>locate(doc,lines,key));
  const execution=list(project.execution??Object.keys(scenarios).map(scenario=>({scenario})),'execution');
  if(load)overrideLoad(execution,scenarios,selected,load);
  try{for(const [index,entry] of execution.entries()) {
    const row=fields(entry,'execution entry');
    closed(row,['scenario','concurrency','iterations','duration',...timingKeys,'executor','driver','browser','scheduler'],'execution',['execution',index]);
    checkDriverScheduler(row,index,text,file);
    const name=row.scenario;
    if(typeof name!=='string'||!name.trim()||!Object.hasOwn(scenarios,name)) throw new InvalidJourney(typeof name==='string'&&name.trim()?`Unknown or empty scenario: execution uses '${name}', which isn't defined under scenarios`:'Unknown or empty scenario: an execution item names no scenario');
    const driver=isNativeApiEngine(row.driver)?row.driver:undefined;
    if(driver&&(row.executor!=='http'||execution.length!==1||Object.keys(scenarios).length!==1||
       row.duration!==undefined||timingKeys.some(key=>key!=='rampUp'&&key!=='ramp-up'&&key!=='onFailure'&&key!=='on-failure'&&Object.hasOwn(row,key))))
      throw new InvalidJourney('A native API driver requires one executor: http scenario with fixed iterations');
    if(selected!==undefined && selected!==name) continue;
    if(row.executor!==undefined && (typeof row.executor!=='string'||!['browser','http','journey'].includes(row.executor))) throw new InvalidJourney('Use the native script entry point for external executors');
    if(!driver&&row.driver!==undefined&&!isBrowserDriver(row.driver)&&row.driver!=='native')throw new InvalidJourney('Unsupported journey driver');
    const scenario=fields(scenarios[name],name);
    const load=mixedLoad(scenario.load,name);
    if(load?.duration!==undefined&&row.duration!==undefined)throw new InvalidJourney(name+': set the duration once, in load.duration or in execution');
    const onFailure=addressed(()=>parseOnFailure(row));
    const pacing=parsePacing(load?.duration!==undefined?{...row,duration:load.duration}:row);
    if(row.browser!==undefined&&!allocated.has(name))allocated.set(name,[]);
    if(row.browser!==undefined&&(browserOverride!==undefined||scenario.browsers!==undefined))
      throw new BrowserSelectionError('Choose execution.browser or a browser matrix. Remove scenario.browsers and --browsers to keep the row allocation.');
    if(row.browser!==undefined||browserOverride!==undefined||project.browser!==undefined||scenario.browser!==undefined||scenario.browsers!==undefined){
      if(driver)throw new InvalidJourney('Native API drivers cannot select a browser');
      if(pacing.rampWorkers!==undefined)throw new InvalidJourney('rampWorkers cannot select a browser');
    }
    checkSourceActions(doc,file,lines,name);
    problems.push(...commentProblems(doc,lines,text,file,name));
    closed(scenario,['variablesLifetime','flowSnapshot','steps','headers','headerRules','variables','browser','browsers','hooks','ai','directives','instructions','recordedResponses','thinkTime','think-time','load','runtimeAi','transport','requestHooks'],name,['scenarios',name]);
    parseThinkTime(scenario,name);
    for(const layer of [project,scenario]){
      for(const values of Object.values(fields(layer.headerRules??{},'headerRules')))fields(values,'headerRules entry');
      if(layer.variablesLifetime!==undefined&&layer.variablesLifetime!=='iteration'&&layer.variablesLifetime!=='virtualUser')
        throw new InvalidJourney('variablesLifetime must be iteration or virtualUser');
      // The run refuses these names, so the check says so before it starts.
      const declared=isObject(layer.variables)?Object.keys(layer.variables):[];
      for(const key of declared.filter(reservedVariable)){
        const at=layer===project?['variables',key]:['scenarios',String(name),'variables',key];
        problems.push({...locate(doc,lines,at),severity:'error',code:'reserved_variable',
          message:'"'+key+'" is a reserved name and cannot be a variable. Choose another name.'});
      }
    }
    const snapshot=typeof upstream==='object'?{pins:upstream,hashes:{}}:
      !upstream&&scenario.flowSnapshot!==undefined?readSnapshot(root,scenario.flowSnapshot):undefined;
    const {steps:expanded,pins,sources,resolution,pageUses,otherFiles}=resolveFlows(list(scenario.steps,name+'.steps'),root,{
      pins:snapshot?.pins,frozen:!!snapshot,read:typeof upstream==='function'?upstream:undefined,...layer(project),workspace:layer(workspace),scenario:layer(scenario),temporary,
      pages:project.pages as Record<string,string>|undefined,nativeRuntimeRequests:!!driver
    });
    // Applied to the expanded steps, so every reader of the plan sees the full address.
    const config=browserConfiguration(project,scenario);
    const steps=baseURL===undefined?expanded:addressed(()=>withBaseURL(expanded,baseURL,config.options.baseURL));
    const executor=String(row.executor??'journey');
    const evidenceOrigins=new Map<string,string>();
    const controls=controlTree(steps,executor,sources,(path,message)=>{
      const [where]=stepLocations({name,sources,flowPins:pins},file,text,new Set([path]));
      // The advice stays at the end, behind the position.
      const hint=message.endsWith(askHint)?askHint:'';
      throw new InvalidJourney(name+'.'+message.slice(0,message.length-hint.length)+(where?' ('+where+')':'')+hint);
    },evidenceOrigins,true);
    const invalid=(path:string,reason:string):never=>{
      const [where]=stepLocations({name,sources,flowPins:pins},file,text,new Set([path]));
      throw new InvalidJourney((where??name+'.'+path)+': '+reason);
    };
    if(driver&&!controls.length&&(row.rampUp!==undefined||row['ramp-up']!==undefined))
      throw new InvalidJourney('A native API driver requires fixed iterations without ramp-up unless the plan declares controls');
    const flowDocs=new Map<string,{doc:ReturnType<typeof parseDocument>;lines:LineCounter}>();
    const position=(path:string,keys:(string|number)[])=>{
      const source=sources?.[path];
      const at=[...(source?.path??path).match(/[\w-]+/g)??[],...keys];
      if(!source?.file)return locate(doc,lines,['scenarios',name,...at]);
      let flow=flowDocs.get(source.file);
      if(!flow){
        const counter=new LineCounter();
        flowDocs.set(source.file,flow={doc:parseDocument(pins[source.file].content,{lineCounter:counter,prettyErrors:false}),lines:counter});
      }
      return {...locate(flow.doc,flow.lines,at),file:source.file};
    };
    // A label may refer to data and to variables. What it refers to must exist before any traffic.
    let known:Set<string>|undefined;
    const datasets=new Set(Object.keys(isObject(project.datasets)?project.datasets:{}));
    countSteps(steps,(row,kind,path)=>{
      for(const {at,...problem} of stepProblems(row,kind))problems.push({...problem,...position(path,at)});
      const labelKey=kind==='transaction'?'transaction':row.label!==undefined?'label':'id';
      if(typeof row[labelKey]==='string'&&row[labelKey].includes('${'))
        for(const message of labelProblems(row[labelKey],known??=mentionedNames([project,scenario,steps]),datasets))
          problems.push({...position(path,[labelKey]),severity:'error',code:'invalid_label',message});
      if(kind==='branch'&&!isQuestion(row.if)||
          kind==='assert'&&!(isObject(row.assert)&&Object.hasOwn(row.assert,'css'))){
        const expression=kind==='branch'?row.if:row.assert;
        try {condition(expression);}
        catch(error){invalid(path,(error as Error).message+(typeof expression==='string'?'.'+askHint:''));}
      }
      if(pacing.rampWorkers!==undefined && kind!=='ai' && requiresBrowser(row,kind))
        throw new InvalidJourney('rampWorkers requires HTTP steps without browser actions or cookie transfer');
      if(kind==='request'&&isObject(row.request)){
        validateRetry(row.request);
        parseThinkTime(row.request,name+' request');
      }
    },name);
    if(snapshot&&Object.keys(pins).length!==Object.keys(snapshot.pins).length)
      throw new InvalidJourney('Flow snapshot has unused references. Review and refresh this scenario.');
    const flowHashes=snapshot?.hashes??Object.fromEntries(Object.entries(pins).map(([key,pin])=>[key,pin.sha256]));
    for(const [path,digest] of Object.entries(flowHashes)){
      if(dependencies.has(path)&&dependencies.get(path)!==digest) throw new InvalidJourney('Dependency changed during planning');
      dependencies.set(path,digest);
    }
    const browsers=browserOverride??list(scenario.browsers??[row.browser===undefined?config.name:row.browser],name+'.browsers');
    const channels=new Set<string>();
    for(const browser of browsers){
      if(typeof browser!=='string'||!browser.trim()) throw new BrowserSelectionError('Expected a non-empty browser name.');
      const {normalized}=validateBrowser(browser,config.options);
      if(controls.length&&executor!=='http'&&!supportsControlEvidence(normalized))
        invalid(controls[0].path,'AI controls require isolated browser evidence, unavailable for the selected browser');
      channels.add(normalized==='edge'?'msedge':normalized);
    }
    if(!channels.size||channels.size!==browsers.length) throw new BrowserSelectionError('Expected distinct browser names. Choose Edge or msedge once.');
    // Playwright was already accepted as the default for legacy journeys.
    const browserDriver=isBrowserDriver(row.driver)&&(controls.length||row.driver!=='playwright')?row.driver:undefined;
    if(browserDriver){
      // Say why plugins cannot run here before the driver rules call their keys unsupported.
      checkPluginUse({project,file,plans:[{name,executor,scenario,steps,sources,flowPins:pins,browserDriver} as Journey]},text);
      if(!controls.length||executor!=='browser'||execution.length!==1||Object.keys(scenarios).length!==1||
         browsers.length!==1||!['chrome','chromium'].includes(String(browsers[0]))||pacing.iterations===null)
        throw new InvalidJourney('A native browser control driver requires a single Chromium browser scenario with fixed iterations');
      only(row,['executor','driver','scenario','iterations','concurrency','browser'],'native browser execution');
      only(scenario,['steps','flowSnapshot'],'native browser scenario');
      only(project,['version','name','execution','scenarios'],'native browser project');
    }
    const base={...(onFailure&&{onFailure}),...(evidenceOrigins.size&&{evidenceOrigins}),...(browserDriver&&{browserDriver}),...(controls.length&&{controls}),...(driver&&{driver}),loopFiles:loadLoopFiles(root,steps,cache),name,executor:row.executor??'journey',flowPins:pins,sources,pageUses,otherFiles,resolution,flowHashes,scenario,steps,browsers:browsers as string[],concurrency:positive(row.concurrency??1,'concurrency',10000),pacing};
    // A load block splits one scenario into a protocol pool and a browser pool of one run.
    if(load){
      if(driver||row.executor==='http')throw new InvalidJourney(name+': load needs a journey execution, not a native API driver or executor: http');
      if(load.protocolVus)plans.push({...base,executor:'http',mixed:'protocol',concurrency:load.protocolVus});
      if(load.browserVus)plans.push({...base,mixed:'browser',concurrency:load.browserVus});
    }else plans.push(base);
  }}catch(error){throw explainCut(error,problems,file);}
  if(!plans.length) throw new InvalidJourney('No matching execution');
  checkControlBudget(plans,file,text);
  // One reviewed decision is shared by every row of a scenario. Pin its
  // ordered browser choices just like an authored matrix, without multiplying
  // user budgets or modifying the YAML used for export.
  if(allocated.size){
    for(const plan of plans)allocated.get(plan.name)?.push(...plan.browsers);
    for(const plan of plans){
      const browsers=allocated.get(plan.name);
      if(browsers)plan.scenario={...plan.scenario,browsers};
    }
  }
  checkPluginUse({project,plans,file},text);
  for(const plan of plans)checkPluginSteps({project,plans,file},plan,text);
  if(criteria.length&&plans.some(plan=>plan.driver)) throw Error('Journey criteria require the native journey executor');
  problems.push(...flowComments(plans));
  // A label or response code rule that can match nothing fails every run, so say it before traffic.
  if(criteria.length&&selected===undefined)for(const issue of resolveCriteria(criteria,plans).issues){
    const places=(project.reporting as {criteria:unknown[]}[]).flatMap((entry,i)=>entry.criteria.map((_,j)=>['reporting',i,'criteria',j]));
    let inside='';
    if(issue.label)visit(doc,{Pair(_,pair){
      if(!isScalar(pair.key)||pair.key.value!=='request'||!isMap(pair.value)||pair.value.get('label')!==issue.label)return;
      const written=pair.value.items.find(item=>isScalar(item.key)&&item.key.value==='label')!;
      inside=' '+basename(file)+':'+lines.linePos((written.key as {range:number[]}).range[0]!).line+' puts label "'+issue.label+'" inside request. Move it beside request.';
    }});
    problems.push({...locate(doc,lines,places[issue.index]!),severity:'error',code:'criterion_target',
      message:issue.message+inside+' See https://miniperf.io/library/docs-failure-criteria.html'});
  }
  return {project,root,plans,file,dependencies,problems:sorted(problems),...(criteria.length?{criteria}:{}),monitors:readMonitors(project.monitors,root)};
}
// Refusals that depend on the command line are reported here, before any row is planned.
function overrideLoad(execution:unknown[],scenarios:Fields,selected:string|undefined,{users,durationMs}:LoadOverride){
  const rows=execution.map(entry=>fields(entry,'execution entry')).filter(row=>selected===undefined||row.scenario===selected);
  if(rows.length>1)throw new InvalidJourney('--users and --duration need one execution row.');
  const [row]=rows;
  if(!row)return;
  const scenario=typeof row.scenario==='string'?scenarios[row.scenario]:undefined;
  if(row.driver!==undefined&&isNativeApiEngine(row.driver)||isObject(scenario)&&scenario.load!==undefined)
    throw new InvalidJourney('--users and --duration work only with a local journey that uses the built-in engine. Change the file instead.');
  if(users!==undefined)row.concurrency=users;
  if(durationMs===undefined)return;
  const rampMs=parsePacing({rampUp:row.rampUp??row['ramp-up']}).rampMs;
  if(durationMs<rampMs)throw new InvalidJourney('--duration must not be shorter than the ramp-up of '+rampMs/1000+'s.');
  // A duration ends the run by time: the iteration count and hold-for of the file no longer apply.
  delete row.iterations;delete row.holdFor;delete row['hold-for'];
  row.duration=durationMs+'ms';
}
function mixedLoad(value:unknown,where:string){
  if(value===undefined)return undefined;
  const load=fields(value,where+'.load');
  only(load,['protocolVus','browserVus','duration','regions'],where+'.load');
  const count=(key:string)=>{
    const n=load[key]??0;
    if(!Number.isSafeInteger(n)||Number(n)<0||Number(n)>10000)throw new InvalidJourney(where+'.load.'+key+' must be between 0 and 10000');
    return Number(n);
  };
  const protocolVus=count('protocolVus'),browserVus=count('browserVus');
  if(protocolVus+browserVus<1)throw new InvalidJourney(where+'.load needs protocolVus or browserVus above 0');
  if(load.regions!==undefined)throw new InvalidJourney(where+'.load.regions is not supported yet. Remove it; every pool runs where the run starts.');
  return {protocolVus,browserVus,...(load.duration!==undefined&&{duration:load.duration})};
}
export type Project=ReturnType<typeof readProject>;

export function checkControlBudget(plans:Journey[],file:string,source?:string){
  if(!plans.some(plan=>plan.controls?.length))return;
  let remaining=decisionsPerRun;
  for(const plan of plans){
    const {peakDemand}=estimateRuntime(plan);
    if(peakDemand===null||peakDemand>remaining){
      const path=excessDecisionPath(plan,remaining);
      const [where]=stepLocations(plan,file,source??readFileSync(file,'utf8'),new Set([path]));
      throw new InvalidJourney((where??plan.name+'.'+path)+': AI control demand is unknown or exceeds '+decisionsPerRun+' decisions');
    }
    remaining-=peakDemand;
  }
}

export function coordination(project:Project['project'],hasSharedAction:boolean){
  return hasSharedAction||Object.hasOwn(project.variables??{},'shared')?{coordination:'shared-v1' as const}:{};
}

export function countSteps(steps:unknown[],visit?:(row:Fields,kind:ActionKind,path:string)=>void,scenario='journey'):number {
  function count(items:unknown[],parent:string):number {
    return items.reduce<number>((total,step,index)=>{
      const path=parent+'['+index+']';
      const row=fields(step,'step');
      const kind=checkStepAction(row,scenario+'.'+path);
      visit?.(row,kind,path);
      if(kind==='branch'){list(row.then,'then');list(row.else??[],'else');}
      else if(kind==='transaction')list(row.steps,'steps');
      else if(kind==='loop')list(row.steps??row.do,'steps');
      else if(kind!=='choice')return total+1;
      return total+childSlots(row).reduce((sum,slot)=>sum+count(slot.steps,path+'.'+slot.key),0);
    },0);
  }
  return count(steps,'steps');
}

// Review the exact expanded row. Offline projections are never execution grants.
export function summarizeControls(plan:Journey,showGuidance=false){
  if(!plan.controls?.length)return [];
  const rows=new Map<string,Fields>();
  countSteps(plan.steps,(row,_,path)=>rows.set(path,row));
  return plan.controls.map(({question,refresh,guidance,mode,...control})=>{
    const row=rows.get(control.path)!;
    const prepared=preparedControl(row),binding=prepared??projectedControl(row);
    const predicate=binding?.predicate;
    const resolution=mode==='runtime'||binding?.mode==='runtime'?'runtime':
      prepared?'prepared':binding?'locked':'unresolved';
    return {...control,mode:'decide' as const,...((mode||binding&&(!prepared||binding.mode==='compiled'))&&{executionMode:controlMode(mode),resolution}),
      ...(showGuidance&&{question,...(guidance&&{guidance}),...(predicate&&{predicate})})};
  });
}

export function explainProject(bundle:Project,showGuidance=false,profile?:string){
  const summaries=summarizeProject(bundle);
  const estimates=bundle.plans.map(estimateBillable);
  const runBudget=sharedBudget(estimates);
  // Which layer supplied each config key. Values stay out, they can be private.
  const config=profileValues(bundle.project,profile).sources;
  return summaries.map((summary,index)=>({...summary,
    ...(Object.keys(config).length&&{config}),
    ...(bundle.plans[index].scenario.flowSnapshot?{flowSnapshot:bundle.plans[index].scenario.flowSnapshot}:{}),
    pageUses:bundle.plans[index].pageUses??[],
    tunnels:tunnelNames(bundle,bundle.plans[index],profile),
    runtimeAI:{...estimates[index],runBudget,...(bundle.plans[index].controls&&{
      capability:'aiControlV1' as const,
      controls:(showGuidance?summarizeControls(bundle.plans[index],true):summary.controls??[]).map((control,i)=>{
        const refresh=bundle.plans[index].controls![i].refresh;
        return {...control,...(refresh&&{refresh:{method:refresh.method}})};
      })
    })},
    resolution:bundle.plans[index].resolution.map(({guidance,...item})=>({
      ...item,guidance:guidance.map(({text,...origin})=>showGuidance?{...origin,text}:origin)
    }))
  }));
}

// Plugin step options, and plugin checks where no plugin can run.
function checkPluginSteps(bundle:Pick<Project,'project'|'plans'|'file'>,plan:Journey,text:string){
  countSteps(plan.steps,(row,_,path)=>{
    const at='scenarios.'+plan.name+'.'+path;
    if(row.plugin!==undefined){
      only(row,['id','label','plugin','with','save','sensitive','timeout','hooks'],at+' ('+whereIs(bundle,at,text)+')');
      if(typeof row.plugin!=='string')throw new InvalidJourney(at+' ('+whereIs(bundle,at,text)+'): plugin requires a PLUGIN_ID:NAME');
      if(row.timeout!==undefined&&!String(row.timeout).includes('${'))resolvedDuration(row.timeout,at+'.timeout');
    }
    for(const action of ['request','websocket','grpc']){
      const spec=row[action];
      if(!isObject(spec)||spec.judge===undefined)continue;
      const found=[spec.assert].flat().find(check=>isObject(check)&&check.plugin!==undefined) as Fields|undefined;
      if(found)throw new InvalidJourney('Plugin checks do not work on a judge step. Move '+found.plugin+
        ' to a request step ('+whereIs(bundle,at,text)+').');
    }
  },plan.name);
}

export function summarizeProject(bundle:Project) {
  const estimates=bundle.plans.map(estimateBillable);
  const runBudget=sharedBudget(estimates);
  return bundle.plans.map(({name,driver,browserDriver,browsers,concurrency,pacing,steps,controls},index)=>{
    let shared=false;
    const count=countSteps(steps,(_,kind)=>{shared ||= kind==='shared';});
    return {name,...(driver&&{driver}),...(browserDriver&&{browserDriver}),browsers,concurrency,...pacing,steps:count,...(controls?.length&&{controls:summarizeControls(bundle.plans[index]),runtimeAI:{...estimates[index],runBudget}}),...coordination(bundle.project,shared)};
  });
}
