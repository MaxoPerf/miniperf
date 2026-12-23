import {describeOwners} from './owner-review.js';
import {runtimeRequestGrant} from './api-request-intent.js';
import {readFileSync} from 'node:fs';
import {childSlots,controlTree,controlNode,controlInstruction,brokerControlNode,preparedControl,type PlannedControl} from './control.js';
import {checkControlGrant} from './broker.js';
import {browserControlProgram,executeBrowserControls} from './browser-control-host.js';
import {CriteriaEvaluator,parseCriterion} from '../criteria.js';
import {resolveCriteria} from './criteria.js';
import {liveWindowMs,ResultAggregator,type SampleObservation} from '../results.js';
import {existsSync} from 'node:fs';
import {nativeProjection} from './native-projection.js';
import {apiIntentRequest} from './api-intent.js';
import {loadPlugins,runtimePluginCapabilities} from '../plugins.js';
import {providerHint} from './provider-defaults.js';
import {gateMessage,needsPageMessage,NeedsPage,ProviderRequired,type GateRow,type OpenLine} from './gate.js';
import {PluginHookRunner} from '../plugin-hooks.js';
import {compiledTwin,runtimeAction} from './twin.js';
import {deterministic} from './deterministic.js';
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
import {createTools} from './tools.js';
import {compilationInputs,coordinationDigest} from './dependencies.js';
import {basename,dirname,join,relative,resolve} from 'node:path';
import {shellQuote} from './failures.js';
import {mkdir,writeFile} from 'node:fs/promises';
import {journeyBundle,previewJourneyBundle,restoreJourney} from './exchange.js';
import {beginCompilation,reviewedActions,compileSteps,isHttpAssertion,lockPath,explainDeferred,reviewedPlanEntries,compiledRequests,linkCompiledRequests,type CompileOptions,type CompiledLine} from './compile.js';
import {linkResponses} from './api-autolink.js';
import {decisionsPerRun,reviewedDemand,deterministicLoopBound,estimateRuntime,estimateBillable,runtimeAiWarning,sharedBudget} from './decision-budget.js';
import {tunnelNames,toolTunnelNames,origin,bindCredentials} from './tunnels.js';
import {checkProject,executeProject} from './engine.js';
import {beginSavedVerdict} from '../saved-verdict.js';
import {CriteriaExit} from '../run-criteria.js';
import type {LdjsonWriter} from '../ldjson.js';
import type {RunVerdict,StreamHashes} from '../schemas/run-verdict.js';
import {startMonitors,type MonitorRunOptions} from './monitors.js';
import {browserConfiguration,countSteps,checkControlBudget,coordination,fields,stepLocations,stepSources,type Fields,explainProject,InvalidJourney,readProject,summarizeProject,type LoadOverride,type Project} from './project.js';
import {projectBaseURL,withBaseURL} from './yaml-keys.js';
import {redactor} from './page-look.js';
import {redactEvidenceText} from '../evidence.js';
import {blocking,describeProblem,problemPosition,withoutAuthoredText} from './validate.js';
import {collectFailures,criterionLines,writeRunSummary,type SummaryCriterion,type LocalFailure,type RunSummary} from './failures.js';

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
  /** New actions, checks and conditions, before the lock is written. Throw to run and write nothing. */
  confirmActions?:(lines:CompiledLine[])=>Promise<void>;
  /** Lines that need the page. Return to open a browser for them, or throw to write nothing. */
  confirmPage?:(open:(OpenLine&GateRow)[],compiled:CompiledLine[])=>Promise<void>;
  /** Every English line of the written compilation. */
  onCompiledLines?:(lines:CompiledLine[])=>void;
  onPageShare?:()=>void;
  /** Asks what an unclear sentence means. Without it such a line fails. */
  askUser?:import('./questions.js').QuestionHandler;
  /** Asked before an HTTP sentence is read for. Without it, allowGenerated decides. */
  confirmHttpLook?:(origins:string[])=>Promise<boolean>;
  /** Internal: provider replies of the pass before the page question. */
  kept?:CompileOptions['kept'];
  /** Internal: freeze and activation load projects that already worked, so problems do not stop them. */
  lenient?:boolean;
  /** Called at most once: when a browser driver is first needed, or in runJourney before anything runs if `secrets` is unset. Its result is redacted like other secrets. */
  secretSource?:()=>Promise<Record<string,string>>;evaluateRuntime?:boolean;runtimeProvider?:Partial<Evaluator>&Pick<RuntimeProvider,'decideControl'>;freeRuntime?:FreeRuntimeOptions;
  onRuntimeReceipt?:(receipt:LiveReceipt)=>void;pluginHooks?:PluginHookRunner;
  /** Installed plugin packages whose `hooks` contributions run at compile events. */
  plugins?:readonly string[];pluginDir?:string;pluginTimeoutMs?:number;suggestPages?:boolean;onQuestion?:import('./questions.js').QuestionHandler;onWarning?:(message:string)=>void;
  /** Unset compiles in a browser only with allowGenerated and sharePage. false is always offline. */
  live?:boolean;sharePage?:boolean;allowGenerated?:boolean;profile?:string;correlation?:{off?:boolean;force?:boolean;recordings?:unknown}} & Pick<CompileOptions,'step'|'until'|'changed'|'preview'|'onProgress'|'authorizeRuntimeControl'>;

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
      const prepared={...plan,steps,sources,runtimeNodes,controls:controlTree(steps,plan.executor,sources)};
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
      JSON.stringify([first.steps,target.inputs])!==JSON.stringify([plan.steps,inputs]))
      throw Error(plan.name+': incompatible executions. Use separate scenarios for different executors or compilation inputs.');
    target.plans.push(plan);
  }
  return {targets,batch,explicit};
}

async function pluginRunner({plugins,pluginDir,pluginTimeoutMs}:Pick<CompileSettings,'plugins'|'pluginDir'|'pluginTimeoutMs'>) {
  const {registry}=await loadPlugins({projectDir:pluginDir??process.cwd(),packages:[...plugins!],capabilities:runtimePluginCapabilities});
  return new PluginHookRunner(registry.hooks,pluginTimeoutMs);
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
/** The origins of baseURL and of the URLs the project writes. */
function writtenOrigins(project:Project['project'],steps:unknown[],env:Record<string,string>){
  const found=new Set<string>();
  const add=(value:unknown)=>{
    if(typeof value!=='string')return;
    const url=URL.parse(value.replace(/\$\{env\.(\w+)\}/g,(all,name)=>env[name]??all));
    if(url&&['http:','https:'].includes(url.protocol)&&!url.username&&!url.host.includes('$'))found.add(url.origin);
  };
  const walk=(node:unknown)=>{
    if(!node||typeof node!=='object')return;
    for(const [key,value] of Object.entries(node)){if(key==='url')add(value);walk(value);}
  };
  add(projectBaseURL(project.baseURL));
  walk(steps);
  return [...found].slice(0,16);
}
const privateHeader=/authorization|cookie|token|secret|key|pass|auth|session|credential|signature/i;
/** One read for the compile provider: no credentials, no redirect, and only status and redacted body go back. */
/** The written requests before a step. The AI may name their addresses and saved values, never a value. */
function writtenRequests(steps:unknown[],line:unknown,env:Record<string,string>){
  const found:{method:string;url:string;saves:string[]}[]=[];
  const walk=(node:unknown):boolean=>{
    if(node===line)return true;
    if(!node||typeof node!=='object')return false;
    const request=(node as {request?:Record<string,unknown>}).request;
    if(typeof request?.url==='string')found.push({method:String(request.method??'GET'),
      url:request.url.replace(/\$\{env\.(\w+)\}/g,(all,name)=>env[name]??all),
      saves:Object.keys({...request.extract as object,...request['extract-jsonpath'] as object})});
    return Object.values(node).some(walk);
  };
  walk(steps);
  return found;
}
async function readForProvider(origins:string[],method:'GET'|'HEAD',path:string,headers:unknown[],hidden:string[],signal:AbortSignal){
  const url=URL.parse(path,origins[0]);
  if(!url||!origins.includes(url.origin)||url.username||url.password)throw Error('Only these origins may be read: '+origins.join(', '));
  const sent:Record<string,string>={};
  for(const set of headers)for(const [name,value] of Object.entries(set&&typeof set==='object'?set:{}))
    if(typeof value==='string'&&!privateHeader.test(name)&&!value.includes('${')&&redactEvidenceText(value)===value&&
        !hidden.some(secret=>secret&&value.includes(secret)))sent[name]=value;
  const response=await fetch(url,{method,headers:sent,redirect:'manual',signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
  const chunks:Uint8Array[]=[];
  let size=0;
  // Twice the limit is read, so a secret at the cut is still whole when it is redacted.
  for await(const chunk of response.body??[]){chunks.push(chunk);if((size+=chunk.length)>65536)break;}
  const text=redactor(hidden)(Buffer.concat(chunks).toString());
  return {status:response.status,body:Buffer.from(text).subarray(0,32768).toString()};
}
const compileCommand=(file:string)=>'miniperf compile '+shellQuote(relative(process.cwd(),file)||file);

async function openInTargets(bundle:Project,targets:ReturnType<typeof compilationSession>['targets'],
  batch:ReturnType<typeof beginCompilation>,options:Pick<CompileOptions,'signal'|'step'|'until'|'changed'|'trustTools'|'preview'>){
  const open:OpenLine[]=[];
  for(const {plans:[plan],inputs} of targets.values()){
    const {signal,step,until,changed,trustTools,preview}=options;
    open.push(...await compileSteps(plan.steps,{...inputs,projectTools:bundle.project.tools,trustTools,signal,step,until,changed,preview,
      api:plan.executor==='http',file:bundle.file,scenario:plan.name,frozen:false,precheck:true,resolution:plan.resolution},batch) as OpenLine[]);
  }
  return gateRows(bundle,open);
}

/** The English lines that need an AI provider before this project can run. Reads only: no provider, browser or request. */
export async function openJourneyLines(path:string,options:{signal:AbortSignal;scenario?:string;browsers?:string[];directives?:string[];step?:string;until?:string;changed?:boolean;trustTools?:boolean;load?:LoadOverride}){
  const bundle=readProject(resolve(path),options.scenario,options.browsers,options.directives,options.load);
  const {targets,batch}=compilationSession(bundle);
  return openInTargets(bundle,targets,batch,options);
}

async function prepare(bundle:Project,options:CompileSettings & {suggestions?:PageSuggestion[];tunnel?:Record<string,string>},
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
    throw Error('A compile-on-run instruction requires fresh compilation. For frozen replay, review the lock and use miniperf project freeze to save a separate copy.');
  const generated:string[]=[],lines:CompiledLine[]=[],pageLines:OpenLine[]=[];
  const kept:NonNullable<CompileOptions['kept']>=options.kept??new Map();
  // Nothing may send traffic while a line cannot be compiled at all.
  if(!frozen&&!(!preview&&(compiler?.compile||compiler?.compilePredicate))){
    const open=await openInTargets(bundle,targets,batch,options);
    if(open.length)throw new ProviderRequired(open,gateMessage(open,'Compile it in a terminal first: '+compileCommand(bundle.file)));
  }
  // One driver per scenario. Auto uses the first browser of a scenario.
  const drivers=new Map<string,ReturnType<typeof liveDriver>>();
  const driver=(plan:Project['plans'][number])=>liveDriver(
    {...bundle,plans:[forced?plan:{...plan,browsers:plan.browsers.slice(0,1)}]},
    {...options,secrets,forced,checkSource:batch.checkSource,evaluator:options.runtimeProvider??options.provider,
      looking:(compiler as {replies?:2}|undefined)?.replies===2});
  const tools=options.trustTools&&compiler&&!preview&&!frozen?createTools(bundle.project,bundle.root,signal,options.tunnel):undefined;
  let secrets=options.secrets;
  const sensitive=[...Object.values(secrets??{}),...Object.values(options.env??{})];
  /** Read before anything of the site is sent to a provider, so that their values can be left out. */
  const readSecrets=async()=>{
    if(!options.secretSource||secrets!==options.secrets)return;
    secrets=await options.secretSource();
    sensitive.push(...Object.values(secrets));
  };
  const compile=({plans,inputs}:NonNullable<ReturnType<typeof targets.get>>,precheck?:boolean,nodes=new Map<object,ReturnType<typeof runtimeNode>>())=>{
    const [plan]=plans;
    signal.throwIfAborted();
    const origins=plan.executor==='http'?writtenOrigins(bundle.project,plan.steps,options.env??{}):[];
    const source=readFileSync(bundle.file,'utf8');
    return compileSteps(plan.steps,{projectTools:bundle.project.tools,trustTools:options.trustTools,pluginHooks:options.pluginHooks,
      ...inputs,explicit,api:plan.executor==='http',sharePage:options.sharePage,allowGenerated:options.allowGenerated,
      evaluateRuntime:options.evaluateRuntime,onWarning:options.onWarning,resolution:plan.resolution,precheck,
      onRuntimeStep:(step,path,mode)=>{
        const ai=fields(fields(step,'step').ai,'ai');
        const grant=mode==='request'?runtimeRequestGrant(fields(step,'step'),path):undefined;
        nodes.set(step,runtimeNode(plan.name,path,mode,plan.executor,grant?'request':ai.runtimeOperation,grant?.request??ai.runtimeArguments));
      },
      askClicks:!!options.onQuestion,kept,onLine:line=>lines.push(line),
      needsPage:pass||precheck?undefined:()=>{},
      live:drivers.get(plan.name),onProgress:options.onProgress,file:bundle.file,scenario:plan.name,frozen,signal,step,until,changed,preview,
      provider:preview?undefined:compiler?.compile?.bind(compiler),replies:(compiler as {replies?:2}|undefined)?.replies,
      vision:(compiler as {supportsVision?:boolean}|undefined)?.supportsVision!==false,hide:sensitive,
      askUser:options.askUser,
      locate:path=>{
        const at=stepSources(plan,bundle.file,source)(path);
        return at?.line===undefined?undefined:basename(at.file||bundle.file)+':'+at.line;
      },
      httpLook:origins.length?{origins,
        allowed:async()=>{
          if(precheck||!compiler?.compile||options.sharePage===false||
            !await(options.confirmHttpLook?options.confirmHttpLook(origins):options.allowGenerated))return false;
          await readSecrets();
          return true;
        },
        earlier:step=>writtenRequests(plan.steps,step,options.env??{}),
        get:(method,path,step)=>readForProvider(origins,method,path,
          [bundle.project.headers,plan.scenario.headers,(step as {headers?:unknown}).headers],
          [...Object.values(secrets??{}),...Object.values(options.tunnel??{})],signal)}:undefined,
      compilePredicate:preview?undefined:compiler?.compilePredicate?.bind(compiler),includeOwner:options.compileProvider?.includeOwner,providerId,
      authorizeRuntimeControl:options.authorizeRuntimeControl,
      toolAccess:tools?names=>tools.aiAccess(names,{phase:'compile',scenario:plan.name},sensitive):undefined,
      onProviderActions:id=>generated.push(plan.name+'.'+id)
    },batch);
  };
  let browsed=false,paged=false;
  const needsPage=(rows:(OpenLine&GateRow)[])=>
    new NeedsPage(rows,needsPageMessage(rows,options.sharePage===false?undefined:compileCommand(bundle.file)+' --allow-generated'));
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
        row.controls=controlTree(steps,row.executor,row.sources,undefined,row.evidenceOrigins);
        for(const node of resolvedLiveControls(row))controlInstruction(node);
      }
    }
  } finally {await Promise.all([...Array.from(drivers.values(),live=>live.close()),tools?.close()]);}
  if(pageLines.length){
    const rows=gateRows(bundle,pageLines);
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
      if(JSON.stringify(compilationInputs(fresh,plan))!==JSON.stringify(targets.get(plan.name)?.inputs))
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
    const local=new Map<string,Fields[]>();
    const settings={...inputs,projectTools:bundle.project.tools,api:plan.executor==='http',file:bundle.file,
      scenario:plan.name,signal:options.signal};
    await compileSteps(plan.steps,{...settings,frozen:false,preparation:()=>{},localReview:(id,steps)=>local.set(id,steps)},batch);
    const pins=options.prepared?(await reviewedActions(plan.steps,settings)).pins:undefined;
    for(const entry of describeOwners(plan,local,pins,browserConfiguration(bundle.project,plan.scenario).options.baseURL)){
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
    await compileSteps(plan.steps,{...inputs,projectTools:bundle.project.tools,api:plan.executor==='http',file:bundle.file,scenario:plan.name,frozen:false,signal:options.signal,
      preparation:(path,translation)=>{const owner=plan.name+'.'+path;if(owners.has(owner))throw Error('Duplicate preparation owner: '+owner);owners.add(owner);result.push({owner,translation});}},batch);
  }
  return result;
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
  const {pluginHooks,onQuestion,askUser}=options;
  if(pluginHooks&&askUser) options={...options,askUser:(question,signal)=>
    pluginHooks.around('Question',signal,()=>askUser(question,signal))};
  if(pluginHooks&&onQuestion) options={...options,onQuestion:(question,signal)=>
    pluginHooks.around('Question',signal,()=>onQuestion(question,signal))};
  const load=()=>readProject(resolve(path),options.scenario,options.browsers,options.directives,options.load);
  const bundle=pluginHooks?await pluginHooks.around('Load',options.signal,load):load();
  if(!options.lenient)requireValid(bundle,options.onWarning);
  checkAuthoredDrivers(bundle,options.trustTools);
  if(options.live)for(const plan of bundle.plans){
    if(!plan.controls?.some(node=>(node.mode??'runtime')==='runtime'))continue;
    if(!options.evaluateRuntime)throw Error('Live compilation of AI controls requires --evaluate-runtime.');
    const evaluator=options.runtimeProvider??options.provider;
    if(!evaluator?.decideControl||options.freeRuntime)throw Error('Live controls require a decision provider');
    if(plan.executor!=='http'&&evaluator.supportsVision===false)throw Error('Live controls require a visual provider');
  }
  if(options.live&&bundle.plans.some(plan=>plan.executor==='http'&&plan.resolution.some(row=>row.mode==='runtime')))
    throw Error('Use miniperf run for HTTP response assertions. Live compilation evaluates browser steps.');
  if(options.suggestPages&&!options.live) throw Error('Page suggestions require live compilation');
  const suggestions:PageSuggestion[]|undefined=options.suggestPages?[]:undefined;
  if(options.tunnels&&!options.live&&(options.preview||options.frozen||!options.trustTools||!(options.compileProvider??options.provider)))
    throw Error('Tunnel bindings require live compilation or a trusted MCP compiler');
  if(options.live&&(options.preview||options.frozen)) throw Error('Live compilation cannot be combined with preview or frozen mode');
  // Capture the source before opening live tunnels, which can run user code.
  const session=compilationSession(bundle,true);
  const authorizeRuntimeControl:CompileOptions['authorizeRuntimeControl']=(request,action)=>
    options.live?!!options.evaluateRuntime&&canEvaluateControl(options.runtimeProvider??options.provider,request.domain)&&
      (options.authorizeRuntimeControl?.(request,action)??true):options.authorizeRuntimeControl?.(request,action)??false;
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
  if((options.correlation?.force===true||options.correlation?.recordings!==undefined)&&options.correlation?.off!==true&&!options.live&&!options.preview&&!options.frozen){
    for(const [name,{plans:[plan],authoredSteps}] of session.targets){
      if(plan.executor!=='http')continue;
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

export async function runJourney(path:string,options:Settings & Omit<Runtime,'provider'|'tunnel'> & {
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
  & Pick<CompileSettings,'confirmActions'|'confirmPage'|'onCompiledLines'|'onPageShare'|'sharePage'|'secretSource'|'askUser'|'confirmHttpLook'|'onProgress'|'onWarning'>) {
  if(options.strictReplay!==undefined&&typeof options.strictReplay!=='boolean')throw Error('strictReplay must be a boolean');
  if(options.strictReplay&&!options.frozen)throw Error('Strict replay requires --frozen');
  // Snapshot static bindings before the first await, so the caller cannot swap a
  // reviewed origin mid-run. Managed workers must never invoke local tunnel factories.
  let tunnels:TunnelBindings|undefined=options.assignment&&options.tunnels!==undefined?parseTunnelOrigins(options.tunnels):options.tunnels;
  if(options.plugins?.length){
    if(options.assignment) throw Error('Plugin hooks cannot run in managed workers: remove plugins or run locally');
    options={...options,pluginHooks:await pluginRunner(options)} as typeof options;
  }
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
  const bundle=await hooked('Load',()=>{
    try{return readProject(resolve(path),options.scenario,options.browsers,options.directives,options.load);}
    catch(error){throw options.assignment?withoutAuthoredText(error):error;}
  });
  // A local run stops before traffic on errors. A saved cloud test must not break on a runner update.
  if(options.assignment)for(const problem of bundle.problems)options.onWarning?.(problemPosition(problem));
  else{
    const lines=bundle.problems.map(problem=>describeProblem(problem,bundle.file));
    if(bundle.problems.some(problem=>problem.severity==='error'))throw Object.assign(new InvalidJourney(lines.join('\n')),{problems:bundle.problems});
    for(const line of lines)options.onWarning?.(line);
  }
  // Warn before any provider or compile check can stop the run. A later compile can add runtime steps, so check again then.
  let warned=false;
  if(!options.assignment){const warning=runtimeAiWarning(bundle.plans);if(warning){warned=true;options.onWarning?.(warning);}}
  checkAuthoredDrivers(bundle,options.trustTools);
  if(options.expectedDriver!==undefined)requireControlDriver(bundle,options.expectedDriver);
  const hasControls=bundle.plans.some(plan=>plan.controls?.length);
  const runtime=bundle.plans.some(plan=>plan.controls?.some(node=>(node.mode??'runtime')==='runtime')||plan.resolution.some(step=>step.mode==='runtime'));
  if(options.strictReplay)for(const plan of bundle.plans){
    const path=plan.controls?.find(node=>(node.mode??'runtime')==='runtime')?.path??plan.resolution.find(step=>step.mode==='runtime')?.path;
    if(path){
      const source=plan.sources?.[path];
      const where=plan.name+'.'+path+(source?.file?' ('+source.file+':'+source.path+')':'');
      throw Error('Strict replay cannot evaluate runtime AI at '+where+'. Remove live controls and assertions before replay.');
    }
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
    if(assignment?.captureErrorBodies&&(overrides||assignment.nativeApiEngine||
       tunnels||grant||Object.keys(options.env??{}).length||Object.keys(options.secrets??{}).length))
      throw Error('Managed capture requires isolated frozen HTTP steps without external bindings');
    if(runtime&&assignment?.partition&&(!assignment.broker||assignment.releasedAtUnixMs===undefined))
      throw Error('Partitioned runtime AI requires a managed broker and shared release time');
    if(assignment?.shared&&overrides)throw Error('Shared coordinator requires isolated frozen replay');
    if(assignment&&!grant&&Object.keys(options.secrets??{}).length&&(overrides||assignment.broker||runtime))
      throw Error('Managed secrets require isolated frozen replay without AI providers, tools, debug or project overrides');
    // With a resource grant the only secrets are reviewed MCP tunnel tokens, keyed by tunnel alias.
    if(grant&&(localOverrides||assignment.broker||runtime||
      Object.keys(options.secrets??{}).some(alias=>!Object.hasOwn(grant.origins,alias))||
      !isDeepStrictEqual(grant.origins,tunnels)||sourceRevision!==grant.revision))
      throw Error('Incompatible managed MCP resource grant');
    if(assignment&&tunnels&&!grant&&(overrides||(runtime&&!assignment.broker)))
      throw Error('Managed tunnel origins require isolated frozen replay and a managed broker for runtime AI');
    if(assignment?.broker&&(overrides||(assignment.partition&&assignment.releasedAtUnixMs===undefined)))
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
  if(assignment?.captureErrorBodies){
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
  const evaluator=runtimeProvider??provider;
  if(runtimeProvider&&typeof runtimeProvider.decide!=='function'&&typeof runtimeProvider.decideApi!=='function'&&typeof runtimeProvider.decideControl!=='function')
    throw Error('Evaluator must implement decide or decideApi, or decideControl for AI controls');
  function checkEvaluator(prepared=false){
    if(options.freeRuntime&&prepared&&bundle.plans.some(plan=>resolvedLiveControls(plan).length))
      throw Error('Free runtime does not authorize AI controls. Select an explicitly authorized runtime provider.');
    if(assignment?.broker||options.freeRuntime)return;
    for(const plan of bundle.plans){
      if(prepared&&resolvedLiveControls(plan).length){
        if(typeof evaluator?.decideControl!=='function')throw Error('AI controls require an explicit runtime provider with decideControl.');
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
  // One read of the source, for a browser pass and for the run.
  let read:Promise<Record<string,string>>|undefined;
  const source=options.secretSource,secretSource=source&&(()=>read??=source());
  const generated=await hooked('Compile',()=>prepare(bundle,{tunnel:compilerOrigins(bundle,tunnels),provider,compileProvider,providerId,signal,frozen,scenario:options.scenario,browsers:options.browsers,directives:options.directives,trustTools:options.trustTools,secrets:options.secrets,env:options.env,pluginHooks:options.pluginHooks,confirmActions:options.confirmActions,confirmPage:options.confirmPage,askUser:options.askUser,confirmHttpLook:options.confirmHttpLook,onProgress:options.onProgress,onWarning:options.onWarning,onCompiledLines:options.onCompiledLines,onPageShare:options.onPageShare,sharePage:options.sharePage,secretSource,authorizeRuntimeControl:(request,action)=>!options.strictReplay&&(!!assignment?.broker||(action==='assert'?typeof evaluator?.decideApi==='function':canEvaluateControl(evaluator,request.domain)))}));
  if(secretSource&&!options.secrets)options={...options,secrets:await secretSource()};
  options.onPrepared?.();
  if(generated.length&&!frozen&&!options.allowGenerated&&!options.confirmActions) {
    const review='Review generated actions in '+lockPath(bundle.file)+' for '+generated.join(', ')+'. ';
    if(requiresFreshCompilation(bundle))
      throw Error(review+'Each compile-on-run instruction resolves again on the next run. Use miniperf project freeze after reviewing the lock or explicitly allow fresh actions with --allow-generated.');
    throw Error(review+'Run with --frozen after review, or explicitly opt into --allow-generated.');
  }
  // The compiler can defer an auto assertion. Recheck the resolved permissions
  // before creating any browser, tunnel or evaluator session.
  if(hasControls||bundle.plans.some(plan=>plan.runtimeNodes?.size)){
    const live=bundle.plans.some(plan=>resolvedLiveControls(plan).length>0||!!plan.runtimeNodes?.size);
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
  if(hookSnapshot){
    if(previewJourneyBundle(path).revision!==hookSnapshot.summary.revision)
      throw Error('Reviewed native extension files changed during preparation');
    bundle.plans[0].nativeHookBundle=reviewedNativeHooks(hookSnapshot);
  }
  const datasets=await hooked('Resolve',()=>prepareDatasets(bundle.project,bundle.root,bundle.plans,assignment?.partition));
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
  const tolerates=failRules.length?(kind:string,label:string)=>failRules.some(rule=>rule.tier===kind&&(!rule.label||rule.label===label)):undefined;
  const observations=rules?new ResultAggregator():undefined;
  if(observations) observations.liveWindowMs=liveWindowMs;
  let samples=0;
  // Nothing of this exists for a managed run: its output is a saved log.
  const sample=observations||!assignment?(observation:SampleObservation)=>{
    samples++;
    if(observation.sampleKind==='transaction') observations?.add(observation);
    // A request is selected by its own name. One without an answer has no code, and '0' matches none.
    else if(requestRules&&observation.sampleKind==='request')observations!.add({...observation,
      label:observation.stepLabel??observation.label,stepLabel:undefined,responseCode:observation.responseCode??'0'});
    options.sample?.(observation);
  }:options.sample;
  // Steps are reported by the built-in engine only. Native and browser drivers report errors, not steps.
  const collected=assignment||bundle.plans.some(plan=>plan.driver||plan.browserDriver)?undefined:collectFailures();
  let judged:ReturnType<CriteriaEvaluator['reports']>|undefined;
  const judge=()=>{
    if(!judged&&rules&&observations){
      const criteria=new CriteriaEvaluator(target!.rules);
      criteria.finish(observations);
      judged=criteria.reports();
    }
    return judged??[];
  };
  let monitorRows:ReturnType<NonNullable<Awaited<ReturnType<typeof startMonitors>>>['reports']>=[];
  async function summarize(startedAt:Date){
    const places=new Map(bundle.plans.map(plan=>{
      const paths=new Map<object,string>();
      countSteps(plan.steps,(row,_,path)=>paths.set(row,path));
      return [plan.name,{paths,source:stepSources(plan,bundle.file,collected?readFileSync(bundle.file,'utf8'):'')}];
    }));
    const failures=collected?.list((scenario,step)=>{
      const {paths,source}=places.get(scenario)!;
      const path=paths.get(step)??'steps';
      const found=source(path);
      return {path:'scenarios.'+scenario+'.'+path,file:found?.file??basename(bundle.file),...(found?.line!==undefined&&{line:found.line})};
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
    let saving=false;
    const opened:Runtime['onOutput']=onOutput&&(async writer=>{saving=true;await onOutput(writer);});
    try {
    const report=await withTunnels(bundle,replayBindings,signal,options.profile,async(tunnel,signal)=>{
    const session=options.freeRuntime?await admitFreeRuntime(bundle,options.freeRuntime,signal):undefined;
    try {
      const monitors=bundle.monitors&&await startMonitors(bundle.monitors,{directory:options.directory,signal:signal??new AbortController().signal,
        permissions:options.monitorPermissions,sources:options.monitorSources,partition:assignment?.partition,warning:options.onMonitorWarning,
        ruleOffset:rules?.length});
      const execute=(signal:typeof options.signal)=>executeProject(bundle,{...options,tunnel,signal,provider:session??evaluator,onOutput:opened,sample,tolerates,onStepFailure:collected?.add},
        assignment,datasets,undefined,executeBrowserControls);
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
    if(rules&&observations){
      const reports=judge();
      const index=reports.findIndex(r=>r.triggered||r.unavailable);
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
    return report;
    } finally {
      // Also after a failed step. A summary that cannot be written never replaces the run's own error.
      if(saving&&!assignment)await summarize(startedAt).catch(()=>process.emitWarning('Could not save the run summary.'));
    }
  };
  return assignment?run():withJourneyVerdict(signal,run);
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
