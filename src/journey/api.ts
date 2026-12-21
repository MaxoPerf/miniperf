import {CriteriaEvaluator} from '../criteria.js';
import {liveWindowMs,ResultAggregator,type SampleObservation} from '../results.js';
import {existsSync,readFileSync} from 'node:fs';
import {nativeProjection} from './native-projection.js';
import {loadPlugins,runtimePluginCapabilities} from '../plugins.js';
import {providerHint} from './provider-defaults.js';
import {PluginHookRunner} from '../plugin-hooks.js';
import {nativeDemand} from './native-journey.js';
import {isDeepStrictEqual} from 'node:util';
import {resourceReview} from './resource-review.js';
import {prepareDatasets,profileValues} from './variables.js';
import {runtimeInstruction,runtimeNode} from './runtime-step.js';
import type {LiveReceipt,Evaluator} from './runtime-step.js';
import type {PageSuggestion} from './page-suggestions.js';
import {parseTunnelOrigins,validateTunnels,withTunnels,type TunnelBindings} from './tunnels.js';
import {admitFreeRuntime,freeOrigin,type FreeRuntimeOptions} from './free-runtime.js';
import {bindAssignment,bindManifest,type Assignment} from './managed.js';
import {liveDriver,LiveUnsupported} from './live-compile.js';
import {createTools} from './tools.js';
import {compilationInputs,coordinationDigest} from './dependencies.js';
import {dirname,join,resolve} from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {previewJourneyBundle} from './exchange.js';
import {beginCompilation,compileSteps,lockPath,explainDeferred,compiledRequests,linkCompiledRequests,type CompileOptions} from './compile.js';
import {linkResponses} from './api-autolink.js';
import {estimateRuntime,runtimeAiWarning,sharedBudget} from './decision-budget.js';
import {tunnelNames,toolTunnelNames,origin,bindCredentials} from './tunnels.js';
import {checkProject,executeProject} from './engine.js';
import {beginSavedVerdict} from '../saved-verdict.js';
import {CriteriaExit} from '../run-criteria.js';
import type {LdjsonWriter} from '../ldjson.js';
import type {RunVerdict,StreamHashes} from '../schemas/run-verdict.js';
import {startMonitors,type MonitorRunOptions} from './monitors.js';
import {coordination,fields,explainProject,readProject,summarizeProject,type Project} from './project.js';

type Selection={scenario?:string;browsers?:string[];directives?:string[]};
type Runtime=Parameters<typeof executeProject>[1];
type Provider=Partial<import('./api-runtime.js').ApiRuntimeProvider> & Pick<ReturnType<typeof import('./provider.js').createProvider>,'compile'|'decide'> & {supportsVision?:boolean};
type Settings=Selection & {tunnels?:TunnelBindings;provider?:Provider;compileProvider?:Pick<Provider,'compile'>} & Pick<Runtime,'signal'|'trustTools'|'secrets'|'env'|'judge'> & {providerId?:string;frozen?:boolean};
type CompileSettings=Settings & {
  /** Called at most once, only when a browser driver is first needed. Its result is redacted like other secrets. */
  secretSource?:()=>Promise<Record<string,string>>;evaluateRuntime?:boolean;runtimeProvider?:Evaluator;freeRuntime?:FreeRuntimeOptions;
  onRuntimeReceipt?:(receipt:LiveReceipt)=>void;pluginHooks?:PluginHookRunner;
  /** Installed plugin packages whose `hooks` contributions run at compile events. */
  plugins?:readonly string[];pluginDir?:string;pluginTimeoutMs?:number;suggestPages?:boolean;onQuestion?:import('./questions.js').QuestionHandler;onWarning?:(message:string)=>void;
  /** Unset compiles in a browser only with allowGenerated and sharePage. false is always offline. */
  live?:boolean;sharePage?:boolean;allowGenerated?:boolean;profile?:string;correlation?:{off?:boolean;force?:boolean;recordings?:unknown}} & Pick<CompileOptions,'step'|'until'|'changed'|'preview'|'onProgress'>;

type PlanOptions=Selection & {onPlan?:(executor:string,estimate:ReturnType<typeof estimateRuntime>)=>void;profile?:string;explain?:boolean;showGuidance?:boolean;onWarning?:(message:string)=>void};
export function planJourney(path:string,options:PlanOptions & {explain:true}):ReturnType<typeof explainProject>;
export function planJourney(path:string,options?:PlanOptions):Array<ReturnType<typeof summarizeProject>[number] & Partial<Pick<ReturnType<typeof explainProject>[number],'resolution'|'runtimeAI'|'tunnels'|'pageUses'|'config'>>>;
export function planJourney(path:string,options:PlanOptions={}) {
  if(options.showGuidance&&!options.explain) throw Error('Use --explain with --show-guidance');
  const bundle=readProject(resolve(path),options.scenario,options.browsers,options.directives);
  prepareDatasets(bundle.project,bundle.root,bundle.plans);
  if(options.profile!==undefined)profileValues(bundle.project,options.profile);
  if(options.explain)explainDeferred(bundle);
  const warning=runtimeAiWarning(bundle.plans);if(warning)options.onWarning?.(warning);
  if(options.onPlan)for(const plan of bundle.plans)options.onPlan(plan.executor,estimateRuntime(plan));
  return options.explain?explainProject(bundle,options.showGuidance,options.profile):summarizeProject(bundle);
}

const requiresFreshCompilation=(bundle:Project)=>
  bundle.plans.some(plan=>plan.resolution.some(step=>step.mode==='compile-on-run'));

// The lock is keyed by scenario. Load rows keep their own pacing and worker
// identities, but must agree on every input to the single reviewed decision.
function compilationSession(bundle:Project,explicit=false){
  const batch=beginCompilation(bundle.file);
  const targets=new Map<string,{plans:Project['plans'];inputs:ReturnType<typeof compilationInputs>}>();
  for(const plan of bundle.plans){
    const inputs=compilationInputs(bundle,plan);
    const target=targets.get(plan.name);
    if(!target){
      targets.set(plan.name,{plans:[plan],inputs});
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
  !!options.allowGenerated&&!!options.sharePage&&!Object.keys(options.tunnels??{}).length;

async function prepare(bundle:Project,options:CompileSettings & {suggestions?:PageSuggestion[];tunnel?:Record<string,string>},
  {targets,batch,explicit}=compilationSession(bundle)) {
  if(options.provider&&options.compileProvider) throw Error('Choose a shared provider or separate providers');
  const compiler=options.compileProvider??options.provider;
  if(options.compileProvider&&typeof options.compileProvider.compile!=='function') throw Error('Compiler must implement compile');
  const {step,until,changed,preview,signal,providerId,frozen=false}=options;
  if((step!==undefined||until!==undefined)&&targets.size!==1) throw Error('Select one scenario with --scenario');
  const forced=options.live===true,pass=browserPass(options);
  if(options.onQuestion&&!pass) throw Error('Compiler questions require live compilation');
  if(options.sharePage&&!forced){
    if(preview||frozen) throw Error('--share-page requires --live');
    if(!options.allowGenerated) throw Error('--share-page requires --allow-generated or --live');
  }
  if(options.live&&(preview||frozen)) throw Error('Live compilation cannot be combined with preview or frozen mode');
  if(frozen&&requiresFreshCompilation(bundle))
    throw Error('A compile-on-run instruction requires fresh compilation. For frozen replay, review the lock and use miniperf project freeze to save a separate copy.');
  const generated:string[]=[];
  // One driver per scenario. Auto uses the first browser of a scenario.
  const drivers=new Map<string,ReturnType<typeof liveDriver>>();
  const driver=(plan:Project['plans'][number])=>liveDriver(
    {...bundle,plans:[forced?plan:{...plan,browsers:plan.browsers.slice(0,1)}]},
    {...options,secrets,forced,checkSource:batch.checkSource,evaluator:options.runtimeProvider??options.provider});
  const tools=options.trustTools&&compiler&&!preview&&!frozen?createTools(bundle.project,bundle.root,signal,options.tunnel):undefined;
  let secrets=options.secrets;
  const sensitive=[...Object.values(secrets??{}),...Object.values(options.env??{})];
  const compile=({plans,inputs}:NonNullable<ReturnType<typeof targets.get>>,precheck?:boolean,nodes=new Map<object,ReturnType<typeof runtimeNode>>())=>{
    const [plan]=plans;
    signal.throwIfAborted();
    return compileSteps(plan.steps,{projectTools:bundle.project.tools,trustTools:options.trustTools,pluginHooks:options.pluginHooks,
      ...inputs,explicit,api:plan.executor==='http',sharePage:options.sharePage,allowGenerated:options.allowGenerated,
      evaluateRuntime:options.evaluateRuntime,onWarning:options.onWarning,resolution:plan.resolution,precheck,
      onRuntimeStep:(step,path,mode)=>nodes.set(step,runtimeNode(plan.name,path,mode,plan.executor)),
      live:drivers.get(plan.name),onProgress:options.onProgress,file:bundle.file,scenario:plan.name,frozen,signal,step,until,changed,preview,
      provider:preview?undefined:compiler?.compile?.bind(compiler),providerId,
      toolAccess:tools?names=>tools.aiAccess(names,{phase:'compile',scenario:plan.name},sensitive):undefined,
      onProviderActions:id=>generated.push(plan.name+'.'+id)
    },batch);
  };
  let browsed=false;
  try {
    // Every scenario is checked before the first one sends traffic.
    if(forced) for(const [name,{plans:[plan]}] of targets) drivers.set(name,driver(plan));
    if(pass){
      let unsupported:string|undefined;
      for(const [name,target] of targets){
        const open=await compile(target,true);
        const [plan]=target.plans;
        if(forced||!open.length||plan.executor==='http') continue;
        try {
          const probe=driver(plan);
          // Secrets are asked for only once a browser pass is known to be possible and needed.
          if(options.secretSource&&secrets===options.secrets){
            await probe.close();
            secrets=await options.secretSource();
            sensitive.push(...Object.values(secrets));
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
    for(const [name,target] of targets) {
      const nodes=new Map<object,ReturnType<typeof runtimeNode>>();
      const steps=await compile(target,false,nodes);
      await drivers.get(name)?.finish();
      await drivers.get(name)?.close();
      drivers.delete(name);
      for(const row of target.plans){
        row.steps=steps;
        row.runtimeNodes=nodes;
      }
    }
  } finally {await Promise.all([...Array.from(drivers.values(),live=>live.close()),tools?.close()]);}
  // Live compilation can already have side effects. Check again before publishing the lock.
  if((compiler||browsed)&&!preview&&!frozen){
    const fresh=readProject(bundle.file,options.scenario,options.browsers,options.directives);
    for(const plan of fresh.plans){
      if(JSON.stringify(compilationInputs(fresh,plan))!==JSON.stringify(targets.get(plan.name)?.inputs))
        throw Error('Dependencies changed during compilation. Review and recompile first.');
    }
  }
  signal.throwIfAborted();
  if(!preview&&nativeProjection(bundle))nativeDemand(bundle.plans[0]);
  batch.commit();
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

export type BrokerNode={id:string;mode:string;instruction:string;refs:string[];input?:string;variable?:string};
export async function inspectFrozenPlan(file:string,signal:AbortSignal,brokerNodes?:BrokerNode[],inspection?:{journeyEvidenceEligible?:true}){
  const bundle=readProject(file);
  const {plans,project}=bundle;
  await prepare(bundle,{signal,frozen:true});
  const estimates=plans.map(estimateRuntime);
  // Record the permissions an actual run would need. No providers or tools are created.
  const review=resourceReview();
  const {total,sharedSteps,permissions,browserUsers,journeyEvidenceEligible}=checkProject(bundle,{
    workers:1,trustTools:true,evaluator:true,inspectToolStep:review.visit
  });
  if(plans.some(plan=>plan.executor==='http'&&plan.runtimeNodes?.size&&browserUsers.has(plan)))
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
    brokerNodes.push({id,mode,refs:[],instruction,
      ...(mode==='type'?{input:'worker'}:{}),...(mode==='read'?{variable:'worker'}:{})});
  }
  const executions=plans.map((plan,index)=>({
    name:plan.name,executor:plan.executor,...(plan.driver&&{driver:plan.driver}),browsers:plan.browsers,concurrency:plan.concurrency,
    users:plan.concurrency*plan.browsers.length,...plan.pacing,
    browser:browserUsers.has(plan)||permissions.includes('tools')||permissions.includes('hooks'),
    runtime:!!plan.runtimeNodes?.size,decisions:estimates[index],
    ...(plan.runtimeNodes?.size?{runtimeSteps:[...plan.runtimeNodes.values()]}:{}),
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
  return {version:1 as const,...requirement,executions,users:total,permissions,...(mcpResources?{mcpResources}:{}),decisionBudget:sharedBudget(estimates),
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
  if(options.runtimeProvider&&typeof options.runtimeProvider.decide!=='function')throw Error('Evaluator must implement decide');
  if(options.plugins?.length) options={...options,pluginHooks:await pluginRunner(options)};
  const {pluginHooks,onQuestion}=options;
  if(pluginHooks&&onQuestion) options={...options,onQuestion:(question,signal)=>
    pluginHooks.around('Question',signal,()=>onQuestion(question,signal))};
  const load=()=>readProject(resolve(path),options.scenario,options.browsers,options.directives);
  const bundle=pluginHooks?await pluginHooks.around('Load',options.signal,load):load();
  if(options.live&&bundle.plans.some(plan=>plan.executor==='http'&&plan.resolution.some(row=>row.mode==='runtime')))
    throw Error('Use miniperf run for HTTP response assertions. Live compilation evaluates browser steps.');
  if(options.suggestPages&&!options.live) throw Error('Page suggestions require live compilation');
  const suggestions:PageSuggestion[]|undefined=options.suggestPages?[]:undefined;
  if(options.tunnels&&!options.live&&(options.preview||options.frozen||!options.trustTools||!(options.compileProvider??options.provider)))
    throw Error('Tunnel bindings require live compilation or a trusted MCP compiler');
  if(options.live&&(options.preview||options.frozen)) throw Error('Live compilation cannot be combined with preview or frozen mode');
  const lockBefore=existsSync(lockPath(bundle.file))?readFileSync(lockPath(bundle.file),'utf8'):undefined;
  // Capture the source before opening live tunnels, which can run user code.
  const session=compilationSession(bundle,true);
  const compile=(extra:{tunnel?:Record<string,string>;signal?:AbortSignal;suggestions?:PageSuggestion[]})=>{
    const work=()=>prepare(bundle,{...options,...extra},session);
    return pluginHooks?pluginHooks.around('Compile',extra.signal??options.signal,work):work();
  };
  const generated=options.live?await withTunnels(bundle,options.tunnels,options.signal,options.profile,
    (tunnel,signal)=>compile({tunnel,signal,suggestions})):
    await compile({tunnel:compilerOrigins(bundle,options.tunnels,true)});
  const scenarios=summarizeProject(bundle);
  // Freshly compiled HTTP requests are probed once, so a value an earlier response returns reaches the request that needs it.
  const compiler=options.compileProvider??options.provider;
  const linked={summary:[] as string[],warnings:[] as string[],probes:0,recordings:undefined as unknown};
  if((options.correlation?.force||compiler&&generated.length&&lockBefore!==(existsSync(lockPath(bundle.file))?readFileSync(lockPath(bundle.file),'utf8'):undefined))&&options.correlation?.off!==true&&!options.live&&!options.preview&&!options.frozen){
    for(const name of new Set(bundle.plans.filter(plan=>plan.executor==='http').map(plan=>plan.name))){
      const found=await linkResponses(compiledRequests(bundle.file,name),(compiler??{}) as Parameters<typeof linkResponses>[1],options.signal,{recordings:options.correlation?.recordings});
      if(found.recordings)linked.recordings=found.recordings;
      if(found.links.length)linkCompiledRequests(bundle.file,name,found.links);
      linked.summary.push(...found.summary);
      linked.warnings.push(...found.warnings);
      linked.probes+=found.probes;
    }
  }
  return {steps:scenarios.reduce((n,s)=>n+s.steps,0),scenarios,generated,...(suggestions?{suggestions}:{}),...(linked.probes||linked.summary.length||linked.warnings.length?{linked}:{})};
}

export async function runJourney(path:string,options:Settings & Omit<Runtime,'provider'|'tunnel'> & {pluginHooks?:PluginHookRunner;projectRevision?:string;freeRuntime?:FreeRuntimeOptions;runtimeProvider?:Runtime['provider'];allowGenerated?:boolean;assignment?:Assignment;
  /** Explicit grants for command, ssh, credential bindings and plugin monitors. */
  monitorPermissions?:readonly string[];monitorSources?:MonitorRunOptions['sources'];onMonitorWarning?:(message:string)=>void;onWarning?:(message:string)=>void;
  /** Installed plugin packages whose `hooks` contributions run at project events. Local runs only. */
  plugins?:readonly string[];pluginDir?:string;pluginTimeoutMs?:number}) {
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
  const bundle=await hooked('Load',()=>readProject(resolve(path),options.scenario,options.browsers,options.directives));
  if(!options.assignment){const warning=runtimeAiWarning(bundle.plans);if(warning)options.onWarning?.(warning);}
  if(options.assignment?.partition!==undefined&&(!options.frozen||options.browsers!==undefined))
    throw Error('Worker partitions require frozen replay with project browsers');
  const rules=bundle.criteria;
  if(rules && (options.scenario!==undefined||options.browsers!==undefined||options.directives!==undefined)) throw Error('Journey criteria require the complete project without execution overrides');
  if(rules && (options.assignment?.partition?.count??1)>1) throw Error('Journey criteria require one worker');
  const assignment=options.assignment?await bindAssignment(bundle,options.assignment):undefined;
  if(bundle.plans.some(plan=>plan.driver)){
    if(!assignment&&!options.allowGenerated)
      throw Error('Review the native HTTP plan and use --allow-generated to launch the selected driver');
    if(options.debug||options.trustTools&&bundle.project.hooks||assignment&&options.trustTools||options.profile||options.tunnels||options.browserEndpoint||Object.keys(options.env??{}).length||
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
  const runtime=bundle.plans.some(plan=>plan.resolution.some(step=>step.mode==='runtime'));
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
  if(runtimeProvider&&typeof runtimeProvider.decide!=='function'&&typeof runtimeProvider.decideApi!=='function')
    throw Error('Evaluator must implement decide or decideApi');
  function checkEvaluator(prepared=false){
    if(assignment?.broker||options.freeRuntime)return;
    for(const plan of bundle.plans){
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
    if(runtime)checkEvaluator();
  });
  const generated=await hooked('Compile',()=>prepare(bundle,{tunnel:compilerOrigins(bundle,tunnels),provider,compileProvider,providerId,signal,frozen,scenario:options.scenario,browsers:options.browsers,directives:options.directives,trustTools:options.trustTools,secrets:options.secrets,env:options.env,pluginHooks:options.pluginHooks}));
  if(generated.length&&!frozen&&!options.allowGenerated) {
    const review='Review generated actions in '+lockPath(bundle.file)+' for '+generated.join(', ')+'. ';
    if(requiresFreshCompilation(bundle))
      throw Error(review+'Each compile-on-run instruction resolves again on the next run. Use miniperf project freeze after reviewing the lock or explicitly allow fresh actions with --allow-generated.');
    throw Error(review+'Run with --frozen after review, or explicitly opt into --allow-generated.');
  }
  // The compiler can defer an auto assertion. Recheck the resolved permissions
  // before creating any browser, tunnel or evaluator session.
  if(bundle.plans.some(plan=>plan.runtimeNodes?.size)){
    checkRuntimeAccess(true);
    checkEvaluator(true);
    if(bundle.plans.some(plan=>plan.executor==='http'&&plan.runtimeNodes?.size))
      checkProject(bundle,{workers:assignment?.partition?.count??1,coordinated:!!assignment?.shared,trustTools:options.trustTools,evaluator:true});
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
  let replayBindings=tunnels;
  if(sourceTools.size&&tunnels){
    const used=new Set(bundle.plans.flatMap(plan=>tunnelNames(bundle,plan,options.profile)));
    replayBindings=Object.fromEntries(Object.entries(tunnels).filter(([name])=>!sourceTools.has(name)||used.has(name)));
  }
  // Local results keep their verdict for later inspection, as configuration runs do.
  let saved:{streams:()=>StreamHashes;publish:Awaited<ReturnType<typeof beginSavedVerdict>>}|undefined;
  const onOutput=assignment?undefined:async(writer:LdjsonWriter)=>{
    saved={streams:()=>writer.streamHashes(),publish:await beginSavedVerdict(writer.kpiPath,writer.errorPath)};
  };
  async function retain(verdict:RunVerdict){
    try {await saved?.publish?.(verdict,saved.streams());}
    catch {process.stderr.write('Could not retain the original run verdict.\n');}
  }
  const observations=rules?new ResultAggregator():undefined;
  if(observations) observations.liveWindowMs=liveWindowMs;
  const sample=observations?(observation:SampleObservation)=>{
    if(observation.sampleKind==='transaction') observations.add(observation);
    options.sample?.(observation);
  }:options.sample;
  const run=()=>withTunnels(bundle,replayBindings,signal,options.profile,async(tunnel,signal)=>{
    const session=options.freeRuntime?await admitFreeRuntime(bundle,options.freeRuntime,signal):undefined;
    try {
      const monitors=bundle.monitors&&await startMonitors(bundle.monitors,{directory:options.directory,signal:signal??new AbortController().signal,
        permissions:options.monitorPermissions,sources:options.monitorSources,partition:assignment?.partition,warning:options.onMonitorWarning});
      const execute=(signal:typeof options.signal)=>executeProject(bundle,{
        ...options,tunnel,signal,provider:session??evaluator,onOutput,sample
      },assignment,datasets);
      if(!monitors) return await execute(signal);
      let report;
      try {report=await execute(AbortSignal.any([...(signal?[signal]:[]),monitors.signal]));}
      catch(error){
        // Cleanup problems must not replace the failure that ended the run.
        const verdict=await monitors.finish(true).catch(()=>{options.onMonitorWarning?.('Monitor cleanup failed');});
        throw verdict??error;
      }
      const failure=await monitors.finish(false);
      if(failure) throw failure;
      return report;
    } finally {
      if(session) await session.close().catch(()=>process.emitWarning('Free runtime session closure was not confirmed. It will expire automatically.'));
    }
  });
  try {
    const report=await run();
    if(rules&&observations){
      const criteria=new CriteriaEvaluator(rules);
      criteria.finish(observations);
      const reports=criteria.reports();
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
    await retain({status:'completed',exit_code:0,reason:'completed'});
    return report;
  } catch(error) {
    await retain(error instanceof CriteriaExit&&error.exitCode===3?
      {status:'failed',exit_code:3,reason:'criterion_failed',criterion:error.position}:
      options.signal.aborted?{status:'interrupted',exit_code:1,reason:'interrupt'}:
      {status:'failed',exit_code:1,reason:'run_error'});
    throw error;
  }
}
