import {describeOwners} from './owner-review.js';
import {fetch} from '../fetch.js';
import {runtimeRequestGrant} from './api-request-intent.js';
import {isDefaultPart,journeyParts} from './builtin-parts.js';
import {readFileSync} from 'node:fs';
import {childSlots,controlMode,controlTree,controlNode,controlInstruction,brokerControlNode,preparedControl,type PlannedControl} from './control.js';
import {checkControlGrant} from './broker.js';
import {browserControlProgram,executeBrowserControls} from './browser-control-host.js';
import {CriteriaEvaluator,parseCriterion} from '../criteria.js';
import {resolveCriteria,toleratedBy,withStops} from './criteria.js';
import {liveWindowMs,ResultAggregator,type SampleObservation} from '../results.js';
import {existsSync} from 'node:fs';
import {nativeProjection} from './native-projection.js';
import {apiIntentRequest} from './api-intent.js';
import {loadPlugins,runtimePluginCapabilities} from '../plugins.js';
import {providerHint} from './provider-defaults.js';
import {gateMessage,needsPageMessage,NeedsPage,ProviderRequired,type GateRow,type OpenLine} from './gate.js';
import {PluginHookRunner} from '../plugin-hooks.js';
import {loadPluginFile} from '../plugin-files.js';
import {isCallerPluginFile,isPluginFile} from './tool-pins.js';
import {pluginRefs,resolveParts,skippedPartWarnings,whereIs,type EngineParts} from './engine-parts.js';
import {bounded,defaultPartLimitMs,markEnginePlugins} from './part-limits.js';
import {randomUUID} from 'node:crypto';
import type {DataSource,DataSourceFactory} from '@maxoperf/miniperf-sdk';
import {compiledTwin,runtimeAction} from './twin.js';
import {deterministic} from './deterministic.js';
import {flowQuestion,matchFlows,projectFlows,useLine} from './flow-match.js';
import {nativeDemand} from './native-journey.js';
import {isDeepStrictEqual} from 'node:util';
import {resourceReview} from './resource-review.js';
import {prepareDatasets,profileValues} from './variables.js';
import {runtimeOperationBinding,runtimeInstruction,runtimeNode} from './runtime-step.js';
import type {LiveReceipt,Evaluator} from './runtime-step.js';
import type {PageSuggestion} from './page-suggestions.js';
import {parseTunnelOrigins,validateTunnels,withTunnels,type TunnelBindings} from './tunnels.js';
import {admitFreeRuntime,freeOrigin,type FreeRuntimeOptions} from './free-runtime.js';
import {bindAssignment,bindManifest,type Assignment} from './managed.js';
import {liveDriver,LiveUnsupported} from './live-compile.js';
import {sessionDriver} from './session-driver.js';
import {httpSample} from './api-runtime.js';
import {createTools} from './tools.js';
import {compilationInputs,writtenAddresses,coordinationDigest} from './dependencies.js';
import {basename,dirname,join,relative,resolve} from 'node:path';
import {shellQuote} from './failures.js';
import {mkdir,writeFile} from 'node:fs/promises';
import {journeyBundle,previewJourneyBundle,restoreJourney} from './exchange.js';
import {compiledOperation,beginCompilation,reviewedActions,compileSteps,isHttpAssertion,lockPath,explainDeferred,reviewedPlanEntries,compiledRequests,linkCompiledRequests,type CompileOptions,type CompiledLine,type LiveDriver} from './compile.js';
import {linkResponses} from './api-autolink.js';
import {decisionsPerRun,reviewedDemand,deterministicLoopBound,estimateRuntime,estimateBillable,runtimeAiWarning,sharedBudget} from './decision-budget.js';
import {tunnelNames,toolTunnelNames,origin,bindCredentials} from './tunnels.js';
import {checkProject,executeProject} from './engine.js';
import {chooseCores,runOnCores,type Cores} from './cores.js';
import {beginSavedVerdict,publishCriteriaResults} from '../saved-verdict.js';
import {CriteriaExit,criteriaResults} from '../run-criteria.js';
import type {LdjsonWriter} from '../ldjson.js';
import type {RunVerdict,StreamHashes} from '../schemas/run-verdict.js';
import {startMonitors,type MonitorRunOptions} from './monitors.js';
import {browserConfiguration,countSteps,checkControlBudget,coordination,fields,stepLocations,stepSources,type Fields,explainProject,InvalidJourney,readProject,summarizeProject,type LoadOverride,type Project} from './project.js';
import {projectBaseURL,withBaseURL} from './yaml-keys.js';
import {redactor} from './page-look.js';
import {redactEvidenceText} from '../evidence.js';
import {blocking,describeProblem,problemPosition,withoutAuthoredText} from './validate.js';
import {collectFailures,criterionLines,writeRunSummary,type SummaryCriterion,type LocalFailure,type RunSummary} from './failures.js';
import {miniperf} from '../command.js';

// A reviewed grant covers only controls that can call a provider. The full
// control tree still bounds loops and drives evidence checks on every arm.
function resolvedLiveControls(plan:Project['plans'][number]){
  const live=new Set<string>();
  function visit(rows:unknown[],base:string){
    for(const [index,value] of rows.entries()){
      const row=fields(value,'step'),path=base+'['+index+']';
      if(controlNode(row,path)&&preparedControl(row)?.mode!=='compiled')live.add(path);
      for(const slot of childSlots(row))visit(slot.steps,path+'.'+slot.key);
    }
  }
  if(plan.controls?.length)visit(plan.steps,'steps');
  return plan.controls?.filter(control=>live.has(control.path))??[];
}

function generatedOperation(step:object){
  const ai=fields(fields(step,'runtime step').ai,'runtime action');
  const grant=runtimeRequestGrant(fields(step,'runtime step'), 'runtime step');
  return grant?runtimeOperationBinding('request',grant.request):runtimeOperationBinding(ai.runtimeOperation,ai.runtimeArguments);
}

type Selection={scenario?:string;browsers?:string[];directives?:string[];
  /** Users and duration that replace those of the one execution row. */
  load?:LoadOverride};
type Runtime=Parameters<typeof executeProject>[1];
type Provider=Partial<import('./api-runtime.js').ApiRuntimeProvider> & Pick<ReturnType<typeof import('./provider.js').createProvider>,'compile'|'decide'> & Partial<Pick<ReturnType<typeof import('./provider.js').createProvider>,'compilePredicate'>> & {supportsVision?:boolean};
type Settings=Selection & {tunnels?:TunnelBindings;provider?:Provider;compileProvider?:{compile?:CompileOptions['provider'];compilePredicate?:CompileOptions['compilePredicate'];includeOwner?:boolean}} & Pick<Runtime,'signal'|'trustTools'|'secrets'|'env'|'judge'> & {providerId?:string;frozen?:boolean};
type RuntimeProvider=NonNullable<Runtime['provider']>;
type CompileSettings=Settings & {
  /** False when the test may not decide anything while it runs: a line is then compiled to fixed steps or it fails. */
  runtime?:boolean;
  /** A page that the caller opened for a live compile. It is used and never closed. */
  page?:import('playwright-core').Page;
  /** A page that answers by messages, instead of `page`. Not every kind of step and look works on it. */
  session?:import('./page-session.js').PageSession;
  /** Private values of the caller. They are hidden from the provider and the page view whatever their length. */
  mask?:readonly string[];
  /** Origins that a live compile may visit beside those the steps name. */
  origins?:readonly string[];
  /** First-row values of data columns, by `set.column`. They answer `${data.set.column}` while compiling and are never written down. */
  data?:Readonly<Record<string,string>>;
  /** A script that the provider wrote: true returns it with the line and does not run it, false runs it. Left out, the line fails. A line the caller passes in `kept` runs. */
  holdScripts?:boolean;
  /** The element that the user picked for the line at this path, as locators. An action of the line on an element acts on it. */
  pinOf?:(path:string)=>readonly {by:string;value:string}[]|undefined;
  /** Awaited before each step that a live compile runs. A rejection stops the step. */
  beforeStep?:()=>Promise<void>;
  /** Each line as the compile ends it, also when a later line fails. */
  onLine?:(line:CompiledLine)=>void;
  onStep?:(path:string)=>void;
  /** New actions, checks and conditions, before the lock is written. Throw to run and write nothing. */
  confirmActions?:(lines:CompiledLine[])=>Promise<void>;
  /** Lines that need the page. Return to open a browser for them, or throw to write nothing. */
  confirmPage?:(open:(OpenLine&GateRow)[],compiled:CompiledLine[])=>Promise<void>;
  /** Asked before the first request when a question is answered live and no provider was named. */
  confirmLive?:(questions:(OpenLine&GateRow)[])=>Promise<CompileSettings['runtimeProvider']>;
  /** Every English line of the written compilation. */
  onCompiledLines?:(lines:CompiledLine[])=>void;
  onPageShare?:()=>void;
  /** Asks what an unclear sentence means. Without it such a line fails. */
  askUser?:import('./questions.js').QuestionHandler;
  /** Asked before an HTTP sentence is read for. Without it, allowGenerated decides. */
  confirmHttpLook?:(origins:string[])=>Promise<boolean>;
  /** Internal: provider replies of the pass before the page question. */
  kept?:CompileOptions['kept'];
  /** The caller owns the page and the steps: the steps of the project add no origin, and may hold frames, files and screenshots. */
  owned?:boolean;
  /** Ask the provider for a condition at the control, after the lines before it ran in the same call. */
  liveControls?:CompileOptions['liveControls'];
  /** Steps of a branch or loop body that does not run, one by one. See `CompileOptions`. */
  untaken?:CompileOptions['untaken'];
  /** Internal: freeze and activation load projects that already worked, so problems do not stop them. */
  lenient?:boolean;
  /** Called with each value that joins the private ones while a live compile runs. */
  onMark?:(value:string)=>void;
  /** Variables set before the first step of a live compile, such as the ones earlier scripts forwarded. */
  variables?:Readonly<Record<string,string>>;
  /** Called once with the variables of a live compile, which later steps change. The caller reads them when the compile ends. */
  onScope?:(scope:Readonly<Record<string,unknown>>)=>void;
  /** Called at most once: when a browser driver is first needed, or in runJourney before anything runs if `secrets` is unset. Its result is redacted like other secrets. */
  secretSource?:()=>Promise<Record<string,string>>;evaluateRuntime?:boolean;runtimeProvider?:Partial<Evaluator>&Pick<RuntimeProvider,'decideControl'>;freeRuntime?:FreeRuntimeOptions;
  onRuntimeReceipt?:(receipt:LiveReceipt)=>void;pluginHooks?:PluginHookRunner;
  /** Installed plugin packages whose `hooks` contributions run at compile events. */
  plugins?:readonly string[];pluginDir?:string;pluginTimeoutMs?:number;suggestPages?:boolean;onQuestion?:import('./questions.js').QuestionHandler;onWarning?:(message:string)=>void;
  /** Unset compiles in a browser only with allowGenerated and sharePage. false is always offline. */
  live?:boolean;sharePage?:boolean;allowGenerated?:boolean;profile?:string;correlation?:{force?:boolean;recordings?:unknown}} & Pick<CompileOptions,'step'|'until'|'changed'|'preview'|'onProgress'|'authorizeRuntimeControl'|'liveQuestions'>;

function canEvaluateControl(evaluator:{decideControl?:unknown;supportsVision?:boolean}|undefined,domain:'http'|'browser'){
  return typeof evaluator?.decideControl==='function'&&(domain==='http'||evaluator.supportsVision!==false);
}

// `check`, `plan` and `compile` stop on any error and list every problem; comments only warn.
function requireValid(bundle:Project,onWarning?:(message:string)=>void){
  const lines=bundle.problems.map(problem=>describeProblem(problem,bundle.file));
  if(bundle.problems.some(blocking))throw Object.assign(new InvalidJourney(lines.join('\n')),{problems:bundle.problems});
  for(const line of lines)onWarning?.(line);
}

type PlanOptions=Selection & {onPlan?:(executor:string,estimate:ReturnType<typeof estimateRuntime>)=>void;profile?:string;explain?:boolean;showGuidance?:boolean;onWarning?:(message:string)=>void;
  /** Internal: the run header and `inspect policy` only read the plan, so problems do not stop them. */
  lenient?:boolean};
export function planJourney(path:string,options:PlanOptions & {explain:true}):ReturnType<typeof explainProject>;
export function planJourney(path:string,options?:PlanOptions):Array<ReturnType<typeof summarizeProject>[number] & Partial<Pick<ReturnType<typeof explainProject>[number],'resolution'|'runtimeAI'|'tunnels'|'pageUses'|'config'>>>;
export function planJourney(path:string,options:PlanOptions={}) {
  if(options.showGuidance&&!options.explain) throw Error('Use --explain with --show-guidance');
  const bundle=readProject(resolve(path),options.scenario,options.browsers,options.directives,options.load);
  if(!options.lenient)requireValid(bundle,options.onWarning);
  prepareDatasets(bundle.project,bundle.root,bundle.plans);
  if(options.profile!==undefined)profileValues(bundle.project,options.profile);
  reviewOfflinePlan(bundle,options.explain);
  const warning=runtimeAiWarning(bundle.plans);if(warning)options.onWarning?.(warning);
  if(options.onPlan)for(const plan of bundle.plans)options.onPlan(plan.executor,estimateBillable(plan));
  return options.explain?explainProject(bundle,options.showGuidance,options.profile):summarizeProject(bundle);
}

export function reviewOfflinePlan(bundle:Project,explain=false){
  checkAuthoredDrivers(bundle,true);
  if(explain||bundle.plans.some(plan=>plan.controls?.length))explainDeferred(bundle);
  checkControlBudget(bundle.plans,bundle.file);
}

// Validate all authored arms before a provider, live compiler or native driver
// sees the project. Compile-time AI has no execution authority here. Its
// resolved output is validated independently before the lock is committed.
function checkAuthoredDrivers(bundle:Project,trustTools?:boolean){
  for(const plan of bundle.plans){
    if(!plan.controls?.length||!(plan.driver||plan.browserDriver))continue;
    const entries=plan.resolution.length?reviewedPlanEntries(bundle,plan):undefined;
    const cached=new Map(entries?.map(entry=>[entry.id,entry.actions]));
    const runtimeNodes=new Map<object,ReturnType<typeof runtimeNode>>();
    const sources:NonNullable<typeof plan.sources>={};
    const authoredPaths=new Map<string,string>();
    function visit(items:unknown[],from='steps',to='steps'){
      const rows:Fields[]=[];
      for(const [index,value] of items.entries()){
        const sourcePath=from+'['+index+']',path=to+'['+rows.length+']';
        const row=fields(value,sourcePath);
        let copy={...row};
        if(row.ai!==undefined){
          const ai=typeof row.ai==='string'?{instruction:row.ai}:fields(row.ai,sourcePath+'.ai');
          const mode=ai.mode??row.mode;
          if(mode==='runtime'){
            const {compiled,...runtime}=ai;
            const action=plan.executor==='http'&&ai.action==='request'?'request':runtimeAction(ai,sourcePath);
            copy.ai={...runtime,mode,action};
            const grant=action==='request'?runtimeRequestGrant(copy,path):undefined;
            runtimeNodes.set(copy,runtimeNode(plan.name,path,action,plan.executor,grant?'request':ai.runtimeOperation,grant?.request??ai.runtimeArguments));
          }else{
            const reviewed=mode==='compile-on-run'?undefined:cached.get(typeof row.id==='string'?row.id:sourcePath);
            // The final projection requires a verified host binding. Unverified
            // lock actions grant no effects during authored-driver validation.
            if(plan.driver&&isHttpAssertion(ai))continue;
            const actions=compiledTwin(ai,row.save,mode,sourcePath)?.map(item=>item.action)??reviewed??
              (plan.driver&&ai.action==='request'&&ai.allow===undefined?[{request:apiIntentRequest(String(ai.instruction))}]:
                typeof ai.instruction==='string'?deterministic(ai.instruction):undefined);
            if(!actions)continue;
            const {ai:instruction,mode:selected,directives,instructions,...metadata}=row;
            copy=actions.length===1?{...metadata,...fields(actions[0],sourcePath)}:
              {...metadata,transaction:row.label??row.id??sourcePath,steps:actions};
          }
        }
        authoredPaths.set(path,sourcePath);
        if(plan.sources?.[sourcePath])sources[path]=plan.sources[sourcePath];
        for(const slot of childSlots(row)){
          const children=visit(slot.steps,sourcePath+'.'+slot.key,path+'.'+slot.key);
          if(slot.key.startsWith('cases.'))copy.cases={...fields(copy.cases,'cases'),[slot.key.slice(6)]:children};
          else copy[slot.key]=children;
        }
        rows.push(copy);
      }
      return rows;
    }
    const steps=visit(plan.steps);
    try {
      const prepared={...plan,steps,sources,runtimeNodes,controls:controlTree(steps,plan.executor,sources,undefined,undefined,true)};
      if(prepared.driver){nativeProjection({...bundle,plans:[prepared]});nativeDemand(prepared);}
      else browserControlProgram(prepared,trustTools);
    }catch(error){
      const reason=(error as Error).message;
      const path=reason.match(/steps\[\d+\](?:\.[\w.-]+\[\d+\])*/)?.[0]??'steps[0]';
      const original=authoredPaths.get(path)??path;
      const [where]=stepLocations(plan,bundle.file,readFileSync(bundle.file,'utf8'),new Set([original]));
      throw Error((where??plan.name+'.'+original)+': '+reason);
    }
  }
}

const requiresFreshCompilation=(bundle:Project)=>
  bundle.plans.some(plan=>plan.resolution.some(step=>step.mode==='compile-on-run')||plan.controls?.some(node=>node.mode==='compile-on-run'));

// Only an http row knows the written addresses. They guide the AI and do not make another decision.
const sameInputs=(...both:[ReturnType<typeof compilationInputs>,ReturnType<typeof compilationInputs>])=>{
  const [a,b]=both.map(inputs=>JSON.stringify({...inputs,written:undefined}));
  return a===b;
};

// The lock is keyed by scenario. Load rows keep their own pacing and worker
// identities, but must agree on every input to the single reviewed decision.
function compilationSession(bundle:Project,explicit=false){
  const batch=beginCompilation(bundle.file);
  const targets=new Map<string,{plans:Project['plans'];inputs:ReturnType<typeof compilationInputs>;authoredSteps:unknown[]}>();
  for(const plan of bundle.plans){
    const inputs=compilationInputs(bundle,plan);
    const target=targets.get(plan.name);
    if(!target){
      targets.set(plan.name,{plans:[plan],inputs,authoredSteps:plan.steps});
      continue;
    }
    const first=target.plans[0];
    if(!isDeepStrictEqual(first.resolution,plan.resolution)||
      JSON.stringify(first.steps)!==JSON.stringify(plan.steps)||!sameInputs(target.inputs,inputs))
      throw Error(plan.name+': incompatible executions. Use separate scenarios for different executors or compilation inputs.');
    target.inputs.written??=inputs.written;
    target.plans.push(plan);
  }
  return {targets,batch,explicit};
}

async function pluginRunner({plugins,pluginDir,pluginTimeoutMs}:Pick<CompileSettings,'plugins'|'pluginDir'|'pluginTimeoutMs'>) {
  const {registry}=await loadPlugins({projectDir:pluginDir??process.cwd(),packages:[...plugins!],capabilities:runtimePluginCapabilities});
  return new PluginHookRunner(registry.hooks,pluginTimeoutMs);
}

/** Load what the journey and the caller name, then resolve every reference. Nothing is imported for a managed run,
 *  and no project file is imported without consent. */
export async function loadParts(bundle:Project,options:Pick<CompileSettings,'plugins'|'pluginDir'|'pluginTimeoutMs'|'trustTools'|'secrets'|'env'>&{assignment?:unknown;pluginHooks?:PluginHookRunner}) {
  const listed=(bundle.project.plugins??[]) as string[];
  if(options.assignment&&(listed.length||pluginRefs(bundle).length))
    throw Error('Engine plugins run only in local MiniPerf. Remove plugins from the journey or run it locally.');
  // The journey names files and packages from its own folder, the caller from the working folder.
  const packages=new Map<string,string>(),files=new Map<string,string>();
  let named:string|undefined;
  for(const [entries,base,isFile] of [[options.plugins??[],process.cwd(),isCallerPluginFile],[listed,bundle.root,isPluginFile]] as const)
    for(const entry of entries){
      if(isFile(entry))files.set(resolve(base,entry),entry);
      // A package that the caller names keeps the caller's folder, and needs only its signature.
      else if(!packages.has(entry)){
        packages.set(entry,resolve(options.pluginDir??base));
        if(entries===listed)named??=entry;
      }
    }
  const [first]=files.values();
  if(first!==undefined&&!options.trustTools)
    throw Error('Plugin file '+first+' runs code from this project. Review it, then use --trust-tools.');
  // A signature does not cover what a package imports, and the journey folder can supply that.
  if(named!==undefined&&!options.trustTools)
    throw Error('Plugin package '+named+' is named by this project and runs code. Review it, then use --trust-tools.');
  const loaded=packages.size||files.size?await loadPlugins({projectDir:options.pluginDir??process.cwd(),
    packages:[...packages.keys()],packageDirs:packages,capabilities:runtimePluginCapabilities,
    files:[...files].map(([file,name])=>({name,load:()=>loadPluginFile(bundle.root,file,name)}))}):undefined;
  const parts=resolveParts(bundle,loaded,options);
  return {parts,plugins:loaded?.resolved.map(plugin=>plugin.id)??[],
    pluginHooks:loaded?new PluginHookRunner(loaded.registry.hooks,options.pluginTimeoutMs):options.pluginHooks};
}

/** The data sources of a run. They exist before the datasets, so before the engine. */
export function dataSources(bundle:Project,parts:EngineParts|undefined,
  {signal,runId,limit,warn,partition={index:0,count:1}}:{signal:AbortSignal;runId:string;limit:number;warn:(message:string)=>void;
    partition?:{index:number;count:number}}) {
  const sources=new Map<string,DataSource>();
  const failed=(plugin:string,call:string,path:string,error:unknown)=>{
    const at=' at '+path+' ('+whereIs(bundle,path)+')';
    if(error instanceof Error&&error.name==='PluginTimeoutError'){error.message+=at;return error;}
    return Error('Plugin '+plugin+' '+call+'() failed'+at+': '+parts!.mask(error instanceof Error?error.message:String(error)));
  };
  const closers:(()=>Promise<void>)[]=[];
  return {
    sources,
    async create(){
      for(const {kind,ref,path} of pluginRefs(bundle)){
        if(kind!=='dataSources')continue;
        const factory=parts!.get('dataSources',ref,path) as DataSourceFactory;
        const settings=parts!.options('dataSources',ref,path);
        try {
          const source=await bounded(()=>factory.create(settings,{signal,runId,scenario:'',partition}),
            limit,signal,ref.plugin+' create()');
          if(source?.close)closers.push(async()=>{
            try {await bounded(()=>source.close!(),limit,undefined,ref.plugin+' close()');}
            catch(error){warn(failed(ref.plugin,'close',path,error).message);}
          });
          if(typeof source?.row!=='function')throw Error('the data source has no row()');
          // Rows are read while users run, so a failure there is masked here.
          sources.set(path.slice('datasets.'.length),{length:source.length,row(index){
            let row:ReturnType<DataSource['row']>;
            try {row=source.row(index);}
            catch(error){throw failed(ref.plugin,'row',path,error);}
            if(typeof (row as {then?:unknown}|undefined)?.then==='function'){
              // Handled here, so that a rejection cannot end the process.
              (row as unknown as PromiseLike<unknown>).then(undefined,()=>{});
              throw failed(ref.plugin,'row',path,'it must return a value, not a promise');
            }
            return row;
          }});
        }catch(error){
          if(signal.aborted)throw signal.reason;
          throw failed(ref.plugin,'create',path,error);
        }
      }
    },
    async [Symbol.asyncDispose](){await Promise.all(closers.splice(0).map(close=>close()));},
  };
}

const browserPass=(options:CompileSettings)=>options.live===true||options.live===undefined&&!options.preview&&!options.frozen&&
  !!options.allowGenerated&&options.sharePage!==false&&!Object.keys(options.tunnels??{}).length;

/** File and line of each open line, for a message a person can act on. */
function gateRows(bundle:Project,lines:OpenLine[]):(OpenLine&GateRow)[]{
  const source=readFileSync(bundle.file,'utf8');
  return lines.map(line=>{
    const plan=bundle.plans.find(item=>item.name===line.scenario)!;
    const at=stepSources(plan,bundle.file,source)(line.path);
    return {...line,file:basename(at?.file||bundle.file),line:at?.line,text:line.instruction};
  });
}
const privateHeader=/authorization|cookie|token|secret|key|pass|auth|session|credential|signature/i;
/** One read for the compile provider: no credentials, no redirect, and only status and redacted body go back. */
async function readForProvider(origins:string[],method:'GET'|'HEAD',path:string,headers:unknown[],hidden:string[],signal:AbortSignal){
  const url=URL.parse(path,origins[0]);
  if(!url||!origins.includes(url.origin)||url.username||url.password)throw Error('Only these origins may be read: '+origins.join(', '));
  const sent:Record<string,string>={};
  for(const set of headers)for(const [key,value] of Object.entries(set&&typeof set==='object'?set:{})){
    // A later header replaces an earlier one, whatever its case.
    const name=key.toLowerCase();
    delete sent[name];
    if(typeof value==='string'&&!privateHeader.test(name)&&!value.includes('${')&&redactEvidenceText(value)===value&&
        !hidden.some(secret=>secret&&value.includes(secret)))sent[name]=value;
  }
  const response=await fetch(url,{method,headers:sent,redirect:'manual',signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
  const chunks:Uint8Array[]=[];
  let size=0;
  // Twice the limit is read, so a secret at the cut is still whole when it is redacted.
  for await(const chunk of response.body??[]){chunks.push(chunk);if((size+=chunk.length)>65536)break;}
  const text=redactor(hidden)(Buffer.concat(chunks).toString());
  return {status:response.status,body:Buffer.from(text).subarray(0,32768).toString()};
}
const compileCommand=(file:string)=>miniperf+' compile '+shellQuote(relative(process.cwd(),file)||file);

async function openInTargets(bundle:Project,targets:ReturnType<typeof compilationSession>['targets'],
  batch:ReturnType<typeof beginCompilation>,options:Pick<CompileOptions,'signal'|'step'|'until'|'changed'|'trustTools'|'preview'|'liveQuestions'>&{env?:Record<string,string>}){
  const open:OpenLine[]=[];
  for(const {plans:[plan],inputs} of targets.values()){
    const {signal,step,until,changed,trustTools,preview,liveQuestions}=options;
    open.push(...await compileSteps(plan.steps,{...inputs,written:writtenAddresses(bundle.project,plan,options.env),projectTools:bundle.project.tools,trustTools,signal,step,until,changed,preview,
      api:plan.executor==='http',journey:plan.executor==='journey',file:bundle.file,scenario:plan.name,frozen:false,precheck:true,liveQuestions,resolution:plan.resolution},batch) as OpenLine[]);
  }
  return gateRows(bundle,open);
}

/** The origins a visit would run its steps against, when every open question is on an HTTP plan that can be visited. Otherwise nothing. */
export function visitOrigins(path:string,options:{scenario?:string;browsers?:string[];directives?:string[];load?:LoadOverride;env?:Record<string,string>},open:OpenLine[]){
  const bundle=readProject(resolve(path),options.scenario,options.browsers,options.directives,options.load);
  const asks=(line:OpenLine)=>line.question||bundle.plans.find(plan=>plan.name===line.scenario)?.controls?.some(node=>node.path===line.path);
  const names=new Set(open.filter(asks).map(line=>line.scenario)),asked=bundle.plans.filter(plan=>names.has(plan.name));
  if(!asked.length||asked.some(plan=>plan.executor!=='http')||bundle.plans.some(plan=>plan.controls?.some(node=>controlMode(node.mode)==='runtime')||plan.resolution.some(row=>row.mode==='runtime')))return;
  const origins=[...new Set(asked.flatMap(plan=>writtenAddresses(bundle.project,plan,options.env)?.origins??[]))];
  return origins.length?origins:undefined;
}

/** The English lines that need an AI provider before this project can run. Reads only: no provider, browser or request. */
export async function openJourneyLines(path:string,options:{signal:AbortSignal;scenario?:string;browsers?:string[];directives?:string[];step?:string;until?:string;changed?:boolean;trustTools?:boolean;liveQuestions?:boolean;load?:LoadOverride;env?:Record<string,string>}){
  const bundle=readProject(resolve(path),options.scenario,options.browsers,options.directives,options.load);
  const {targets,batch}=compilationSession(bundle);
  return openInTargets(bundle,targets,batch,options);
}

/**
 * A sentence that means a flow of the project is asked about once, before it is compiled. Only a terminal asks, and not with
 * --allow-generated. "use" stops with the call to write in place of the sentence: the file is the author's.
 */
async function offerFlows(bundle:Project,options:CompileSettings){
  const {askUser,signal}=options,ask=(options.compileProvider??options.provider) as {ask?:(prompt:string,data:string,signal?:AbortSignal)=>Promise<unknown>}|undefined;
  if(!askUser||!ask?.ask||options.allowGenerated||options.frozen||options.preview)return;
  const flows=projectFlows(bundle.root);
  if(!flows.length)return;
  const {targets,batch}=compilationSession(bundle);
  // The open lines are the ones that no lock and no fixed reading answers.
  const open=(await openInTargets(bundle,targets,batch,{...options,liveQuestions:true})).filter(line=>!line.question&&!/^\s*use\s/i.test(line.instruction));
  const lines=open.map((line,index)=>({lineId:String(index),text:line.instruction}));
  let found:Awaited<ReturnType<typeof matchFlows>>;
  try{found=await matchFlows(lines,flows,(prompt,data,stop)=>ask.ask!(prompt,data,stop),signal);}
  catch(error){
    signal?.throwIfAborted();
    // The question is an offer. Without it, the sentences are compiled as before.
    options.onWarning?.('Not asked whether a sentence means a saved flow: '+(error as Error).message);
    return;
  }
  for(const {lineId,text} of lines){
    const uses=found.get(lineId);
    if(!uses)continue;
    const asked=flowQuestion(uses),question={id:randomUUID(),path:open[Number(lineId)].path,prompt:asked.text.slice(0,-1)+' for "'+text+'"?',
      options:asked.choices.map(({id,label})=>({id,label}))};
    const reply=await askUser(question,signal);
    const chosen=question.options.find(option=>option.id===reply?.optionId);
    if(!chosen||reply.questionId!==question.id)throw Error('Invalid or stale compilation answer');
    const use=uses.find(item=>chosen.label==='Use '+item.name);
    if(use)throw Error('Write "'+useLine(use)+'" in place of "'+text+'" in the file and compile again. Nothing was written.');
  }
}

async function prepare(bundle:Project,options:CompileSettings & {blindQuestions?:boolean;suggestions?:PageSuggestion[];tunnel?:Record<string,string>},
  {targets,batch,explicit}=compilationSession(bundle)) {
  if(options.provider&&options.compileProvider) throw Error('Choose a shared provider or separate providers');
  const compiler=options.compileProvider??options.provider;
  if(options.compileProvider&&typeof compiler?.compile!=='function'&&typeof compiler?.compilePredicate!=='function') throw Error('Compiler must implement compile or compilePredicate');
  const {step,until,changed,preview,signal,providerId,frozen=false}=options;
  if((step!==undefined||until!==undefined)&&targets.size!==1) throw Error('Select one scenario with --scenario');
  const forced=options.live===true,pass=browserPass(options);
  if(options.onQuestion&&!pass) throw Error('Compiler questions require live compilation');
  if(options.live&&(preview||frozen)) throw Error('Live compilation cannot be combined with preview or frozen mode');
  if(frozen&&requiresFreshCompilation(bundle))
    throw Error('A compile-on-run instruction requires fresh compilation. For frozen replay, review the lock and use '+miniperf+' project freeze to save a separate copy.');
  const generated:string[]=[],lines:CompiledLine[]=[],pageLines:OpenLine[]=[];
  const kept:NonNullable<CompileOptions['kept']>=options.kept??new Map();
  // Nothing may send traffic while a line cannot be compiled at all.
  if(!frozen&&!(!preview&&(compiler?.compile||compiler?.compilePredicate))){
    const open=await openInTargets(bundle,targets,batch,{...options,liveQuestions:true});
    if(open.length)throw new ProviderRequired(open,gateMessage(open,'Compile it in a terminal first: '+compileCommand(bundle.file)));
  }
  await offerFlows(bundle,{...options,frozen});
  // One driver per scenario. Auto uses the first browser of a scenario.
  const drivers=new Map<string,LiveDriver>(),legacy=new Set<string>();
  const driver=(plan:Project['plans'][number]):LiveDriver=>{
    const scenario={...bundle,plans:[forced?plan:{...plan,browsers:plan.browsers.slice(0,1)}]};
    const settings={...options,secrets,forced,legacy,checkSource:batch.checkSource,
      onMark:(value:string)=>{if(!sensitive.includes(value))sensitive.push(value);options.onMark?.(value);},evaluator:options.runtimeProvider??options.provider,
      looking:(compiler as {replies?:2}|undefined)?.replies===2};
    const made:LiveDriver=options.session?sessionDriver(scenario,{...settings,session:options.session}):liveDriver(scenario,settings);
    const {beforeStep}=options;
    if(beforeStep){
      const execute=made.execute.bind(made);
      made.execute=async(...step)=>{await beforeStep();return execute(...step);};
    }
    return made;
  };
  const tools=options.trustTools&&compiler&&!preview&&!frozen?createTools(bundle.project,bundle.root,signal,options.tunnel):undefined;
  let secrets=options.secrets;
  const sensitive=[...Object.values(secrets??{}),...Object.values(options.env??{}),...(options.mask??[])];
  /** Read before anything of the site is sent to a provider, so that their values can be left out. */
  const readSecrets=async()=>{
    if(!options.secretSource||secrets!==options.secrets)return;
    secrets=await options.secretSource();
    sensitive.push(...Object.values(secrets));
  };
  const compile=({plans,inputs}:NonNullable<ReturnType<typeof targets.get>>,precheck?:boolean,nodes=new Map<object,ReturnType<typeof runtimeNode>>())=>{
    const [plan]=plans;
    signal.throwIfAborted();
    const written=writtenAddresses(bundle.project,plan,options.env),origins=written?.origins??[];
    const source=readFileSync(bundle.file,'utf8');
    const look=(method:'GET'|'HEAD',path:string,step:unknown)=>readForProvider(origins,method,path,
      [bundle.project.headers,plan.scenario.headers,(step as {headers?:unknown}).headers],
      [...Object.values(secrets??{}),...Object.values(options.tunnel??{})],signal);
    return compileSteps(plan.steps,{projectTools:bundle.project.tools,trustTools:options.trustTools,pluginHooks:options.pluginHooks,
      ...inputs,explicit,api:plan.executor==='http',journey:plan.executor==='journey',sharePage:options.sharePage,allowGenerated:options.allowGenerated,runScripts:options.holdScripts===false,
      evaluateRuntime:options.evaluateRuntime,runtime:options.runtime,onWarning:options.onWarning,resolution:plan.resolution,precheck,...(options.pinOf&&{pinOf:options.pinOf}),
      onLegacy:path=>legacy.add(plan.name+'.'+path),
      onRuntimeStep:(step,path,mode)=>{
        const ai=fields(fields(step,'step').ai,'ai');
        const grant=mode==='request'?runtimeRequestGrant(fields(step,'step'),path):undefined;
        nodes.set(step,runtimeNode(plan.name,path,mode,plan.executor,grant?'request':ai.runtimeOperation,grant?.request??ai.runtimeArguments));
      },
      askClicks:!!options.onQuestion,kept,liveControls:options.liveControls,untaken:options.untaken,...(options.onStep&&{onStep:options.onStep}),onLine:line=>{lines.push(line);options.onLine?.(line);},
      needsPage:pass||precheck?undefined:()=>{},blindQuestions:options.blindQuestions,
      live:drivers.get(plan.name),onProgress:options.onProgress,file:bundle.file,scenario:plan.name,frozen,signal,step,until,changed,preview,
      provider:preview?undefined:compiler?.compile?.bind(compiler),replies:(compiler as {replies?:2}|undefined)?.replies,
      vision:(compiler as {supportsVision?:boolean}|undefined)?.supportsVision!==false,hide:sensitive,
      askUser:options.askUser,
      locate:path=>{
        const at=stepSources(plan,bundle.file,source)(path);
        return at?.line===undefined?undefined:basename(at.file||bundle.file)+':'+at.line;
      },
      written,httpLook:origins.length?{
        allowed:async()=>{
          if(precheck||!compiler?.compile||options.sharePage===false||
            !await(options.confirmHttpLook?options.confirmHttpLook(origins):options.allowGenerated))return false;
          await readSecrets();
          return true;
        },
        get:look,
        // The read carries no credentials, so a refusal is not what the run will see.
        view:async(url,step)=>{const seen=await look('GET',url,step);return seen.status<400?httpSample(seen,sensitive):undefined;}}:undefined,
      compilePredicate:preview?undefined:compiler?.compilePredicate?.bind(compiler),includeOwner:options.compileProvider?.includeOwner,providerId,
      authorizeRuntimeControl:options.authorizeRuntimeControl,
      toolAccess:tools?names=>tools.aiAccess(names,{phase:'compile',scenario:plan.name},sensitive):undefined,
      onProviderActions:id=>generated.push(plan.name+'.'+id)
    },batch);
  };
  let browsed=false,paged=false;
  const needsPage=(rows:(OpenLine&GateRow)[])=>{
    // Through a tunnel only a live compilation opens the page. Its address can be private, so only the name is shown.
    const tunnels=[...new Set(bundle.plans.flatMap(plan=>tunnelNames(bundle,plan,options.profile)))];
    return new NeedsPage(rows,needsPageMessage(rows,options.sharePage===false?undefined:compileCommand(bundle.file)+
      (tunnels.length?' --live':'')+' --allow-generated'+tunnels.map(name=>' --tunnel '+name+'=ENV_NAME').join('')));
  };
  try {
    // Every scenario is checked before the first one sends traffic.
    if(forced) for(const [name,{plans:[plan]}] of targets) drivers.set(name,driver(plan));
    if(pass){
      let unsupported:string|undefined;
      for(const [name,target] of targets){
        const open=await compile(target,true).catch(error=>{
          throw error instanceof NeedsPage?needsPage(gateRows(bundle,error.lines)):error;
        });
        const [plan]=target.plans;
        if(open.length&&plan.executor!=='http') paged=true;
        if(forced||!open.length||plan.executor==='http') continue;
        try {
          const probe=driver(plan);
          // Secrets are asked for only once a browser pass is known to be possible and needed.
          if(options.secretSource&&secrets===options.secrets){
            await probe.close();
            await readSecrets();
            drivers.set(name,driver(plan));
          }else drivers.set(name,probe);
        }
        catch(error){
          if(!(error instanceof LiveUnsupported)) throw error;
          unsupported??=error.message;
        }
      }
      if(unsupported) options.onWarning?.('Compiling offline: '+unsupported);
    }
    browsed=drivers.size>0;
    if(paged&&drivers.size&&options.allowGenerated&&options.sharePage!==false)options.onPageShare?.();
    const compiled:Array<{target:NonNullable<ReturnType<typeof targets.get>>;steps:unknown[];nodes:Map<object,ReturnType<typeof runtimeNode>>}>=[];
    for(const [name,target] of targets) {
      const nodes=new Map<object,ReturnType<typeof runtimeNode>>();
      try{
        const steps=await compile(target,false,nodes),[plan]=target.plans;
        // A compiled line can name an address without a host, like the authored ones.
        const base=projectBaseURL(bundle.project.baseURL);
        if(base!==undefined)withBaseURL(steps,base,browserConfiguration(bundle.project,plan.scenario).options.baseURL,true);
        compiled.push({target,steps,nodes});
        await drivers.get(name)?.finish();
      }catch(error){
        if(!(error instanceof NeedsPage))throw error;
        pageLines.push(...error.lines);
      }
      await drivers.get(name)?.close();
      drivers.delete(name);
    }
    for(const {target,steps,nodes} of pageLines.length?[]:compiled){
      for(const row of target.plans){
        row.steps=steps;
        row.runtimeNodes=nodes;
        row.evidenceOrigins=new Map();
        row.controls=controlTree(steps,row.executor,row.sources,undefined,row.evidenceOrigins,true);
        for(const node of resolvedLiveControls(row))controlInstruction(node);
      }
    }
  } finally {await Promise.all([...Array.from(drivers.values(),live=>live.close()),tools?.close()]);}
  if(pageLines.length){
    const rows=gateRows(bundle,pageLines);
    // A question can do without the page. It then stays live unless its words name the rule.
    if(!options.confirmPage&&pageLines.every(line=>line.question)){
      options.onWarning?.(rows.map(row=>row.file+(row.line?':'+row.line:'')).join(', ')+': compiled without seeing the page. Add --allow-generated to let the AI look at it.');
      return prepare(bundle,{...options,blindQuestions:true,kept},compilationSession(bundle,explicit));
    }
    if(options.confirmPage&&options.sharePage!==false){
      // A missing browser stops here, before the question.
      for(const name of new Set(pageLines.map(line=>line.scenario)))await driver(targets.get(name)!.plans[0]).close();
      await options.confirmPage(rows,lines);
      return prepare(bundle,{...options,allowGenerated:true,confirmPage:undefined,kept},compilationSession(bundle,explicit));
    }
    throw needsPage(rows);
  }
  // Live compilation can already have side effects. Check again before publishing the lock.
  if((compiler||browsed)&&!preview&&!frozen){
    const fresh=readProject(bundle.file,options.scenario,options.browsers,options.directives,options.load);
    for(const plan of fresh.plans){
      const known=targets.get(plan.name)?.inputs;
      if(!known||!sameInputs(compilationInputs(fresh,plan),known))
        throw Error('Dependencies changed during compilation. Review and recompile first.');
    }
  }
  signal.throwIfAborted();
  checkControlBudget(bundle.plans,bundle.file,batch.sourceText());
  if(!preview&&nativeProjection(bundle))nativeDemand(bundle.plans[0]);
  for(const plan of bundle.plans)if(plan.browserDriver)browserControlProgram(plan,options.trustTools);
  // Asked before the lock is written, so it never holds actions nobody accepted.
  const fresh=lines.filter(line=>line.result==='compiled');
  if(fresh.length&&!preview)await options.confirmActions?.(fresh);
  batch.commit();
  options.onCompiledLines?.(lines);
  return generated;
}

// Supervisors use an independently staged, approved copy of the project and
// manifest. Never derive the expected digest from an incoming worker frame.
export async function inspectJourneyCoordinationDigest(file:string,manifestPath:string,signal=AbortSignal.timeout(30000)){
  signal.throwIfAborted();
  const bundle=readProject(resolve(file));
  if(bundle.project.tools||bundle.project.hooks||bundle.project.mcp)
    throw Error('Shared coordinator requires isolated frozen replay');
  await bindManifest(bundle.plans,manifestPath);
  await prepare(bundle,{signal,frozen:true});
  signal.throwIfAborted();
  return coordinationDigest(bundle);
}

export function requireControlDriver(bundle:Project,expected?:string){
  const [plan]=bundle.plans;
  const driver=plan.browserDriver??plan.driver;
  if(bundle.plans.length!==1||!plan.controls?.length||!driver||expected!==undefined&&expected!==driver)
    throw Error('Use --executor with one journey declaring a matching driver and AI controls');
  // The host needs at least one authorized check per user and iteration.
  // A zero-repeat can erase all demand despite containing a control.
  if(!estimateRuntime(plan).peakDemand)throw Error('Native control demand must be positive');
}

function reviewedNativeHooks(snapshot:ReturnType<typeof journeyBundle>){
  return {...snapshot,restore:(root:string)=>restoreJourney(snapshot,root,snapshot.summary.revision)};
}

function nativeControlExtensions({plans,project}:Project){
  const [plan]=plans;
  if(!plan.driver||!plan.controls?.length)return false;
  if(project.tools||project.hooks||plan.scenario.hooks)return true;
  let hooks=false;
  countSteps(plan.steps,row=>{hooks ||= row.hooks!==undefined;});
  return hooks;
}

/** Shared by export and the standalone host. Check the reviewed lock and
 * project bindings without creating providers, granting tools or starting load. */
export async function frozenControlProject(file:string,signal:AbortSignal,expected?:string){
  signal.throwIfAborted();
  const path=resolve(file);
  const snapshot=journeyBundle(path);
  const {revision,bindings}=snapshot.summary;
  const bundle=readProject(path);
  const [plan]=bundle.plans;
  requireControlDriver(bundle,expected);
  const extensions=nativeControlExtensions(bundle);
  if(!extensions&&(bundle.project.tools||bundle.project.hooks)||bundle.project.mcp||bundle.monitors||
      bindings.secret.length||bindings.env.length||tunnelNames(bundle,plan).length)
    throw Error('Native control exports require literal steps and reviewed local HTTP hooks. Remove unsupported tools, monitors or external bindings.');
  await prepare(bundle,{signal,frozen:true});
  const {permissions}=checkProject(bundle,{workers:1,evaluator:true,trustTools:extensions});
  if(permissions.some(permission=>!extensions||!['tools','hooks'].includes(permission)))throw Error('Native control exports cannot grant additional permissions');
  prepareDatasets(bundle.project,bundle.root,bundle.plans);
  signal.throwIfAborted();
  if(previewJourneyBundle(path).revision!==revision)throw Error('Project changed during native export');
  if(extensions)plan.nativeHookBundle=reviewedNativeHooks(snapshot);
  return {...bundle,revision};
}

export type BrokerNode={operation?:string;argumentsSha256?:string;control?:PlannedControl;loopBounds?:number[];scenario?:string;id:string;mode:string;instruction:string;refs:string[];input?:string;variable?:string};
// Review only origins, never paths, query strings, credentials or evidence.
// Walk expanded flow and branch bodies. Dynamic bindings and redirects still
// require a matching grant at the actual observation.
function reviewControlNodes(plan:Project['plans'][number],project:Fields,live:PlannedControl[],brokerNodes:BrokerNode[]){
  const origins=new Set<string>();
  const livePaths=new Set(live.map(node=>node.path));
  const nodes=new Map(plan.controls?.map(node=>[node.path,node]));
  const {baseURL}=browserConfiguration(project,plan.scenario).options;
  function add(raw:unknown,base?:unknown){
    if(typeof raw!=='string')return;
    const url=URL.parse(raw)??(typeof base==='string'&&!raw.includes('${')&&!base.includes('${')?URL.parse(raw,base):null);
    if(url&&['http:','https:'].includes(url.protocol)&&!url.origin.includes('${'))origins.add(url.origin);
  }
  function visit(steps:unknown[],prefix:string,bounds:number[]|null){
    for(const [index,entry] of steps.entries()){
      const path=prefix+'['+index+']',row=fields(entry,path);
      const control=nodes.get(path);
      if(control&&livePaths.has(path)){
        if(!bounds)throw Error(path+': managed controls require bounded enclosing loops');
        const wire=brokerControlNode(control);
        brokerNodes.push({id:control.id,mode:'decide',instruction:wire.question,refs:[],scenario:plan.name,control:wire,loopBounds:bounds});
        add(control.refresh?.url??plan.evidenceOrigins?.get(path));
      }
      const go=row.go;
      add(go&&typeof go==='object'&&'url' in go?go.url:go,baseURL);
      if(plan.executor!=='http'&&row.request&&typeof row.request==='object'&&'url' in row.request)add(row.request.url);
      let children=bounds;
      if(row.repeat!==undefined||row['for-each']!==undefined||row.while!==undefined){
        const bound=control?.maxAttempts??deterministicLoopBound(row,plan.loopFiles);
        children=bounds&&bound!==null?[...bounds,bound]:null;
      }
      for(const slot of childSlots(row))visit(slot.steps,path+'.'+slot.key,children);
    }
  }
  visit(plan.steps,'steps',[]);
  return [...origins].sort();
}

export async function inspectFrozenPlan(file:string,signal:AbortSignal,brokerNodes?:BrokerNode[],inspection?:{journeyEvidenceEligible?:true}){
  const bundle=readProject(file);
  const {plans,project}=bundle;
  await prepare(bundle,{signal,frozen:true,authorizeRuntimeControl:()=>true});
  const liveControls=plans.map(resolvedLiveControls);
  const estimates=plans.map(estimateBillable);
  // Record the permissions an actual run would need. No providers or tools are created.
  const review=resourceReview();
  const {total,sharedSteps,permissions,browserUsers,journeyEvidenceEligible}=checkProject(bundle,{
    workers:1,trustTools:true,evaluator:true,inspectToolStep:review.visit
  });
  if(plans.some((plan,i)=>plan.executor==='http'&&(liveControls[i].length||plan.runtimeNodes?.size)&&browserUsers.has(plan)))
    throw Error('Managed HTTP assertions require a scenario without browser actions or cookie transfer.');
  const mcpResources=review.inspect(project,permissions);
  prepareDatasets(project,bundle.root,plans);
  // The broker receives reviewed instructions only. Type values and read
  // destinations are resolved by the worker from the same frozen revision.
  if(brokerNodes) for(const plan of plans) for(const [step,{stepId:id,mode}] of plan.runtimeNodes??[]){
    const ai=fields(fields(step,'runtime step').ai,'runtime action');
    // Managed evaluations have no value bindings. Check the effective text,
    // including inherited guidance, and preserve escaped literals verbatim.
    const instruction=runtimeInstruction(ai);
    if(!instruction.trim()||instruction.length>2000)
      throw Error('Managed runtime AI requires 1–2000 characters including inherited instructions.');
    if(instruction.replaceAll('$$','').includes('${'))
      throw Error('Managed runtime AI requires static instructions and directives. Keep variable references in worker inputs.');
    brokerNodes.push({id,mode,refs:[],instruction,...generatedOperation(step),
      ...(mode==='type'?{input:'worker'}:{}),...(mode==='read'?{variable:'worker'}:{})});
  }
  const executions=plans.map((plan,index)=>({
    name:plan.name,executor:plan.executor,...(plan.browserDriver&&{browserDriver:plan.browserDriver}),...(plan.driver&&{driver:plan.driver}),browsers:plan.browsers,concurrency:plan.concurrency,
    users:plan.concurrency*plan.browsers.length,...plan.pacing,
    browser:browserUsers.has(plan)||permissions.includes('tools')||permissions.includes('hooks'),
    runtime:!!(liveControls[index].length||plan.runtimeNodes?.size),decisions:estimates[index],
    ...(liveControls[index].length?{...(brokerNodes&&{evidenceOrigins:reviewControlNodes(plan,project,liveControls[index],brokerNodes)}),controls:liveControls[index].map(brokerControlNode).map(({question,refresh,...node})=>node)}:{}),
    ...(plan.runtimeNodes?.size?{runtimeSteps:[...plan.runtimeNodes].map(([step,node])=>({...node,...generatedOperation(step)}))}:{}),
    tunnels:tunnelNames(bundle,plan)
  }));
  const requirement=coordination(project,sharedSteps.size>0);
  // Managed MaxoPerf workers reject the proof with runtime AI or shared state.
  if(inspection&&journeyEvidenceEligible&&!requirement.coordination&&!(project.hooks||project.tools||project.mcp)&&
      !executions.some(e=>e.runtime||e.tunnels.length))
    inspection.journeyEvidenceEligible=true;
  const localOnly=Boolean(project.hooks||project.tools||project.mcp);
  const ceiling=executions.reduce((limit,e)=>Math.min(limit,e.users),10000);
  // Keep the independent limit for older callers. Only a certified shared
  // supervisor may use the additional capacity, never an unbound partition.
  const coordinated=!bundle.criteria&&requirement.coordination&&!localOnly&&ceiling>1&&!executions.some(e=>e.runtime);
  const version=executions.some(row=>row.runtimeSteps?.some(step=>step.operation==='request'))?4 as const:executions.some(row=>row.runtimeSteps?.some(step=>step.operation))?3 as const:1 as const;
  return {version,...requirement,executions,users:total,permissions,...(mcpResources?{mcpResources}:{}),decisionBudget:sharedBudget(estimates),
    maxWorkers:localOnly||requirement.coordination||bundle.criteria?1:ceiling,
    ...(coordinated?{coordinatedMaxWorkers:ceiling}:{})};
}

/**
 * Review a source that has no lock yet, in a disposable copy. Every open line gets a stand-in, a rule for a question and a click for a
 * sentence, so the ordinary frozen inspection runs over the whole project (live steps, controls, budgets), and is returned as unresolved.
 * A real run asks the visit for the rule and for the steps. The stand-in lock stays in the copy, so never call this on a user's own file.
 * A question without a mode (auto) may still end as a live question after the visit, so its report is not final: the caller reviews again then.
 */
export async function reviewOpenQuestions(file:string,signal:AbortSignal){
  const bundle=readProject(file);
  const open=await openJourneyLines(file,{signal});
  const asks=(line:OpenLine)=>line.question||bundle.plans.find(plan=>plan.name===line.scenario)?.controls?.some(node=>node.path===line.path);
  const steps=open.filter(line=>!asks(line)),refusal=()=>Error(gateMessage(steps,'Compile it in a terminal first: '+compileCommand(file)));
  // Without a page only the visit can tell what a sentence does. A line of an API scenario needs its lock.
  if(steps.some(line=>bundle.plans.find(plan=>plan.name===line.scenario)?.executor==='http'))throw refusal();
  // A click stands in for a sentence, and a read for one that saves a value. "kept" takes both without a provider and without a page.
  const kept:NonNullable<CompileOptions['kept']>=new Map(steps.map(({scenario,path,saves})=>[scenario+'.'+path,{provider:'review',
    actions:saves?[{storeText:{css:'#value'}}]:[{click:{role:'button' as const,name:'Continue'}}]}]));
  // One distinct case per choice, as a rule must answer every label. A plain question has the one case "true".
  const stand=(request:{domain:string;labels?:readonly string[]})=>({kind:'compiled' as const,predicate:{
    version:request.domain==='http'?1 as const:2 as const,domain:request.domain,
    cases:(request.labels??[true]).map((value,index)=>({test:request.domain==='http'?{kind:'status',equals:200+index}:{kind:'page',field:'url',op:'contains',text:'/'+index},value}))}});
  await compileJourney(file,{signal,kept,compileProvider:{compile:async()=>{throw refusal();},compilePredicate:async (request:{domain:string;labels?:readonly string[]})=>stand(request)}} as unknown as CompileSettings);
  return open.map(({scenario,path})=>{
    const node=bundle.plans.find(plan=>plan.name===scenario)?.controls?.find(control=>control.path===path);
    return {scenario,path,mode:controlMode(node?.mode)};
  });
}

// Offline compilers can use a ready MCP endpoint. Only live compilation or
// execution owns the lifecycle of a temporary public tunnel.
function compilerOrigins(bundle:Project,bindings:TunnelBindings={},strict=false){
  if(!Object.keys(bindings).length)return;
  const aliases=new Set(bundle.plans.flatMap(plan=>[...toolTunnelNames(bundle.project,plan)]));
  const result:Record<string,string>=Object.create(null);
  for(const [name,value] of Object.entries(bindings)){
    if(aliases.has(name)&&typeof value!=='function')result[name]=origin(typeof value==='string'?value:value.origin,name);
    else if(strict)throw Error('Tunnel bindings require live compilation unless binding a ready MCP tunnel');
  }
  bindCredentials(result,bindings);
  return Object.freeze(result);
}

/** Preflight is read-only. Prepared output requires complete, validated frozen replay. */
export async function planJourneyOwners(path:string,options:{signal:AbortSignal;scenario?:string;prepared?:boolean}) {
  return (await reviewedProject(path,options)).result;
}

async function reviewedProject(path:string,options:{signal:AbortSignal;scenario?:string;prepared?:boolean}) {
  const bundle=readProject(resolve(path),options.scenario);
  const {targets,batch}=compilationSession(bundle);
  const result:ReturnType<typeof describeOwners>=[];
  const seen=new Set<string>();
  for(const {plans,inputs} of targets.values()){
    const plan=plans[0];
    const local=new Map<string,Fields[]>(),legacy=new Set<string>();
    const settings={...inputs,projectTools:bundle.project.tools,api:plan.executor==='http',journey:plan.executor==='journey',file:bundle.file,
      scenario:plan.name,signal:options.signal};
    await compileSteps(plan.steps,{...settings,frozen:false,preparation:()=>{},onLegacy:path=>legacy.add(path),localReview:(id,steps)=>local.set(id,steps)},batch);
    const pins=options.prepared?(await reviewedActions(plan.steps,settings)).pins:undefined;
    for(const entry of describeOwners(plan,local,pins,browserConfiguration(bundle.project,plan.scenario).options.baseURL,legacy)){
      if(seen.has(entry.owner))throw Error('Duplicate reviewed owner');
      seen.add(entry.owner);
      if(result.length>=1000)throw Error('Review requires at most 1000 owners');
      result.push(entry);
    }
  }
  batch.checkSource();
  return {bundle,result};
}

/** Bound only the reviewed live subset. Unresolved Auto owners require a new review. */
export async function planJourneyLive(path:string,options:Parameters<typeof planJourneyOwners>[1]){
  const {bundle,result}=await reviewedProject(path,options);
  const owners=new Map(result.filter(entry=>entry.mode.resolved==='runtime').map(entry=>[entry.owner,0]));
  const live=new Set(owners.keys());
  let maxDecisions=0;
  for(const plan of bundle.plans){
    const bounds=reviewedDemand(plan,live);
    maxDecisions+=bounds.maxDecisions;
    if(maxDecisions>decisionsPerRun)throw Error('Live decision bound exceeds the run limit');
    for(const entry of bounds.owners)owners.set(entry.owner,owners.get(entry.owner)!+entry.maxDecisions);
  }
  if([...owners.values()].some(value=>!value))throw Error('Missing reviewed live owner');
  return {maxDecisions,owners:[...owners].map(([owner,maxDecisions])=>({owner,maxDecisions}))};
}

export async function planJourneyPreparation(path:string,options:{signal:AbortSignal;scenario?:string}):Promise<{owner:string;translation:import('./compile.js').MiniPerfTranslation}[]> {
  const bundle=readProject(resolve(path),options.scenario);
  const {targets,batch}=compilationSession(bundle);
  const result:{owner:string;translation:import('./compile.js').MiniPerfTranslation}[]=[];
  const owners=new Set<string>();
  for(const {plans,inputs} of targets.values()){
    const plan=plans[0];
    await compileSteps(plan.steps,{...inputs,projectTools:bundle.project.tools,api:plan.executor==='http',journey:plan.executor==='journey',file:bundle.file,scenario:plan.name,frozen:false,signal:options.signal,
      preparation:(path,translation)=>{const owner=plan.name+'.'+path;if(owners.has(owner))throw Error('Duplicate preparation owner: '+owner);owners.add(owner);result.push({owner,translation});}},batch);
  }
  return result;
}

/** Hook plugins see every compile question that a person is asked. */
function questionHooks<T extends Pick<CompileSettings,'askUser'|'pluginHooks'>>(options:T):T {
  const {pluginHooks,askUser}=options;
  return pluginHooks&&askUser?{...options,askUser:(question,signal)=>
    pluginHooks.around('Question',signal,()=>askUser(question,signal))}:options;
}

export async function compileJourney(path:string,options:CompileSettings) {
  if(options.evaluateRuntime!==undefined&&typeof options.evaluateRuntime!=='boolean')throw Error('evaluateRuntime must be a boolean');
  if(options.evaluateRuntime&&!browserPass(options))throw Error('Use --evaluate-runtime with compile --live, or with --allow-generated --share-page');
  if((options.runtimeProvider||options.freeRuntime)&&!options.evaluateRuntime)
    throw Error('Runtime providers require run or compile --live --evaluate-runtime');
  if(options.provider&&options.runtimeProvider)throw Error('Choose a shared provider or separate providers');
  if(options.freeRuntime){
    if(options.provider||options.runtimeProvider)throw Error('Free runtime requires a separate compiler and no other evaluator');
    freeOrigin(options.freeRuntime.origin);
  }
  if(options.runtimeProvider&&typeof options.runtimeProvider.decide!=='function'&&typeof options.runtimeProvider.decideControl!=='function')
    throw Error('Evaluator must implement decide or decideControl');
  if(options.plugins?.length) options={...options,pluginHooks:await pluginRunner(options)};
  options=questionHooks(options);
  const {pluginHooks,onQuestion}=options;
  if(pluginHooks&&onQuestion) options={...options,onQuestion:(question,signal)=>
    pluginHooks.around('Question',signal,()=>onQuestion(question,signal))};
  const load=()=>readProject(resolve(path),options.scenario,options.browsers,options.directives,options.load);
  const bundle=pluginHooks?await pluginHooks.around('Load',options.signal,load):load();
  if(!options.lenient)requireValid(bundle,options.onWarning);
  checkAuthoredDrivers(bundle,options.trustTools);
  // A live pass sends real requests, so it would leave out what an engine plugin adds to them.
  if(browserPass(options)){
    const used=pluginRefs(bundle).find(({kind})=>['transports','requestHooks','steps','extractors','checks'].includes(kind));
    if(used)throw Error('Live compilation cannot use engine plugins ('+used.ref.plugin+' at '+whereIs(bundle,used.path)+
      '). Compile without them, or write these steps by hand.');
  }
  if(options.live)for(const plan of bundle.plans){
    if(!plan.controls?.some(node=>controlMode(node.mode)==='runtime'))continue;
    if(!options.evaluateRuntime)throw Error('Live compilation of AI controls requires --evaluate-runtime.');
    const evaluator=options.runtimeProvider??options.provider;
    if(!evaluator?.decideControl||options.freeRuntime)throw Error('Live controls require a decision provider');
    if(plan.executor!=='http'&&evaluator.supportsVision===false)throw Error('Live controls require a visual provider');
  }
  if(options.live&&bundle.plans.some(plan=>plan.executor==='http'&&plan.resolution.some(row=>row.mode==='runtime')))
    throw Error('Use '+miniperf+' run for HTTP response assertions. Live compilation evaluates browser steps.');
  if(options.suggestPages&&!options.live) throw Error('Page suggestions require live compilation');
  const suggestions:PageSuggestion[]|undefined=options.suggestPages?[]:undefined;
  if(options.tunnels&&!options.live&&(options.preview||options.frozen||!options.trustTools||!(options.compileProvider??options.provider)))
    throw Error('Tunnel bindings require live compilation or a trusted MCP compiler');
  if(options.live&&(options.preview||options.frozen)) throw Error('Live compilation cannot be combined with preview or frozen mode');
  // Capture the source before opening live tunnels, which can run user code.
  const session=compilationSession(bundle,true);
  const authorizeRuntimeControl:CompileOptions['authorizeRuntimeControl']=(request,action)=>
    options.live?!!options.evaluateRuntime&&canEvaluateControl(options.runtimeProvider??options.provider,request.domain)&&
      (options.authorizeRuntimeControl?.(request,action)??true):
      // Compiling only writes a live question down. The run asks before the first answer.
      options.authorizeRuntimeControl?.(request,action)??action!=='assert';
  const compile=(extra:{tunnel?:Record<string,string>;signal?:AbortSignal;suggestions?:PageSuggestion[]})=>{
    const work=()=>prepare(bundle,{...options,...extra,authorizeRuntimeControl},session);
    return pluginHooks?pluginHooks.around('Compile',extra.signal??options.signal,work):work();
  };
  const generated=options.live?await withTunnels(bundle,options.tunnels,options.signal,options.profile,
    (tunnel,signal)=>compile({tunnel,signal,suggestions})):
    await compile({tunnel:compilerOrigins(bundle,options.tunnels,true)});
  const scenarios=summarizeProject(bundle);
  // Correlation can execute writes against the target, so compilation needs separate consent.
  const compiler=options.compileProvider??options.provider;
  const linked={summary:[] as string[],warnings:[] as string[],probes:0,recordings:undefined as unknown};
  if((options.correlation?.force===true||options.correlation?.recordings!==undefined)&&!options.live&&!options.preview&&!options.frozen){
    for(const [name,{plans:[plan],authoredSteps}] of session.targets){
      if(plan.executor!=='http')continue;
      if(plan.scenario.transport!==undefined&&!isDefaultPart('transports',plan.scenario.transport)||(plan.scenario.requestHooks as unknown[]|undefined)?.length){
        linked.warnings.push('Skipped correlation for '+plan.name+': it uses engine plugins.');
        continue;
      }
      const found=await linkResponses(compiledRequests(bundle.file,name,authoredSteps),(compiler??{}) as Parameters<typeof linkResponses>[1],options.signal,{recordings:options.correlation?.recordings});
      if(found.recordings)linked.recordings=found.recordings;
      if(found.links.length)linkCompiledRequests(bundle.file,name,found.links);
      linked.summary.push(...found.summary);
      linked.warnings.push(...found.warnings);
      linked.probes+=found.probes;
    }
  }
  return {steps:scenarios.reduce((n,s)=>n+s.steps,0),scenarios,generated,...(suggestions?{suggestions}:{}),...(linked.probes||linked.summary.length||linked.warnings.length?{linked}:{})};
}

/** What a local run tells its caller when it ends, however it ended. */
export interface JourneyRunSummary {
  summary:RunSummary; failures:LocalFailure[]; criteria:SummaryCriterion[];
  /** Samples measured. A run without any has nothing to report. */
  samples:number;
}

// The origin of the first address the author wrote out. A templated one can hold a filled-in value.
function targetOrigin(bundle:Project){
  for(const plan of bundle.plans){
    let found:string|undefined;
    countSteps(plan.steps,row=>{
      const spec=(row.request??row.go??(row.action==='go'?row:undefined)) as string|{url?:unknown}|undefined;
      const url=typeof spec==='string'?spec:spec?.url;
      if(!found&&typeof url==='string'&&/^https?:\/\/[^/?#$]+($|[/?#])/.test(url))found=URL.parse(url)?.origin;
    });
    if(found)return found;
  }
}

export async function runJourney(path:string,options:Settings & Omit<Runtime,'provider'|'tunnel'|'core'|'spread'> & {
  /** Worker threads for the virtual users of a local HTTP journey. Without it, the run uses one and reports nothing. */
  cores?:Cores;
  /** Require frozen execution without live inference, including dormant arms. */
  strictReplay?:boolean;
  /** Require the loaded journey to declare this exact native driver. */
  expectedDriver?:string;
  pluginHooks?:PluginHookRunner;projectRevision?:string;freeRuntime?:FreeRuntimeOptions;runtimeProvider?:Runtime['provider'];allowGenerated?:boolean;assignment?:Assignment;
  /** Explicit grants for command, ssh, credential bindings and plugin monitors. */
  monitorPermissions?:readonly string[];monitorSources?:MonitorRunOptions['sources'];onMonitorWarning?:(message:string)=>void;onWarning?:(message:string)=>void;
  /** Local runs only, after the results are written. */
  onSummary?:(run:JourneyRunSummary)=>void;
  /** Installed plugin packages whose `hooks` contributions run at project events. Local runs only. */
  plugins?:readonly string[];pluginDir?:string;pluginTimeoutMs?:number}
  & {/** After compilation, before anything runs. */ onPrepared?:()=>void}
  & Pick<CompileSettings,'live'|'confirmActions'|'confirmPage'|'confirmLive'|'liveQuestions'|'onCompiledLines'|'onPageShare'|'sharePage'|'secretSource'|'askUser'|'confirmHttpLook'|'onProgress'|'onWarning'>) {
  if(options.strictReplay!==undefined&&typeof options.strictReplay!=='boolean')throw Error('strictReplay must be a boolean');
  if(options.strictReplay&&!options.frozen)throw Error('Strict replay requires --frozen');
  // Snapshot static bindings before the first await, so the caller cannot swap a
  // reviewed origin mid-run. Managed workers must never invoke local tunnel factories.
  let tunnels:TunnelBindings|undefined=options.assignment&&options.tunnels!==undefined?parseTunnelOrigins(options.tunnels):options.tunnels;
  if(options.plugins?.length&&options.assignment)
    throw Error('Plugin hooks cannot run in managed workers: remove plugins or run locally');
  const hooked=<T>(phase:'Load'|'Validate'|'Resolve'|'Compile',work:()=>T|Promise<T>)=>
    options.pluginHooks?options.pluginHooks.around(phase,options.signal,work):work();
  const revision=options.projectRevision;
  if(revision!==undefined){
    if(!options.frozen||options.assignment)throw Error('Project revision requires a local frozen run');
    if(typeof revision!=='string'||!/^[a-f0-9]{64}$/.test(revision)||previewJourneyBundle(path).revision!==revision)
      throw Error('Project revision mismatch. Review the current project before running.');
  }
  if(options.assignment&&options.scenario!==undefined) throw Error('Managed runs require all assigned scenarios');
  const sourceRevision=options.assignment?.resourceGrant!==undefined?previewJourneyBundle(path).revision:undefined;
  // The journey names plugins, so it is read before they load. A read error still reaches the caller's hook plugins.
  let read:Project|undefined,unreadable:{error:unknown}|undefined;
  try {read=readProject(resolve(path),options.scenario,options.browsers,options.directives,options.load);}
  catch(error){unreadable={error:options.assignment?withoutAuthoredText(error):error};}
  // A local run stops before traffic, and before any plugin code, on errors. A saved cloud test must not break on a runner update.
  const lines=options.assignment?[]:read?.problems.map(problem=>describeProblem(problem,read!.file))??[];
  const invalid=!options.assignment&&read?.problems.some(problem=>problem.severity==='error')?
    Object.assign(new InvalidJourney(lines.join('\n')),{problems:read.problems}):undefined;
  let engine:{parts:EngineParts;plugins:string[]}|undefined;
  if(read&&!invalid){
    // Set before any import: a plugin may leave work running even when loading fails.
    if((read.project.plugins as unknown[]|undefined)?.length||options.plugins?.length)markEnginePlugins();
    const {pluginHooks,...loaded}=await loadParts(read,options);
    engine=loaded;
    // Hooks need a signal, also when an SDK caller of a journey with plugins gives none.
    if(pluginHooks)options={...options,pluginHooks,signal:options.signal??new AbortController().signal};
  }
  else {
    // The caller's hook packages still see the Load event. A file is a project plugin, which this cannot load.
    const packages=options.plugins?.filter(entry=>!isCallerPluginFile(entry));
    if(packages?.length)options={...options,pluginHooks:await pluginRunner({...options,plugins:packages})};
  }
  const bundle=await hooked('Load',()=>{
    if(unreadable)throw unreadable.error;
    return read!;
  });
  if(invalid)throw invalid;
  options=questionHooks(options);
  if(options.assignment)for(const problem of bundle.problems)options.onWarning?.(problemPosition(problem));
  for(const line of lines)options.onWarning?.(line);
  // Warn before any provider or compile check can stop the run. A later compile can add runtime steps, so check again then.
  let warned=false;
  if(!options.assignment){const warning=runtimeAiWarning(bundle.plans);if(warning){warned=true;options.onWarning?.(warning);}}
  checkAuthoredDrivers(bundle,options.trustTools);
  if(options.expectedDriver!==undefined)requireControlDriver(bundle,options.expectedDriver);
  const hasControls=bundle.plans.some(plan=>plan.controls?.length);
  const runtime=bundle.plans.some(plan=>plan.controls?.some(node=>controlMode(node.mode)==='runtime')||plan.resolution.some(step=>step.mode==='runtime'));
  function refuseLive(plan:Project['plans'][number],path:string):never{
    const source=plan.sources?.[path],where=plan.name+'.'+path+(source?.file?' ('+source.file+':'+source.path+')':'');
    throw Error('Strict replay cannot evaluate runtime AI at '+where+'. Remove live controls and assertions before replay.');
  }
  if(options.strictReplay)for(const plan of bundle.plans){
    const path=plan.controls?.find(node=>controlMode(node.mode)==='runtime')?.path??plan.resolution.find(step=>step.mode==='runtime')?.path;
    if(path)refuseLive(plan,path);
  }
  if(options.assignment?.partition!==undefined&&(!options.frozen||options.browsers!==undefined))
    throw Error('Worker partitions require frozen replay with project browsers');
  const controlRevision=options.assignment&&hasControls?previewJourneyBundle(path).revision:undefined;
  const rules=bundle.criteria;
  if(rules && (options.scenario!==undefined||options.browsers!==undefined||options.directives!==undefined)) throw Error('Journey criteria require the complete project without execution overrides');
  if(rules && (options.assignment?.partition?.count??1)>1) throw Error('Journey criteria require one worker');
  const assignment=options.assignment?await bindAssignment(bundle,options.assignment):undefined;
  if(bundle.plans.some(plan=>plan.browserDriver)){
    if(!assignment&&!options.allowGenerated)
      throw Error('Review the native browser plan and use --allow-generated to launch the selected driver');
    if(options.debug||options.profile||options.tunnels||options.browserEndpoint||options.freeRuntime||
       Object.keys(options.env??{}).length||Object.keys(options.secrets??{}).length)
      throw Error('Native browser controls require literal steps without external bindings or debug');
  }
  let hookSnapshot:ReturnType<typeof journeyBundle>|undefined;
  if(nativeControlExtensions(bundle)){
    if(assignment||options.freeRuntime||!options.frozen||!options.trustTools||!options.allowGenerated||
        bundle.project.mcp||bundle.monitors)
      throw Error('Native control extensions require local frozen replay with --trust-tools and --allow-generated');
    hookSnapshot=journeyBundle(path);
    if(hookSnapshot.summary.bindings.env.length||hookSnapshot.summary.bindings.secret.length||
        tunnelNames(bundle,bundle.plans[0]).length)
      throw Error('Native control extensions require a project without external bindings');
  }
  if(bundle.plans.some(plan=>plan.driver)){
    if(!assignment&&!options.allowGenerated)
      throw Error('Review the native HTTP plan and use --allow-generated to launch the selected driver');
    if(options.debug||options.trustTools&&bundle.project.hooks&&!hookSnapshot||assignment&&options.trustTools||options.profile||options.tunnels||options.browserEndpoint||Object.keys(options.env??{}).length||
       Object.keys(options.secrets??{}).length)
      throw Error('Native HTTP drivers require literal requests without debug, hooks, tunnels or external bindings');
  }
  const grant=assignment?.resourceGrant;
  const localOverrides=!options.frozen||options.trustTools||options.provider||options.runtimeProvider||
    options.freeRuntime||options.compileProvider||options.browsers||options.directives||options.profile||options.allowGenerated||
    options.debug||bundle.project.hooks;
  const overrides=localOverrides||bundle.project.tools||bundle.project.mcp;
  // A managed secret must only enter deterministic replay. In particular,
  // debug callbacks receive the entire scope and live AI can observe the page.
  function checkRuntimeAccess(runtime:boolean){
    // A platform run started this run itself: secrets, config values, tunnels, capture and a broker may meet. A resource grant never does.
    const reviewed=!assignment?.platformRun;
    if(reviewed&&assignment?.captureErrorBodies&&(overrides||assignment.nativeApiEngine||
       tunnels||grant||Object.keys(options.env??{}).length||Object.keys(options.secrets??{}).length))
      throw Error('Managed capture requires isolated frozen HTTP steps without external bindings');
    if(runtime&&assignment?.partition&&(!assignment.broker||assignment.releasedAtUnixMs===undefined))
      throw Error('Partitioned runtime AI requires a managed broker and shared release time');
    if(assignment?.shared&&overrides)throw Error('Shared coordinator requires isolated frozen replay');
    if(reviewed&&assignment&&!grant&&Object.keys(options.secrets??{}).length&&(overrides||assignment.broker||runtime))
      throw Error('Managed secrets require isolated frozen replay without AI providers, tools, debug or project overrides');
    // With a resource grant the only secrets are reviewed MCP tunnel tokens, keyed by tunnel alias.
    if(grant&&(localOverrides||assignment.broker||runtime||
      Object.keys(options.secrets??{}).some(alias=>!Object.hasOwn(grant.origins,alias))||
      !isDeepStrictEqual(grant.origins,tunnels)||sourceRevision!==grant.revision))
      throw Error('Incompatible managed MCP resource grant');
    if(reviewed&&assignment&&tunnels&&!grant&&(overrides||(runtime&&!assignment.broker)))
      throw Error('Managed tunnel origins require isolated frozen replay and a managed broker for runtime AI');
    if(reviewed&&assignment?.broker&&(overrides||(assignment.partition&&assignment.releasedAtUnixMs===undefined)))
      throw Error('Runtime broker requires isolated frozen replay without provider or project overrides');
  }
  checkRuntimeAccess(runtime);
  if(grant&&Object.keys(options.secrets??{}).length){
    // A token is a transport credential. It never enters the journey's binding scope.
    if(previewJourneyBundle(path).bindings.secret.length)throw Error('Incompatible managed MCP resource grant');
    const tokens=options.secrets!;
    tunnels=Object.fromEntries(Object.entries(grant.origins).map(([alias,url])=>
      [alias,Object.hasOwn(tokens,alias)?{origin:url,token:tokens[alias]}:url]));
    options={...options,secrets:{}};
  }
  if(assignment?.captureErrorBodies&&!assignment.platformRun){
    const {bindings}=previewJourneyBundle(path);
    if(bindings.env.length||bindings.secret.length||bundle.plans.some(plan=>tunnelNames(bundle,plan).length))
      throw Error('Managed capture does not support project bindings');
  }
  // Generated steps replace AI grants. A frozen local replay may no longer
  // need the compiler's server. Managed assignments always validate up front.
  const sourceTools=assignment?new Set<string>():new Set(bundle.plans.flatMap(plan=>[...toolTunnelNames(bundle.project,plan)]));
  const {provider,compileProvider,runtimeProvider,providerId,signal,frozen}=options;
  if(provider&&(compileProvider||runtimeProvider)) throw Error('Choose a shared provider or separate providers');
  if(options.freeRuntime){
    if(provider||runtimeProvider||assignment) throw Error('Free runtime requires a local run with no shared or other runtime provider');
    freeOrigin(options.freeRuntime.origin);
  }
  let evaluator:typeof runtimeProvider|typeof provider=runtimeProvider??provider;
  if(runtimeProvider&&typeof runtimeProvider.decide!=='function'&&typeof runtimeProvider.decideApi!=='function'&&typeof runtimeProvider.decideControl!=='function')
    throw Error('Evaluator must implement decide or decideApi, or decideControl for AI controls');
  function checkEvaluator(prepared=false){
    if(options.freeRuntime&&prepared&&bundle.plans.some(plan=>resolvedLiveControls(plan).length))
      throw Error('Free runtime does not authorize AI controls. Select an explicitly authorized runtime provider.');
    if(assignment?.broker||options.freeRuntime)return;
    for(const plan of bundle.plans){
      if(prepared&&resolvedLiveControls(plan).length){
        const node=resolvedLiveControls(plan)[0];
        if(typeof evaluator?.decideControl!=='function')throw Error(node.path+': this question asks AI on every visit. '+
          // AI chose this for a question without a mode, or nobody compiled it.
          (node.mode?'Add mode: compiled to turn it into a reusable rule':'Ask for one exact field, status or text and compile it to get a fixed rule (mode: compiled insists on one)')+
          ', or name the provider with --runtime-provider.');
        if(plan.executor!=='http'&&evaluator.supportsVision===false)throw Error('AI controls require a visual provider');
      }
      if(prepared?!plan.runtimeNodes?.size:!plan.resolution.some(step=>step.mode==='runtime'))continue;
      if(plan.executor==='http'){
        if(typeof evaluator?.decideApi!=='function')
          throw Error('HTTP assertions require a --runtime-provider with decideApi');
      }else{
        if(typeof evaluator?.decide!=='function')throw Error('Runtime AI requires an explicit --provider or --runtime-provider.'+providerHint);
        if(evaluator.supportsVision===false)throw Error('Runtime AI requires a visual provider');
      }
    }
  }
  await hooked('Validate',()=>{
    if(!options.frozen||!sourceTools.size)validateTunnels(bundle,tunnels,options.profile,!!assignment);
    if(runtime&&!hasControls)checkEvaluator();
  });
  // One readEnv of the source, for a browser pass and for the run.
  let readEnv:Promise<Record<string,string>>|undefined;
  const source=options.secretSource,secretSource=source&&(()=>readEnv??=source());
  const generated=await hooked('Compile',()=>prepare(bundle,{tunnel:compilerOrigins(bundle,tunnels),provider,compileProvider,providerId,signal,frozen,scenario:options.scenario,browsers:options.browsers,directives:options.directives,trustTools:options.trustTools,secrets:options.secrets,env:options.env,pluginHooks:options.pluginHooks,confirmActions:options.confirmActions,confirmPage:options.confirmPage,askUser:options.askUser,confirmHttpLook:options.confirmHttpLook,onProgress:options.onProgress,onWarning:options.onWarning,onCompiledLines:options.onCompiledLines,onPageShare:options.onPageShare,sharePage:options.sharePage,secretSource,liveQuestions:options.liveQuestions,...(options.live&&{live:true,allowGenerated:options.allowGenerated}),
    // A live question of the lock is checked again below, before any traffic. Without an evaluator the user is asked for one there.
    authorizeRuntimeControl:(request,action)=>action==='assert'?!options.strictReplay&&(!!assignment?.broker||typeof evaluator?.decideApi==='function'):
      frozen||!assignment&&!evaluator||canEvaluateControl(evaluator,request.domain)}));
  if(secretSource&&!options.secrets)options={...options,secrets:await secretSource()};
  if(generated.length&&!frozen&&!options.allowGenerated&&!options.confirmActions) {
    const review='Review generated actions in '+lockPath(bundle.file)+' for '+generated.join(', ')+'. ';
    if(requiresFreshCompilation(bundle))
      throw Error(review+'Each compile-on-run instruction resolves again on the next run. Use '+miniperf+' project freeze after reviewing the lock or explicitly allow fresh actions with --allow-generated.');
    throw Error(review+'Run with --frozen after review, or explicitly opt into --allow-generated.');
  }
  if(options.confirmLive&&!assignment&&!options.strictReplay&&!options.freeRuntime&&typeof evaluator?.decideControl!=='function'){
    const questions=bundle.plans.flatMap(plan=>resolvedLiveControls(plan).map(node=>({scenario:plan.name,path:node.path,instruction:node.question,question:true as const})));
    if(questions.length)evaluator=await options.confirmLive(gateRows(bundle,questions))??evaluator;
  }
  options.onPrepared?.();
  // The compiler can defer an auto assertion. Recheck the resolved permissions
  // before creating any browser, tunnel or evaluator session.
  if(hasControls||bundle.plans.some(plan=>plan.runtimeNodes?.size)){
    const live=bundle.plans.some(plan=>resolvedLiveControls(plan).length>0||!!plan.runtimeNodes?.size);
    if(options.strictReplay)for(const plan of bundle.plans){
      const node=resolvedLiveControls(plan)[0];
      if(node)refuseLive(plan,node.path);
    }
    if(options.strictReplay&&live)throw Error('Strict replay cannot evaluate runtime AI deferred by the compilation lock.');
    if(assignment&&!assignment.broker){
      if(bundle.plans.some(plan=>resolvedLiveControls(plan).length))
        throw Error('Managed AI controls require a negotiated decision broker');
      if(bundle.plans.some(plan=>[...(plan.runtimeNodes?.keys()??[])].some(generatedOperation)))
        throw Error('Managed typed runtime operations require a negotiated operation broker');
    }
    checkRuntimeAccess(live);
    checkEvaluator(true);
    if(bundle.plans.some(plan=>plan.executor==='http'&&(plan.controls?.length||plan.runtimeNodes?.size)))
      checkProject(bundle,{workers:assignment?.partition?.count??1,coordinated:!!assignment?.shared,trustTools:options.trustTools,evaluator:true});
  }
  if(!assignment&&!warned){const warning=runtimeAiWarning(bundle.plans);if(warning)options.onWarning?.(warning);}
  for(const warning of skippedPartWarnings(bundle))options.onWarning?.(warning);
  if(hookSnapshot){
    if(previewJourneyBundle(path).revision!==hookSnapshot.summary.revision)
      throw Error('Reviewed native extension files changed during preparation');
    bundle.plans[0].nativeHookBundle=reviewedNativeHooks(hookSnapshot);
  }
  const cores=options.cores===undefined?undefined:chooseCores(bundle,{cores:options.cores,managed:!!assignment&&!assignment.platformRun,
    // Only plugins that bring hooks keep a run on one core.
    pluginHooks:engine?.plugins.length?!!engine.parts.hooks.size:!!options.pluginHooks,debug:!!options.debug});
  const several=!!cores&&cores.count>1;
  // Data sources get the run id, so it is chosen before the engine starts.
  const runId=assignment?undefined:options.controls?.runId??randomUUID();
  await using data=dataSources(bundle,engine?.parts,{signal:signal??new AbortController().signal,runId:runId??'',
    limit:options.pluginTimeoutMs??defaultPartLimitMs,warn:options.onWarning??(message=>process.emitWarning(message))});
  // On several cores each thread creates its own, and a plugin dataset stays a placeholder here.
  if(!several)await data.create();
  const builtin=await journeyParts();
  const datasets=await hooked('Resolve',()=>
    prepareDatasets(bundle.project,bundle.root,bundle.plans,assignment?.partition,data.sources,builtin.dataSources));
  if(revision!==undefined){
    if(previewJourneyBundle(path).revision!==revision)throw Error('Project revision changed during preparation');
    const directory=resolve(options.directory);
    await mkdir(dirname(directory),{recursive:true});
    try {await mkdir(directory,{mode:0o700});}
    catch(error){
      if((error as NodeJS.ErrnoException).code==='EEXIST')throw Error('Use a new results directory for a revision-pinned run');
      throw error;
    }
    await writeFile(join(directory,'project.revision'),revision,{flag:'wx',mode:0o600});
  }
  if(grant&&previewJourneyBundle(path).revision!==grant.revision)
    throw Error('Project changed after managed MCP resource grant');
  if(controlRevision&&assignment){
    if(previewJourneyBundle(path).revision!==controlRevision)
      throw Error('Managed AI control revision changed during preparation');
  }
  if(controlRevision&&assignment?.broker){
    const broker={...assignment.broker,revision:controlRevision};
    const demand=sharedBudget(bundle.plans.map(estimateBillable)).maxDecisions;
    for(const plan of bundle.plans){
      const origin=plan.browserDriver?browserControlProgram(plan).origin:undefined;
      for(const node of resolvedLiveControls(plan))
        await checkControlGrant(broker,assignment.runId,assignment.runnerId,plan.name,node,demand,signal,origin??plan.evidenceOrigins?.get(node.path));
    }
    assignment.broker=broker;
  }
  let replayBindings=tunnels;
  if(sourceTools.size&&tunnels){
    const used=new Set(bundle.plans.flatMap(plan=>tunnelNames(bundle,plan,options.profile)));
    replayBindings=Object.fromEntries(Object.entries(tunnels).filter(([name])=>!sourceTools.has(name)||used.has(name)));
  }
  // Compiling names the samples of English steps, so the sample each rule reads is chosen again here.
  const target=rules&&resolveCriteria(rules,bundle.plans);
  if(target?.issues.length&&!assignment)throw new InvalidJourney(target.issues.map(issue=>'Failure criterion '+(issue.index+1)+': '+
    issue.message+' See https://miniperf.io/library/docs-failure-criteria.html').join('\n'));
  const requestRules=!!target?.rules.some(rule=>rule.tier==='request');
  const failRules=(target?.rules??[]).map(rule=>parseCriterion(rule)).filter(rule=>rule.subject.startsWith('fail'));
  const tolerated=failRules.map(({tier,label})=>({tier,label})),tolerates=toleratedBy(tolerated);
  const observations=rules?new ResultAggregator():undefined;
  if(observations) observations.liveWindowMs=liveWindowMs;
  // A rule may name a label as written, such as "Order ${data.items.row_id}". Those samples are also counted under that
  // label, apart from the others, so a rule without a label counts each sample once.
  const writtenLabels=observations&&target?.rules.some(rule=>parseCriterion(rule).label.includes('${'))?new ResultAggregator():undefined;
  if(writtenLabels) writtenLabels.liveWindowMs=liveWindowMs;
  // One evaluator reads the seconds of the samples while the run goes on. A rule with `stop` ends the run through the
  // drain signal, so running steps keep their grace time and the results are written as for any other end.
  const stopping=new AbortController();
  const drain=rules?AbortSignal.any([...(options.drainSignal?[options.drainSignal]:[]),stopping.signal]):options.drainSignal;
  const live=observations&&target?new CriteriaEvaluator(withStops(target.rules)):undefined;
  const view=live&&(!writtenLabels?observations!:Object.assign(Object.create(observations!),{
    snapshot:(filter?:Parameters<ResultAggregator['snapshot']>[0])=>(filter?.label?.includes('${')?writtenLabels:observations!).snapshot(filter)}));
  const waiting=new Set<number>();
  let lastSecond=-1;
  // A second is read once its samples have had time to arrive from the threads.
  const lateMs=500;
  const readSeconds=(through:number)=>{
    if(!live||!view||judged)return;
    for(const second of [...waiting].sort((a,b)=>a-b)){
      if(second+1000+lateMs>through)break;
      waiting.delete(second);
      live.observeSecond(second,view);
      lastSecond=second;
      if(!stopping.signal.aborted&&live.firstVerdict(rule=>rule.stop))stopping.abort();
    }
  };
  let samples=0;
  // Nothing of this exists for a managed run: its output is a saved log.
  const sample=observations||!assignment?(observation:SampleObservation)=>{
    samples++;
    if(live){
      const second=Math.floor(observation.timestampMs/1000)*1000;
      if(second>lastSecond&&(observation.sampleKind==='transaction'||requestRules&&observation.sampleKind==='request'))waiting.add(second);
    }
    if(observation.sampleKind==='transaction'){
      observations?.add(observation);
      if(writtenLabels&&observation.labelTemplate)writtenLabels.add({...observation,label:observation.labelTemplate});
    }
    // A request is selected by its own name. One without an answer has no code, and '0' matches none.
    else if(requestRules&&observation.sampleKind==='request'){
      const request={...observation,label:observation.stepLabel??observation.label,stepLabel:undefined,responseCode:observation.responseCode??'0'};
      observations!.add(request);
      if(writtenLabels&&observation.stepLabelTemplate)writtenLabels.add({...request,label:observation.stepLabelTemplate});
    }
    options.sample?.(observation);
  }:options.sample;
  // Steps are reported by the built-in engine only. Native and browser drivers report errors, not steps.
  const collected=assignment||bundle.plans.some(plan=>plan.driver||plan.browserDriver)?undefined:collectFailures();
  let judged:ReturnType<CriteriaEvaluator['reports']>|undefined;
  const judge=()=>{
    if(!judged&&live&&view){
      readSeconds(Infinity);
      live.finish(view);
      judged=live.reports();
    }
    return judged??[];
  };
  let monitorRows:ReturnType<NonNullable<Awaited<ReturnType<typeof startMonitors>>>['reports']>=[];
  async function summarize(startedAt:Date){
    const places=new Map(bundle.plans.map(plan=>{
      const paths=new Map<object,string>();
      // One line can become several steps. All of them stand at the place of the line, and later lines keep theirs.
      const place=(rows:readonly unknown[],base:string)=>{
        let next=0;
        for(const row of rows){
          const from=compiledOperation(row as object),path=from?.path??base+'['+next+']';
          if(!from||from.index===from.total-1)next++;
          paths.set(row as object,path);
          for(const slot of childSlots(row as Fields))place(slot.steps,path+'.'+slot.key);
        }
      };
      place(plan.steps,'steps');
      return [plan.name,{paths,source:stepSources(plan,bundle.file,collected?readFileSync(bundle.file,'utf8'):'')}];
    }));
    const failures=collected?.list((scenario,step)=>{
      const {paths,source}=places.get(scenario)!;
      const path=typeof step==='string'?step:paths.get(step)??'steps';
      const found=source(path);
      return {path:'scenarios.'+scenario+'.'+path,file:found?.file??basename(bundle.file),...(found?.line!==undefined&&{line:found.line}),...(found?.sentence&&{sentence:found.sentence})};
    })??[];
    const stopped=!!signal?.aborted;
    const criteria=[...criterionLines(judge().map((row,index)=>({...row,position:{rule:index+1}})),{journey:true,stopped}),
      ...criterionLines(monitorRows,{stopped})];
    const target=targetOrigin(bundle);
    const summary:RunSummary={schemaVersion:'1.0.0',
      project:String(bundle.project.name??basename(bundle.file).replace(/\.ya?ml$/,'')),
      ...(target&&{target}),users:bundle.plans.reduce((n,plan)=>n+plan.concurrency*plan.browsers.length,0),
      startedAt:startedAt.toISOString(),durationMs:Date.now()-startedAt.getTime(),
      criteria:criteria,
      ...(collected&&{failures:failures.map(item=>item.failure)})};
    await writeRunSummary(options.directory,summary);
    options.onSummary?.({summary,failures,criteria,samples});
  }
  const run=async(onOutput?:Runtime['onOutput'])=>{
    const startedAt=new Date();
    // Only a run that opened its results folder has a summary to save there.
    let saving=false,kpiPath='',finished=false;
    const timer=live&&setInterval(()=>readSeconds(Date.now()),250).unref();
    const opened:Runtime['onOutput']=async writer=>{kpiPath=writer.kpiPath;if(onOutput){saving=true;await onOutput(writer);}};
    try {
    const report=await withTunnels(bundle,replayBindings,signal,options.profile,async(tunnel,signal)=>{
    const session=options.freeRuntime?await admitFreeRuntime(bundle,options.freeRuntime,signal):undefined;
    try {
      const monitors=bundle.monitors&&await startMonitors(bundle.monitors,{directory:options.directory,signal:signal??new AbortController().signal,
        permissions:options.monitorPermissions,sources:options.monitorSources,partition:assignment?.partition,warning:options.onMonitorWarning,
        ruleOffset:rules?.length});
      const spread=several?{count:cores.count,run:(host:Parameters<NonNullable<Runtime['spread']>['run']>[0])=>
        runOnCores({runnerId:assignment?.runnerId,bundle:{project:bundle.project,plans:bundle.plans,root:bundle.root,file:bundle.file},count:cores.count,
          settings:{secrets:options.secrets,env:options.env,profile:options.profile,tunnel,trustTools:options.trustTools,
            maxResponseBytes:options.maxResponseBytes,drainGraceMs:options.drainGraceMs,pluginTimeoutMs:options.pluginTimeoutMs,
            pluginDir:options.pluginDir,planExecutor:!!assignment,platformRun:!!assignment?.platformRun,capture:!!host.exchange,stepEvents:options.stepEvents},
          plugins:[...options.plugins??[]],controls:options.controls,drainSignal:drain,onUsers:options.onUsers,
          onWarning:options.onWarning,sample,onFailures:collected?.merge,
          tolerated,
          // Threads read plugin files and datasets again.
          ...(revision!==undefined&&{verify(){
            if(previewJourneyBundle(path).revision!==revision)throw Error('Project revision changed during preparation');
          }})},host)}:undefined;
      const execute=(signal:typeof options.signal)=>executeProject(bundle,{...options,drainSignal:drain,tunnel,signal,provider:session??evaluator,onOutput:opened,sample,tolerates,spread,onStepFailure:collected?.add,
        parts:engine?.parts,runId},assignment,datasets,undefined,executeBrowserControls);
      if(!monitors) return await execute(signal);
      let report;
      try {report=await execute(AbortSignal.any([...(signal?[signal]:[]),monitors.signal]));}
      catch(error){
        // Cleanup problems must not replace the failure that ended the run.
        const verdict=await monitors.finish(true).catch(()=>{options.onMonitorWarning?.('Monitor cleanup failed');});
        monitorRows=monitors.reports();
        throw verdict??error;
      }
      const failure=await monitors.finish(false);
      monitorRows=monitors.reports();
      if(failure) throw failure;
      return report;
    } finally {
      if(session) await session.close().catch(()=>process.emitWarning('Free runtime session closure was not confirmed. It will expire automatically.'));
    }
    });
    finished=true;
    if(rules&&observations){
      const reports=judge();
      // A rule with a time window that saw no data is no failure, unless its label never appeared. A rule that does not fail the run only reports.
      const windowed=target!.rules.map(rule=>parseCriterion(rule).timeframeSeconds>0);
      const index=reports.findIndex((r,i)=>r.fail&&(r.triggered||r.unavailable&&(!windowed[i]||r.missingLabel)));
      if(index!==-1){
        const rule=rules[index];
        // Local diagnostics use authored fields only. Managed logs and saved
        // verdicts identify the rule by position without exposing user text.
        const label=!assignment&&rule.label?' for '+JSON.stringify(rule.label):'';
        const detail=!assignment&&rule.message?' '+JSON.stringify(rule.message):'';
        const description=rule.subject+rule.condition+rule.threshold;
        const problem=reports[index].unavailable?'has unavailable transaction evidence':'failed';
        throw new CriteriaExit(3,`Failure criterion ${index+1}${label} ${problem} (${description})${detail}`,{rule:index+1});
      }
    }
    return {...report,...(cores&&{cores:cores.count,...(cores.reason&&{coresReason:cores.reason})}),
      ...(engine?.plugins.length&&{plugins:engine.plugins})};
    } finally {
      clearInterval(timer);
      // Also after a failed step. A summary that cannot be written never replaces the run's own error.
      if(saving&&!assignment)await summarize(startedAt).catch(()=>process.emitWarning('Could not save the run summary.'));
      if(kpiPath&&!signal?.aborted&&(rules||monitorRows.length))
        try{await publishCriteriaResults(kpiPath,criteriaResults([...judge().map((row,index)=>({...row,position:{rule:index+1}})),...monitorRows],{journey:true,finished}));}
        catch{process.emitWarning('Could not save the rule results.');}
    }
  };
  // Awaited here, so the data sources close after the run.
  return await (assignment?run():withJourneyVerdict(signal,run));
}

export async function withJourneyVerdict<T>(signal:AbortSignal,run:(onOutput:NonNullable<Runtime['onOutput']>)=>Promise<T>){
  // Local results keep their verdict for later inspection, as configuration runs do.
  let saved:{streams:()=>StreamHashes;publish:Awaited<ReturnType<typeof beginSavedVerdict>>}|undefined;
  const onOutput=async(writer:LdjsonWriter)=>{
    saved={streams:()=>writer.streamHashes(),publish:await beginSavedVerdict(writer.kpiPath,writer.errorPath)};
  };
  async function retain(verdict:RunVerdict){
    try {await saved?.publish?.(verdict,saved.streams());}
    catch {process.stderr.write('Could not retain the original run verdict.\n');}
  }
  try {
    const report=await run(onOutput);
    await retain({status:'completed',exit_code:0,reason:'completed'});
    return report;
  } catch(error) {
    await retain(error instanceof CriteriaExit&&error.exitCode===3?
      {status:'failed',exit_code:3,reason:'criterion_failed',criterion:error.position}:
      signal.aborted?{status:'interrupted',exit_code:1,reason:'interrupt'}:
      {status:'failed',exit_code:1,reason:'run_error'});
    throw error;
  }
}
