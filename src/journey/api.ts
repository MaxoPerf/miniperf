import {nativeProjection} from './native-projection.js';
import {nativeDemand} from './native-journey.js';
import {isDeepStrictEqual} from 'node:util';
import {resourceReview} from './resource-review.js';
import {prepareDatasets} from './variables.js';
import {runtimeInstruction,runtimeNode} from './runtime-step.js';
import type {LiveReceipt,Evaluator} from './runtime-step.js';
import type {PageSuggestion} from './page-suggestions.js';
import {parseTunnelOrigins,validateTunnels,withTunnels,type TunnelBindings} from './tunnels.js';
import {admitFreeRuntime,freeOrigin,type FreeRuntimeOptions} from './free-runtime.js';
import {bindAssignment,bindManifest,type Assignment} from './managed.js';
import {liveDriver} from './live-compile.js';
import {createTools} from './tools.js';
import {compilationInputs,coordinationDigest} from './dependencies.js';
import {dirname,join,resolve} from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {previewJourneyBundle} from './exchange.js';
import {beginCompilation,compileSteps,deterministic,lockPath,explainDeferred,type CompileOptions} from './compile.js';
import {estimateRuntime,sharedBudget} from './decision-budget.js';
import {tunnelNames,toolTunnelNames,origin} from './tunnels.js';
import {checkProject,executeProject} from './engine.js';
import {coordination,countSteps,fields,explainProject,readProject,summarizeProject,type Project} from './project.js';

type Selection={scenario?:string;browsers?:string[];directives?:string[]};
type Runtime=Parameters<typeof executeProject>[1];
type Provider=Partial<import('./api-runtime.js').ApiRuntimeProvider> & Pick<ReturnType<typeof import('./provider.js').createProvider>,'compile'|'decide'> & {supportsVision?:boolean};
type Settings=Selection & {tunnels?:TunnelBindings;provider?:Provider;compileProvider?:Pick<Provider,'compile'>} & Pick<Runtime,'signal'|'trustTools'|'secrets'|'env'> & {providerId?:string;frozen?:boolean};
type CompileSettings=Settings & {evaluateRuntime?:boolean;runtimeProvider?:Evaluator;freeRuntime?:FreeRuntimeOptions;
  onRuntimeReceipt?:(receipt:LiveReceipt)=>void;suggestPages?:boolean;onQuestion?:import('./questions.js').QuestionHandler;live?:boolean;sharePage?:boolean;allowGenerated?:boolean;profile?:string} & Pick<CompileOptions,'step'|'until'|'changed'|'preview'|'onProgress'>;

type PlanOptions=Selection & {onPlan?:(executor:string,estimate:ReturnType<typeof estimateRuntime>)=>void;profile?:string;explain?:boolean;showGuidance?:boolean};
export function planJourney(path:string,options:PlanOptions & {explain:true}):ReturnType<typeof explainProject>;
export function planJourney(path:string,options?:PlanOptions):Array<ReturnType<typeof summarizeProject>[number] & Partial<Pick<ReturnType<typeof explainProject>[number],'resolution'|'runtimeAI'|'tunnels'|'pageUses'>>>;
export function planJourney(path:string,options:PlanOptions={}) {
  if(options.showGuidance&&!options.explain) throw Error('Use --explain with --show-guidance');
  const bundle=readProject(resolve(path),options.scenario,options.browsers,options.directives);
  prepareDatasets(bundle.project,bundle.root,bundle.plans);
  if(options.explain)explainDeferred(bundle);
  if(options.onPlan)for(const plan of bundle.plans)options.onPlan(plan.executor,estimateRuntime(plan));
  return options.explain?explainProject(bundle,options.showGuidance,options.profile):summarizeProject(bundle);
}

const requiresFreshCompilation=(bundle:Project)=>
  bundle.plans.some(plan=>plan.resolution.some(step=>step.mode==='compile-on-run'));

// HTTP and browser rows can share deterministic actions. Runtime decisions
// (including auto instructions a provider may defer) need different evidence.
function needsExecutor(plan:Project['plans'][number]){
  if(plan.resolution.some(row=>row.mode==='runtime'))return true;
  let ambiguous=false;
  countSteps(plan.steps,step=>{
    if(step.ai===undefined)return;
    const ai=typeof step.ai==='string'?{instruction:step.ai}:fields(step.ai,'ai');
    if(ai.compiled===undefined&&(typeof ai.instruction!=='string'||!deterministic(ai.instruction.trim())))
      ambiguous=true;
  });
  return ambiguous;
}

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
    const mixed=(first.executor==='http')!==(plan.executor==='http');
    if((mixed&&needsExecutor(plan))||!isDeepStrictEqual(first.resolution,plan.resolution)||
      JSON.stringify([first.steps,target.inputs])!==JSON.stringify([plan.steps,inputs]))
      throw Error(plan.name+': incompatible executions. Use separate scenarios for different executors or compilation inputs.');
    target.plans.push(plan);
  }
  return {targets,batch,explicit};
}

async function prepare(bundle:Project,options:CompileSettings & {suggestions?:PageSuggestion[];tunnel?:Record<string,string>},
  {targets,batch,explicit}=compilationSession(bundle)) {
  if(options.provider&&options.compileProvider) throw Error('Choose a shared provider or separate providers');
  const compiler=options.compileProvider??options.provider;
  if(options.compileProvider&&typeof options.compileProvider.compile!=='function') throw Error('Compiler must implement compile');
  const {step,until,changed,preview,signal,providerId,frozen=false}=options;
  if((step!==undefined||until!==undefined)&&targets.size!==1) throw Error('Select one scenario with --scenario');
  if(options.onQuestion&&!options.live) throw Error('Compiler questions require live compilation');
  if(options.sharePage&&!options.live) throw Error('--share-page requires --live');
  if(options.live&&(preview||frozen)) throw Error('Live compilation cannot be combined with preview or frozen mode');
  if(frozen&&requiresFreshCompilation(bundle))
    throw Error('A compile-on-run instruction requires fresh compilation. For frozen replay, review the lock and use miniperf project freeze to save a separate copy.');
  const generated:string[]=[];
  const live=options.live?liveDriver(
    {...bundle,plans:Array.from(targets.values(),t=>t.plans[0])},
    {...options,checkSource:batch.checkSource,evaluator:options.runtimeProvider??options.provider}
  ):undefined;
  const tools=options.trustTools&&compiler&&!preview&&!frozen?createTools(bundle.project,bundle.root,signal,options.tunnel):undefined;
  const sensitive=[...Object.values(options.secrets??{}),...Object.values(options.env??{})];
  try {
    for(const {plans,inputs} of targets.values()) {
      const [plan]=plans;
      signal.throwIfAborted();
      const nodes=new Map<object,ReturnType<typeof runtimeNode>>();
      const steps=await compileSteps(plan.steps,{projectTools:bundle.project.tools,trustTools:options.trustTools,
        ...inputs,explicit,
        onRuntimeStep:(step,path,mode)=>nodes.set(step,runtimeNode(plan.name,path,mode,plan.executor)),
        live,onProgress:options.onProgress,file:bundle.file,scenario:plan.name,frozen,signal,step,until,changed,preview,
        provider:preview?undefined:compiler?.compile?.bind(compiler),providerId,
        toolAccess:tools?names=>tools.aiAccess(names,{phase:'compile',scenario:plan.name},sensitive):undefined,
        onProviderActions:id=>generated.push(plan.name+'.'+id)
      },batch);
      for(const row of plans){
        row.steps=steps;
        row.runtimeNodes=nodes;
      }
    }
  } finally {await Promise.all([live?.close(),tools?.close()]);}
  // Live compilation can already have side effects. Check again before publishing the lock.
  if((compiler||live)&&!preview&&!frozen){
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
  if(inspection&&journeyEvidenceEligible&&!executions.some(e=>e.tunnels.length||e.runtime))inspection.journeyEvidenceEligible=true;
  const requirement=coordination(project,sharedSteps.size>0);
  const localOnly=Boolean(project.hooks||project.tools||project.mcp);
  const ceiling=executions.reduce((limit,e)=>Math.min(limit,e.users),10000);
  // Keep the independent limit for older callers. Only a certified shared
  // supervisor may use the additional capacity, never an unbound partition.
  const coordinated=requirement.coordination&&!localOnly&&ceiling>1&&!executions.some(e=>e.runtime);
  return {version:1 as const,...requirement,executions,users:total,permissions,...(mcpResources?{mcpResources}:{}),decisionBudget:sharedBudget(estimates),
    maxWorkers:localOnly||requirement.coordination?1:ceiling,
    ...(coordinated?{coordinatedMaxWorkers:ceiling}:{})};
}

// Offline compilers can use a ready MCP endpoint. Only live compilation or
// execution owns the lifecycle of a temporary public tunnel.
function compilerOrigins(bundle:Project,bindings:TunnelBindings={},strict=false){
  if(!Object.keys(bindings).length)return;
  const aliases=new Set(bundle.plans.flatMap(plan=>[...toolTunnelNames(bundle.project,plan)]));
  const result:Record<string,string>=Object.create(null);
  for(const [name,value] of Object.entries(bindings)){
    if(aliases.has(name)&&typeof value==='string')result[name]=origin(value,name);
    else if(strict)throw Error('Tunnel bindings require live compilation unless binding a ready MCP tunnel');
  }
  return Object.freeze(result);
}

export async function compileJourney(path:string,options:CompileSettings) {
  if(options.evaluateRuntime!==undefined&&typeof options.evaluateRuntime!=='boolean')throw Error('evaluateRuntime must be a boolean');
  if(options.evaluateRuntime&&options.live!==true)throw Error('Use --evaluate-runtime with compile --live');
  if((options.runtimeProvider||options.freeRuntime)&&!options.evaluateRuntime)
    throw Error('Runtime providers require run or compile --live --evaluate-runtime');
  if(options.provider&&options.runtimeProvider)throw Error('Choose a shared provider or separate providers');
  if(options.freeRuntime){
    if(options.provider||options.runtimeProvider)throw Error('Free runtime requires a separate compiler and no other evaluator');
    freeOrigin(options.freeRuntime.origin);
  }
  if(options.runtimeProvider&&typeof options.runtimeProvider.decide!=='function')throw Error('Evaluator must implement decide');
  const bundle=readProject(resolve(path),options.scenario,options.browsers,options.directives);
  if(options.live&&bundle.plans.some(plan=>plan.executor==='http'&&plan.resolution.some(row=>row.mode==='runtime')))
    throw Error('Use miniperf run for HTTP response assertions. Live compilation evaluates browser steps.');
  if(options.suggestPages&&!options.live) throw Error('Page suggestions require live compilation');
  const suggestions:PageSuggestion[]|undefined=options.suggestPages?[]:undefined;
  if(options.tunnels&&!options.live&&(options.preview||options.frozen||!options.trustTools||!(options.compileProvider??options.provider)))
    throw Error('Tunnel bindings require live compilation or a trusted MCP compiler');
  if(options.live&&(options.preview||options.frozen)) throw Error('Live compilation cannot be combined with preview or frozen mode');
  // Capture the source before opening live tunnels, which can run user code.
  const session=compilationSession(bundle,true);
  const generated=options.live?await withTunnels(bundle,options.tunnels,options.signal,options.profile,
    (tunnel,signal)=>prepare(bundle,{...options,tunnel,signal,suggestions},session)):
    await prepare(bundle,{...options,tunnel:compilerOrigins(bundle,options.tunnels,true)},session);
  const scenarios=summarizeProject(bundle);
  return {steps:scenarios.reduce((n,s)=>n+s.steps,0),scenarios,generated,...(suggestions?{suggestions}:{})};
}

export async function runJourney(path:string,options:Settings & Omit<Runtime,'provider'|'tunnel'> & {projectRevision?:string;freeRuntime?:FreeRuntimeOptions;runtimeProvider?:Runtime['provider'];allowGenerated?:boolean;assignment?:Assignment}) {
  const revision=options.projectRevision;
  if(revision!==undefined){
    if(!options.frozen||options.assignment)throw Error('Project revision requires a local frozen run');
    if(typeof revision!=='string'||!/^[a-f0-9]{64}$/.test(revision)||previewJourneyBundle(path).revision!==revision)
      throw Error('Project revision mismatch. Review the current project before running.');
  }
  if(options.assignment&&options.scenario!==undefined) throw Error('Managed runs require all assigned scenarios');
  const sourceRevision=options.assignment?.resourceGrant!==undefined?previewJourneyBundle(path).revision:undefined;
  const bundle=readProject(resolve(path),options.scenario,options.browsers,options.directives);
  if(options.assignment?.partition!==undefined&&(!options.frozen||options.browsers!==undefined))
    throw Error('Worker partitions require frozen replay with project browsers');
  // Snapshot static bindings before the asynchronous manifest read. Managed
  // workers must never invoke local tunnel factories.
  const tunnels=options.assignment&&options.tunnels!==undefined?parseTunnelOrigins(options.tunnels):options.tunnels;
  const assignment=options.assignment?await bindAssignment(bundle,options.assignment):undefined;
  if(bundle.plans.some(plan=>plan.driver)){
    if(!assignment&&!options.allowGenerated)
      throw Error('Review the native HTTP plan and use --allow-generated to launch the selected driver');
    if(options.debug||options.trustTools||options.profile||options.tunnels||Object.keys(options.env??{}).length||
       Object.keys(options.secrets??{}).length)
      throw Error('Native HTTP drivers require literal requests without debug, tools, tunnels or external bindings');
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
    if(assignment?.captureErrorBodies&&(overrides||assignment.broker||runtime||assignment.shared||assignment.nativeApiEngine||
       tunnels||grant||Object.keys(options.env??{}).length||Object.keys(options.secrets??{}).length))
      throw Error('Managed capture requires isolated frozen HTTP steps without external bindings or runtime AI');
    if(runtime&&assignment?.partition&&(!assignment.broker||assignment.releasedAtUnixMs===undefined))
      throw Error('Partitioned runtime AI requires a managed broker and shared release time');
    if(assignment?.shared&&overrides)throw Error('Shared coordinator requires isolated frozen replay');
    if(assignment&&!grant&&Object.keys(options.secrets??{}).length&&(overrides||assignment.broker||runtime))
      throw Error('Managed secrets require isolated frozen replay without AI providers, tools, debug or project overrides');
    if(grant&&(localOverrides||assignment.broker||runtime||Object.keys(options.secrets??{}).length||
      !isDeepStrictEqual(grant.origins,tunnels)||sourceRevision!==grant.revision))
      throw Error('Incompatible managed MCP resource grant');
    if(assignment&&tunnels&&!grant&&(overrides||(runtime&&!assignment.broker)))
      throw Error('Managed tunnel origins require isolated frozen replay and a managed broker for runtime AI');
    if(assignment?.broker&&(overrides||(assignment.partition&&assignment.releasedAtUnixMs===undefined)))
      throw Error('Runtime broker requires isolated frozen replay without provider or project overrides');
  }
  checkRuntimeAccess(runtime);
  if(assignment?.captureErrorBodies){
    const {bindings}=previewJourneyBundle(path);
    if(bindings.env.length||bindings.secret.length||bundle.plans.some(plan=>tunnelNames(bundle,plan).length))
      throw Error('Managed capture does not support project bindings');
  }
  // Generated steps replace AI grants. A frozen local replay may no longer
  // need the compiler's server. Managed assignments always validate up front.
  const sourceTools=assignment?new Set<string>():new Set(bundle.plans.flatMap(plan=>[...toolTunnelNames(bundle.project,plan)]));
  if(!options.frozen||!sourceTools.size)validateTunnels(bundle,tunnels,options.profile,!!assignment);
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
        if(typeof evaluator?.decide!=='function')throw Error('Runtime AI requires an explicit --provider or --runtime-provider');
        if(evaluator.supportsVision===false)throw Error('Runtime AI requires a visual provider');
      }
    }
  }
  if(runtime)checkEvaluator();
  const generated=await prepare(bundle,{tunnel:compilerOrigins(bundle,tunnels),provider,compileProvider,providerId,signal,frozen,scenario:options.scenario,browsers:options.browsers,directives:options.directives,trustTools:options.trustTools,secrets:options.secrets,env:options.env});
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
  const datasets=prepareDatasets(bundle.project,bundle.root,bundle.plans,assignment?.partition);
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
  return withTunnels(bundle,replayBindings,signal,options.profile,async(tunnel,signal)=>{
    const session=options.freeRuntime?await admitFreeRuntime(bundle,options.freeRuntime,signal):undefined;
    try {
      return await executeProject(bundle,{...options,tunnel,signal,provider:session??evaluator},assignment,datasets);
    } finally {
      if(session) await session.close().catch(()=>process.emitWarning('Free runtime session closure was not confirmed. It will expire automatically.'));
    }
  });
}
