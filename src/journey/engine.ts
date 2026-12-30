import {AsyncLocalStorage} from 'node:async_hooks';
import {basedURL,requestValue} from './yaml-keys.js';
import {controlEffects} from './owner-review.js';
import {compiledOperation} from './compile.js';
import {managedOperations} from './managed-operations.js';
import {runtimeRequestGrant} from './api-request-intent.js';
import {formMasks} from './form-masks.js';
import {controlReceiptIdentity,controlTerminal} from './control-receipt.js';
import {controlNode,childSlots,controlInstruction,preparedControl,preparedHttpAssertion,replyStep} from './control.js';
import {captureGate,failurePreview,journeyEvidence,maskExchange,safeJourneyLabel,secretForms,watchFailedPages,type FailurePreview,type WireExchange} from './http-evidence.js';
import {labelBook,labelValues,oneLine,renderLabel} from './labels.js';
import {nativeProjection} from './native-projection.js';
import {providerHint} from './provider-defaults.js';
import {executeNativeJourney} from './native-journey.js';
import {resourceReview} from './resource-review.js';
import {runtimeTools} from './runtime-tools.js';
import {runsScript,scriptAccess} from './script-vars.js';
import {SharedOperations} from './shared-operations.js';
import {connectShared} from './coordinator.js';
import {traceSession} from './trace.js';
import {brokerApiStep,brokerStep,openControlVisit} from './broker.js';
import {apiAllow,compiledApiAssertion,evaluateApiRuntime,evaluateApiControl,type ApiRuntimeMode,type ApiRuntimeProvider} from './api-runtime.js';
import {AssertionError} from 'node:assert';
import {resolveJudgeSettings,type JudgeContext} from './judge.js';
import {judgeResponse,splitJudge} from './judge-step.js';
import {interruption,isStepFailure,outcomeWriter,skipSteps,type JourneyOutcome} from './outcomes.js';
import {RuntimeFailure,type RuntimeOptions} from './runtime.js';
import {checkLoop,createLoop,withLoopScope} from './loops.js';
import {aiAccount,budgetCounter,decisionClock,decisionsPerRun,decisionsPerStep} from './decision-budget.js';
import {evidenceKey,runtimeGate,sampledOutReceipt,type RuntimeAiPolicy} from './runtime-sampling.js';
import type {ActiveControlRegistry} from '../controls/registry.js';
import {lifecycle,validateHooks} from './hooks.js';
import {uploadFiles,protoFiles,localFile,projectFile,coordinationDigest} from './dependencies.js';
import {journeyPool} from './pool.js';
import {stepEventWriter} from './step-events.js';
import {MixedState} from './mixed-load.js';
import {journeyParts} from './builtin-parts.js';
import {createPacer,journeyActor,pacerControls,parseThinkTime} from './pacing.js';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {join} from 'node:path';
import {appendFile,mkdir,writeFile} from 'node:fs/promises';
import {LdjsonWriter} from '../ldjson.js';
import type {SampleObservation} from '../results.js';
import {condition} from './conditions.js';
import {masker,noteFailure,rowMessage,thrownMasker} from './failures.js';
import {isObject} from '../plan.js';
import {browserActions,sharedFields,type SharedAction} from './declarations.js';
import {createRequestParts,pluginSteps,protocolRequest,type ProtocolKind} from './protocols.js';
import {inspectors,type RequestParts} from './http-transport.js';
import {supportsControlEvidence,checkBrowserKeys,checkStepAction,sharedAction,type ActionKind,browserConfiguration,requiresBrowser,fields,list,positive,only,type Fields,type Journey,type Project} from './project.js';
import {transactionOnly} from './criteria.js';
import {assign,createVariables,DatasetExhausted,MissingVariable,prepareDatasets,interpolate,resetNames,resetVariables,resolvedDuration} from './variables.js';
import {createTools} from './tools.js';
import {checkQueryNames,checkedRequest,toolEvidence,type HttpRuntimeEvidence} from './http.js';
import {prepareRequest} from './http-prepare.js';
import {headerLayers,mergeRequestHeaders,ruleTarget} from './header-rules.js';
import {BrowserSelectionError,launchBrowser,readyBrowser,validateBrowser} from './browser.js';
import {healDefaults} from './flows.js';
import type {Rung} from './heal.js';
import {runtimeNode,runtimeOperationBinding,checkRuntimeStep,checkStepTools,stepTools,runRuntimeStep,runControlStep,runtimeInstruction,type Evaluator} from './runtime-step.js';
import {afterStep} from './deterministic-replay.js';
import type {Awaitable,Scheduler,SchedulerFactory} from '@maxoperf/miniperf-sdk';
import {pluginRefs,whereIs,type EngineParts} from './engine-parts.js';
import {journeyOutputs} from './journey-outputs.js';
import {bounded,defaultPartLimitMs} from './part-limits.js';
import {miniperf} from '../command.js';
import {harmlessScript} from './line-steps.js';

// Step-level heal settings in authored snake_case; absent means the permissive default.
function healFromStep(value:unknown){
  const h=(value&&typeof value==='object'?value:{}) as Record<string,unknown>;
  return {maxAttempts:typeof h.max_attempts==='number'?h.max_attempts:healDefaults.maxAttempts,
    confidence:typeof h.confidence==='number'?h.confidence:healDefaults.confidence,
    reviewDiff:typeof h.review_diff==='boolean'?h.review_diff:healDefaults.reviewDiff};
}

/** One thread of a run on several cores. It runs its share of the users and writes no files. */
export interface Core {
  partition:{index:number;count:number};
  /** Shared by all threads. Two numbers for each execution, see `createPacer`. */
  slots:BigInt64Array;
  add:(sample:SampleObservation)=>Promise<number>;
  outcome:ReturnType<typeof outcomeWriter>['record'];
  failed:(execution:number,slot:number,error:{name:string;message:string})=>void;
  /** Resolves with the common start time of all threads. */
  ready:(controls:import('@maxoperf/miniperf-sdk').NativeControlRegistration['capabilities'][])=>Promise<number>;
  /** A plugin failed for the whole run: every thread stops its new iterations. */
  broken:(error:Error)=>void;
  /** The live counts of one execution, which a scheduler's own snapshot may only give later. */
  pacer:(execution:number,snapshot:ReturnType<typeof createPacer>['snapshot'])=>void;
  /** Set while the parent is behind. Users wait for it before their next step. */
  held:()=>Promise<void>|undefined;
  /** A failed request with its preview: the thread keeps a few per error and sends them with its next batch. Set when the run captures. */
  exchange?:(sample:SampleObservation,preview:FailurePreview)=>void;
}

interface RunOptions {
  /** Rows carry the executor of the plan. Set on every thread of a platform run, where only the main thread has the assignment. */
  planExecutor?:boolean;
  /** A platform started this run, on every thread: a text body gets no content type of its own. */
  platformRun?:boolean;
  /** Internal: this process is one thread of a run on several cores. */
  core?:Core;
  /** Internal: a thread sends its failed exchanges to the process that writes them. */
  capture?:boolean;
  /** Internal: `run` runs the users on `count` threads, and this process only writes. */
  spread?:{count:number;run:(host:{runId:string;signal:AbortSignal;writer:LdjsonWriter;record:Core['outcome'];
    /** Hands a failed exchange of a thread to the one store. Set when the run captures. */
    exchange?:(sample:SampleObservation,preview:FailurePreview)=>void;
    output?:(sample:SampleObservation)=>Promise<unknown>})=>
    Promise<{users:number;completed:number;failed:number;cancelled:number;failedIterations:number}>};
  /** Run-level frozen replay: browser steps never enter the AI fallback rungs. */
  frozen?:boolean;
  onWarning?:(message:string)=>void;
  /** Plugin hook contributions resolved by the host. */
  pluginHooks?:import('../plugin-hooks.js').PluginHookRunner;
  debug?:{
    scripts?:boolean;
    /** Runs on the selected plans before any traffic. */
    check?:(plans:Journey[])=>void;
    fixture?:NonNullable<Parameters<typeof launchBrowser>[4]>;
    beforeStep:(index:number,page:import('playwright-core').Page|undefined,position:string,step:Fields,scope:Fields)=>Promise<void>;
    afterStep:(scope:Fields)=>void;
    opened?:(page:import('playwright-core').Page)=>void;
  };
  directory:string;
  tunnel?:Record<string,string>;
  /** Attach browser steps to a running browser instead of the project's own setting. The URL may be a secret. */
  browserEndpoint?:{wsEndpoint:string}|{cdp:string};
  controls?:ActiveControlRegistry;
  /** Stop admitting iterations. The regular signal still cancels work in flight. */
  drainSignal?:AbortSignal;
  /** How long a stopped, drained or resized-away user may finish before its own work is cancelled. */
  drainGraceMs?:number;
  maxResponseBytes?:number;
  /** `run --deterministic`: recorded network, frozen clock and randomness, baseline screenshots. */
  deterministic?:import('./deterministic-replay.js').DeterministicRun;
  signal:AbortSignal;
  profile?:string;
  secrets?:Record<string,string>;
  env?:Record<string,string>;
  trustTools?:boolean;
  provider?:Partial<Evaluator & ApiRuntimeProvider> & {decideControl?:(instruction:string,evidence:unknown,signal:AbortSignal)=>Promise<unknown>};
  /** Judge providers and credentials for `judge:` steps. With none, a judge step fails as judge_unavailable. */
  judge?:Pick<JudgeContext,'credentials'|'defaultJudge'|'endpoint'|'createProvider'>;
  onRuntimeReceipt?:(receipt:import('./runtime-step.js').ReplayReceipt)=>void;
  /** Once the result files exist, before any traffic. */
  onOutput?:(writer:LdjsonWriter)=>Promise<void>;
  /** Once per execution after run setup and before dispatching scenario workers. */
  onExecutionStart?:()=>void;
  onJourneyOutcome?:(event:JourneyOutcome)=>void;
  /** Virtual users running now, and those that ended early after a failed step. */
  onUsers?:(active:number,stopped:number)=>void;
  /** True when a `fail` rule counts this sample. A step that fails inside one does not end its user. */
  tolerates?:(sampleKind:'transaction'|'request',label:string)=>boolean;
  sample?:(sample:SampleObservation)=>void;
  /** Append one line per step start and end to this file, for a live view. */
  stepEvents?:string;
  /** Loaded engine plugins. Required when the project names any. */
  parts?:EngineParts;
  /** The run id, when the caller already gave it to a plugin. */
  runId?:string;
  /** Time limit of one plugin call. */
  pluginTimeoutMs?:number;
  /** A local run collects why its steps failed. */
  onStepFailure?:(event:import('./failures.js').FailureEvent)=>void;
}
function sharedTimeout(spec:Fields) {
  if (spec.timeout!==undefined && spec.timeoutMs!==undefined) throw Error('Use either timeout or timeoutMs');
  return positive(spec.timeoutMs??resolvedDuration(spec.timeout??'30s','shared timeout'),'timeoutMs',2147483647);
}

function checkShared(action:SharedAction,spec:Fields) {
  const allowed=sharedFields[action];
  only(spec,allowed,action);
  const name=spec[allowed[0]];
  if(typeof name!=='string'||!name.trim()) throw Error(action+' requires '+allowed[0]);
  if(allowed.includes('value')&&!Object.hasOwn(spec,'value')) throw Error(action+' requires value');
  if(allowed.includes('timeout')) sharedTimeout(spec);
  if(action==='barrier') positive(spec.count,'barrier count');
  if(action==='increment' && spec.by!==undefined && !Number.isSafeInteger(spec.by)) throw Error('increment requires integer by');
  return name;
}

function isContainer(kind:ActionKind) {
  return kind==='transaction'||kind==='loop'||kind==='branch';
}

// Shared by the executor and the offline package inspector. Only examine
// compiled actions here. Never resolve credentials, import tools or launch a driver.
export function checkProject({project,plans}:Pick<Project,'project'|'plans'>,
  options:{trustTools?:boolean;evaluator:boolean;managedRuntime?:boolean;apiEvaluator?:boolean;controlEvaluator?:boolean;workers:number;coordinated?:boolean;resourceReads?:boolean;inspectToolStep?:(step:Fields)=>void}) {
  const predicates=new Map<Fields,ReturnType<typeof condition>>();
  const controlNodes=new Map<Fields,import('./control.js').ControlNode>();
  const sharedSteps=new Map<Fields,SharedAction>();
  const actions=new Map<Fields,ActionKind>();
  // Where each step is, as plugin references name it: `steps[0].then[1]`.
  const stepPaths=new Map<Fields,string>();
  const total=plans.reduce((n,p)=>n+p.concurrency*p.browsers.length,0);
  positive(total,'local user count',10000);
  const permissions=new Set<string>();
  const browserUsers=new Set<Journey>();
  const apiUsers=new Set<Journey>();
  let explicitHttp=false;
  // Failed exchange snapshots keep an allowlisted response projection and static labels,
  // so data, shared state, AI and other step kinds cannot add content to them.
  let eligible=true;
  function requireTrust(kind:string,message:string){
    permissions.add(kind);
    if(!options.trustTools&&!(kind==='tools'&&options.resourceReads)) throw Error(message);
  }
  if(project.tools||project.mcp) requireTrust('tools','Review project tools and enable --trust-tools to execute them');
  if(project.hooks) permissions.add('hooks');
  validateHooks(project.hooks,'project');
  for(const plan of plans) {
    if(plan.driver||!safeJourneyLabel(plan.name))eligible=false;
    if(plan.scenario.hooks) permissions.add('hooks');
    validateHooks(plan.scenario.hooks,'scenario');
    // Reject bad literal patterns before any traffic. Templated keys are checked when resolved.
    for(const owner of [project,plan.scenario])for(const key of Object.keys(fields(owner.headerRules??{},'headerRules')))
      if(!key.includes('${'))ruleTarget(key);
    const opts=browserConfiguration(project,plan.scenario).options;
    if(['trace','video','har'].some(k=>k in opts)) throw Error('Use browser.recording to save artifacts under the run directory');
    if(['executablePath','wsEndpoint','cdp','recording'].some(k=>k in opts))
      requireTrust('browser-options','Review browser paths and connections before enabling --trust-tools');
    if(!plan.steps.length) throw Error(plan.name+' has no steps');
    function check(steps:unknown[],base='steps') {
      let precedingRequest=false;
      for(const [index,value] of steps.entries()) {
        const s=fields(value,'step');
        const kind=checkStepAction(s,plan.name);
        const path=base+'['+index+']';
        const control=controlNode(s,path,plan.executor);
        actions.set(s,kind);
        stepPaths.set(s,path);
        if(control){
          eligible=false;
          controlNodes.set(s,control);
          if(s.hooks)permissions.add('hooks');
          validateHooks(s.hooks,control.kind==='while'||control.kind==='until'?'loop':control.kind==='if'||control.kind==='switch'?'branch':'step');
          // A question reads the reply of the step before it, wherever the plan runs. The plan is not the whole answer.
          if(plan.executor==='http'||replyStep(steps,index)!==undefined){
            if(!preparedControl(s)?.predicate&&!(options.controlEvaluator??options.evaluator))throw Error('HTTP AI control requires a runtime provider');
            apiUsers.add(plan);
          }else{
            if(!preparedControl(s)?.predicate&&!(options.controlEvaluator??options.evaluator))throw Error('AI control requires a runtime provider');
            if(plan.browsers.some(browser=>!supportsControlEvidence(browser)))
              throw Error('AI controls require isolated browser evidence, unavailable for the selected browser');
            browserUsers.add(plan);
          }
          for(const slot of childSlots(s))check(slot.steps,path+'.'+slot.key);
          if(control.kind!=='decide')precedingRequest=false;
          continue;
        }
        if(s.sensitive!==undefined&&(typeof s.sensitive!=='boolean'||s.save===undefined))
          throw Error('sensitive: true or false marks a saved step result. Add save to '+plan.name+', or set sensitive on an extractor.');
        // A script that is exactly one of MiniPerf's own templates (scroll, reload, count, compare an address) is no code of the project.
        if(['upload','download','screenshot','scriptEval','storeEval','assertEval'].some(key=>key===s.action||Object.hasOwn(s,key))&&
            !(harmlessScript(s)&&s.action===undefined&&['upload','download','screenshot','scriptEval','storeEval','assertEval'].filter(key=>Object.hasOwn(s,key)).length===1))
          requireTrust('browser-actions','Review browser files and scripts before enabling --trust-tools');
        scriptAccess(s);
        if(s.hooks) permissions.add('hooks');
        if(kind==='ai'||kind==='call')options.inspectToolStep?.(s);
        if(kind==='transaction'&&!safeJourneyLabel(s.transaction))eligible=false;
        // HTTP runtime act and type send requests under the AI step label.
        if(kind==='ai'&&plan.executor==='http'&&!safeJourneyLabel(s.label??s.id??'Step'))eligible=false;
        if(kind==='request'){
          explicitHttp=true;
          if(!safeJourneyLabel(s.label??s.id??'Step'))eligible=false;
        }
        if(kind==='websocket'||kind==='grpc')protoFiles(s);
        const httpAssertion=plan.executor==='http'&&kind==='ai';
        if(!httpAssertion&&requiresBrowser(s,kind)) browserUsers.add(plan);
        if(!httpAssertion)precedingRequest=kind==='request';
        validateHooks(s.hooks,isContainer(kind)?kind:'step');
        if(kind==='resetVariables'){
          only(s,['id','label','resetVariables','hooks'],'resetVariables');
          resetNames(s.resetVariables);
        }else if(kind==='transaction') check(list(s.steps,'steps'),path+'.steps');
        else if(kind==='loop') {
          checkLoop(s,plan);
          check(list(s.steps??s.do,'steps'),path+(s.steps!==undefined?'.steps':'.do'));
        } else if(kind==='branch') {
          only(s,['id','label','hooks','if','then','else'],'if');
          predicates.set(s,condition(s.if));
          check(list(s.then,'then'),path+'.then');
          check(list(s.else??[],'else'),path+'.else');
        } else if(kind==='assert') {
          only(s,['id','label','assert','hooks'],'assert');
          if(isObject(s.assert) && Object.hasOwn(s.assert,'css')) {
            only(s.assert,['css','text'],'assert');
            if(typeof s.assert.css!=='string'||!Object.hasOwn(s.assert,'text')) throw Error('Expected CSS selector and text');
          } else predicates.set(s,condition(s.assert));
        } else if(kind==='shared') {
          const action=sharedAction(s)!;
          if(options.workers>1&&!options.coordinated) throw Error('Shared actions require a single worker or a shared coordinator');
          only(s,['id','label','hooks','save','sensitive',action],action);
          const spec=fields(s[action],action);
          const isTemplate=(value:unknown)=>typeof value==='string' && value.includes('${');
          const validation={...spec};
          for(const k of ['timeoutMs','timeout','count','by']) if(isTemplate(spec[k])) validation[k]=1;
          checkShared(action,validation);
          sharedSteps.set(s,action);
        } else if(kind==='ai') {
          const ai=fields(s.ai,'runtime action');
          if(httpAssertion&&plan.driver&&ai.action==='request'){
            runtimeRequestGrant(s,path);
            if(!(options.apiEvaluator??options.evaluator))throw Error('HTTP runtime AI requires a provider with decideApi');
            apiUsers.add(plan);
            precedingRequest=true;
          }else if(httpAssertion){
            checkStepTools(ai,options.trustTools);
            const granted=Array.isArray(ai.tools)&&ai.tools.length>0;
            if(granted)permissions.add('tools');
            if(ai.action!=='type'&&ai.input!==undefined)throw Error('HTTP runtime input requires action: type');
            if(ai.action!=='act'&&ai.action!=='type'){
              if(ai.allow!==undefined)throw Error('allow applies only to HTTP runtime act and type steps');
            }else if(!apiAllow.safeParse(ai.allow).success)
              throw Error('HTTP runtime act and type require allow: {origins: [exact HTTP(S) origins], methods, calls}');
            if(options.managedRuntime&&(ai.action!=='assert'||granted))
              throw Error('Managed HTTP runtime AI supports only assertions without tools');
            if(!precedingRequest)throw Error('HTTP runtime AI requires a preceding request in the same step list');
            const instruction=runtimeInstruction(ai);
            if(!instruction.trim()||instruction.length>2000)
              throw Error('HTTP runtime AI requires 1–2000 characters including inherited instructions');
            if(!preparedHttpAssertion(s)&&!(options.apiEvaluator??options.evaluator))throw Error('HTTP runtime AI requires a provider with decideApi');
            apiUsers.add(plan);
          }else{
            checkRuntimeStep(ai,options.trustTools);
            if(Array.isArray(ai.tools)&&ai.tools.length) permissions.add('tools');
            if(!options.evaluator) throw Error('Runtime AI requires an explicit --provider or --runtime-provider.'+providerHint);
          }
        } else if(kind==='choice'||kind==='decision') {
          throw Error('AI controls require the decision runtime');
        } else if(kind==='call') {
          requireTrust('tools','Tool execution requires --trust-tools');
        } else if(kind==='plugin') {
          // Loading the plugin already needed consent.
        } else {
          kind satisfies 'browser'|'request'|'websocket'|'grpc';
          if(kind==='browser')checkBrowserKeys(s,plan.name);
        }
      }
    }
    check(plan.steps);
    if(plan.pacing.rampWorkers!==undefined && browserUsers.has(plan))
      throw Error('rampWorkers requires HTTP steps without browser actions or cookie transfer');
  }
  if(options.coordinated&&(permissions.has('hooks')||permissions.has('tools')))
    throw Error('Shared coordinator requires a project without hooks or tools');
  // Failure previews could echo what a plugin added or read.
  const requestPlugins=pluginRefs({project,plans} as Project)
    .some(({kind})=>['transports','requestHooks','steps','extractors','checks'].includes(kind));
  const journeyEvidenceEligible=explicitHttp&&eligible&&!permissions.size&&!requestPlugins;
  // A journey that names engine plugins is reported, so a managed run can refuse it before it starts. This never changes the evidence check above.
  const named=(project.plugins as unknown[]|undefined)?.length||pluginRefs({project,plans} as Project).length;
  return {predicates,actions,stepPaths,controlNodes,sharedSteps,total,permissions:[...permissions,...(named?['plugins']:[])].sort(),browserUsers,apiUsers,journeyEvidenceEligible};
}

type Assignment=Omit<import('./managed.js').Assignment,'manifestPath'>;
type VerifiedFiles=Readonly<Record<string,string>>;

// Only callers that authorize native browser programs supply the driver host.
export type BrowserControlExecutor=(plan:Journey,options:RunOptions,assignment:Assignment|undefined,
  runId:string,writer:LdjsonWriter,receipts:string[],verifiedFiles?:VerifiedFiles,formSecrets?:string[])=>
  Promise<{users:number;completed:number;failed:number;directory:string;drained?:boolean}>;

/** The engine parts of one run: created before its first request and closed at its end. */
function usedParts(bundle:Project,options:RunOptions,run:{signal:AbortSignal;runId:string;
  partition:{index:number;count:number};warn:(message:string)=>void;fail:(error:Error)=>void}) {
  const parts=options.parts!,limit=options.pluginTimeoutMs??defaultPartLimitMs,{signal}=run;
  const refs=pluginRefs(bundle),stop=new AbortController();
  const schedulers=new Map<Journey,{part:Scheduler;fail:(call:string,error:unknown)=>Error}>();
  const closers:{name:string;path:string;close:()=>Awaitable<void>}[]=[];
  let broken:Error|undefined,closing:Promise<unknown>|undefined;
  // The transport and request hooks of each execution row, and the step types of the run.
  const requestRows=new Map<Journey,Awaited<ReturnType<typeof createRequestParts>>>();
  // Read once per place, since a part that fails can fail on every request.
  const places=new Map<string,string>();
  const where=(path:string)=>{
    let found=places.get(path);
    if(found===undefined)places.set(path,found=whereIs(bundle,path));
    return found;
  };
  const place=(path:string)=>' at '+path+' ('+where(path)+')';
  const steps=pluginSteps(parts,{runId:run.runId,partition:run.partition},limit,where);
  const inspected=refs.some(({kind})=>kind==='extractors'||kind==='checks');
  const outputs=journeyOutputs(refs.filter(found=>found.kind==='listeners'),parts,bundle,
    {signal,limit,warn:run.warn,fail:error=>{broken??=error;run.fail(error);}});
  const message=(error:unknown)=>parts.mask(error instanceof Error?error.message:String(error));
  const failed=(plugin:string,call:string,path:string,error:unknown)=>
    Error('Plugin '+plugin+' '+call+'() failed'+place(path)+': '+message(error));
  // Error texts of a scheduler also reach live control receipts.
  const masked=(own:NonNullable<Scheduler['control']>,plugin:string,path:string):NonNullable<Scheduler['control']>=>({
    capabilities:own.capabilities,
    ...(own.snapshot&&{async snapshot(signal:AbortSignal){
      try {return await own.snapshot!(signal);}catch(error){throw failed(plugin,'control.snapshot',path,error);}
    }}),
    async apply(command,request){
      try {
        const receipt=await own.apply(command,request);
        return receipt.reason?{...receipt,reason:parts.mask(receipt.reason)}:receipt;
      }catch(error){throw failed(plugin,'control.apply',path,error);}
    }
  });
  async function create(plan:Journey,path:string){
    const found=refs.find(row=>row.kind==='schedulers'&&row.path===path);
    if(!found)return;
    const {plugin}=found.ref;
    const factory=parts.get('schedulers',found.ref,path) as SchedulerFactory;
    const settings=parts.options('schedulers',found.ref,path);
    let part:Scheduler;
    try {
      part=await bounded(()=>factory.create(settings,{signal,runId:run.runId,scenario:plan.name,partition:run.partition,
        users:plan.concurrency*plan.browsers.length,durationMs:plan.pacing.durationMs!}),limit,signal,plugin+' create()');
      if(part?.close)closers.push({name:plugin,path,close:()=>part.close!()});
      if(typeof part?.admit!=='function')throw Error('the scheduler has no admit()');
      const other=part.control?.capabilities.find(({kind})=>!['throughput','properties','config-file'].includes(kind));
      if(other)throw Error('a scheduler cannot add the control '+other.kind);
    }catch(error){
      if(signal.aborted)throw signal.reason;
      if(error instanceof Error&&error.name==='PluginTimeoutError'){error.message+=place(path);throw error;}
      throw failed(plugin,'create',path,error);
    }
    schedulers.set(plan,{
      part:{admit:(user,iteration,admission)=>part.admit(user,iteration,admission),
        ...(part.control&&{control:masked(part.control,plugin,path)})},
      fail(call,error){
        broken??=failed(plugin,call,path,error);
        // The other threads of the run stop their new iterations too.
        options.core?.broken(broken);
        stop.abort();
        return broken;
      }
    });
  }
  return {
    schedulers,
    steps,
    /** What one request of `plan` needs. `path` is the request in the project. */
    request(plan:Journey,path:string,step:RequestParts['step'],redact:(text:string)=>string):RequestParts|undefined{
      const row=requestRows.get(plan);
      if(!row&&!inspected)return;
      const mask=(text:string)=>parts.mask(redact(text));
      return {...row,step,redact:mask,...(inspected&&{inspect:inspectors(parts,path,mask,place)})};
    },
    // Only the process that writes has outputs.
    outputs:!options.core&&refs.some(found=>found.kind==='listeners')?outputs:undefined,
    /** A failed scheduler stops new iterations. Users finish the one they are in. */
    drain:AbortSignal.any([stop.signal,...(options.drainSignal?[options.drainSignal]:[])]),
    get broken(){return broken;},
    get failure(){return broken??outputs.failure;},
    async start(){
      // The rows of the selected plans. The two pools of a mixed scenario share one row.
      const names=new Set(bundle.plans.map(plan=>plan.name));
      const rows=((bundle.project.execution??[]) as Fields[]).flatMap((row,i)=>names.has(row.scenario as string)?[i]:[]);
      let row=-1;
      // On several cores the threads create the parts that send and schedule.
      for(const [index,plan] of options.spread?[]:bundle.plans.entries()){
        const before=bundle.plans[index-1];
        if(!(plan.mixed==='browser'&&before?.mixed==='protocol'&&before.name===plan.name))row++;
        await create(plan,'execution['+rows[row]+'].scheduler');
        if(plan.scenario.transport!==undefined||(plan.scenario.requestHooks as unknown[]|undefined)?.length)
          requestRows.set(plan,await createRequestParts(parts,plan.scenario,
            {signal,runId:run.runId,scenario:plan.name,partition:run.partition},limit,where));
      }
      if(!options.core)await outputs.start();
    },
    /** All parts close at the same time and once. A problem is reported and replaces no other error. */
    close(){
      return closing??=Promise.all([outputs.close(),
        ...[...requestRows.values(),steps].map(made=>made.close().catch(error=>run.warn('Plugin '+message(error)))),
        ...closers.map(async ({name,path,close})=>{
        try {await bounded(close,limit,undefined,name+' close()');}
        catch(error){run.warn(failed(name,'close',path,error).message);}
      })]);
    },
  };
}

// The user that the running code belongs to, as step events name it. Code that a process preloads
// (an instrumented browser, for example) reads it to tell the users of one process apart.
const userScope=new AsyncLocalStorage<string>();
/** A page script that reads what the browser keeps for a signed-in user. */
const readsStorage=/\bdocument\s*(?:\.\s*cookie\b|\[\s*['"]cookie['"]\s*\])|\b(?:localStorage|sessionStorage)\b/;
Object.defineProperty(globalThis,Symbol.for('miniperf.user'),{value:userScope,configurable:true});

export async function executeProject(bundle:Project,options:RunOptions,assignment?:Assignment,
  prepared?:ReturnType<typeof prepareDatasets>,
  verifiedFiles?:VerifiedFiles,executeBrowserControls?:BrowserControlExecutor) {
  const {project,plans,root}=bundle;
  // A plugin with only hooks has no reference, so the list counts by itself.
  const refs=pluginRefs(bundle);
  if(((project.plugins as unknown[]|undefined)?.length||refs.length)&&!options.parts)
    throw Error('This entry point cannot run engine plugins. Use '+miniperf+' run.');
  if(verifiedFiles&&(assignment||plans.length!==1||!plans[0].controls?.length||!(plans[0].driver||plans[0].browserDriver)))
    throw Error('A verified export requires one local native control plan');
  // Every built-in part comes from the registry here, before the run. Requests look nothing up.
  const builtin=await journeyParts();
  const datasets=prepared??prepareDatasets(project,root,plans,assignment?.partition,undefined,builtin.dataSources);
  const {provider,drainGraceMs=30000}=options;
  if(!Number.isSafeInteger(drainGraceMs)||drainGraceMs<0||drainGraceMs>2147483647)
    throw Error('drainGraceMs must be an integer from 0 to 2147483647 milliseconds');
  let signal=options.signal;
  let coordinator:Awaited<ReturnType<typeof connectShared>>|undefined;
  const managedSecrets=assignment&&Object.keys(options.secrets??{}).length>0;
  const trace=assignment?.trace?traceSession(assignment.trace):undefined;
  // The scenario's runtimeAi block configures this run: decision limit, cost limit, sampling and verdict reuse.
  const policy=(plans.find(plan=>plan.scenario.runtimeAi)?.scenario.runtimeAi??{}) as RuntimeAiPolicy;
  // A broker counts the decisions of the whole run, over all machines, and answers its own refusal: a count of this process must not end them first.
  const limit=policy.budget?.max_decisions??(assignment?.broker?Number.MAX_SAFE_INTEGER:decisionsPerRun);
  const budget={remaining:limit};
  const mixed=new MixedState();
  const warn=options.onWarning??(message=>process.emitWarning(message));
  const counter=budgetCounter(budget,policy.budget?.max_cost_usd,warn);
  const account=aiAccount(budget,limit,counter);
  // The limits are one per run. Sampling and verdict reuse belong to each scenario.
  const policyOf=(plan:Journey)=>(plan.scenario.runtimeAi??{}) as RuntimeAiPolicy;
  const gates=new Map(plans.map(plan=>[plan,runtimeGate(policyOf(plan),warn)]));
  const starts=new Map<Journey,number>();
  if(plans.some(plan=>policyOf(plan).budget&&JSON.stringify(policyOf(plan).budget)!==JSON.stringify(policy.budget)))
    warn('Scenarios give different runtimeAi budgets. The budget of scenario "'+plans.find(plan=>plan.scenario.runtimeAi)!.name+'" applies to the whole run.');
  const halt=new AbortController();
  signal=AbortSignal.any([signal,halt.signal]);
  const checkBudget=()=>{if(counter.exhausted.exhausted&&policy.budget?.stop_on_exhaust==='hard'&&!halt.signal.aborted)
    halt.abort(new Error('Runtime AI budget exhausted: '+counter.exhausted.reason));};
  const count=(kind:'protocol'|'browser')=>plans.filter(plan=>plan.mixed===kind).reduce((n,plan)=>n+plan.concurrency*plan.browsers.length,0);
  const mixedVus=plans.some(plan=>plan.mixed)?{mixedVus:{protocol:count('protocol'),browser:count('browser')}}:{};
  const sensitive=[...Object.values(options.secrets??{}),...Object.values(options.env??{}),...Object.values(options.browserEndpoint??{}),...formMasks(plans)];
  const run={id:assignment?.runId??options.runId??options.controls?.runId??randomUUID()};
  const partition=assignment?.partition??options.core?.partition??{index:0,count:1};
  const vars=createVariables(project,root,{datasets,partition,tunnel:options.tunnel,profile:options.profile,secrets:options.secrets,env:options.env,run});
  // Code that a process preloads (an instrumented browser, for example) hides what this run hides.
  const alsoHides=(globalThis as Record<symbol,unknown>)[Symbol.for('miniperf.hides')];
  if(typeof alsoHides==='function'){
    const mark=vars.mark;
    vars.mark=(value,explicit)=>{mark(value,explicit);alsoHides(value);};
  }
  // Each thread and runner may use its share of the different values that one written label may take in a run.
  const labels=labelBook(Math.max(1,Math.floor(labelValues/partition.count)),warn);
  const grant=assignment?.resourceGrant;
  const review=grant?resourceReview():undefined;
  const {predicates,actions,stepPaths,controlNodes,sharedSteps,total,permissions,browserUsers,apiUsers,journeyEvidenceEligible}=checkProject({project,plans},{
    resourceReads:!!grant,inspectToolStep:review?.visit,
    trustTools:options.trustTools,evaluator:!!assignment?.broker||typeof provider?.decide==='function',managedRuntime:!!assignment?.broker,
    apiEvaluator:!!assignment?.broker||typeof provider?.decideApi==='function',controlEvaluator:!!assignment?.broker||typeof provider?.decideControl==='function',workers:partition.count,coordinated:!!assignment?.shared
  });
  const explicitTransactions=new Set(plans.filter(plan=>transactionOnly(plan.steps)));
  // A connection the plan cannot use must stop the run before any browser in the matrix opens.
  if(options.browserEndpoint) for(const plan of browserUsers) for(const browser of plan.browsers)
    validateBrowser(browser,{...browserConfiguration(project,plan.scenario).options,...options.browserEndpoint});
  // One endpoint is one browser. A matrix would label the same session as several browsers.
  if(options.browserEndpoint&&[...browserUsers].some(plan=>plan.browsers.length>1))
    throw new BrowserSelectionError('A remote browser endpoint serves one browser. Choose one browser per scenario.');
  options.debug?.check?.(plans);
  // A browser that is missing is installed now: a download must not eat the time of the test.
  for(const plan of browserUsers) for(const browser of plan.browsers)
    await readyBrowser(browser,{...browserConfiguration(project,plan.scenario).options,...options.browserEndpoint},signal);
  // A platform run goes on without capture and says why. A reviewed run is refused.
  // A platform run captures every failed HTTP request, whatever else the file holds.
  const capturable=journeyEvidenceEligible||!!(assignment?.platformRun||options.platformRun);
  const noCapture=!!assignment?.captureErrorBodies&&!capturable;
  if(noCapture&&!assignment!.platformRun)
    throw Error('Managed capture requires HTTP request steps with stable labels and no privileged actions');
  if(grant){
    const checked=review?.inspect(project,permissions);
    const remaining=grant.expiresAtMs-Date.now();
    if(!checked||checked.sha256!==grant.sha256||checked.reads.some(read=>read.evidence)||
      remaining<=0||remaining>2147483647)throw Error('Invalid or expired managed MCP resource grant');
    signal=AbortSignal.any([signal,AbortSignal.timeout(remaining)]);
  }
  const core=options.core;
  if(!core)await mkdir(options.directory,{recursive:true});
  const native=nativeProjection(bundle);
  // Native workers can deliver earlier seconds until every process has drained its output.
  const nativeResults=native!==undefined||plans[0].browserDriver!==undefined;
  const writer=core?{add:core.add,finalize:async()=>{},kpiPath:''} as unknown as LdjsonWriter:await LdjsonWriter.create({directory:options.directory,
    ...(nativeResults&&{flushIntervalMs:0,maxBufferedSamples:decisionsPerRun*10000}),
    // Threads bound what can be written, so the parent flushes by their progress.
    ...(options.spread&&{flushIntervalMs:0}),
    runnerId:assignment?.runnerId,kpiFormat:assignment?'managed-v1':'saved'});
  // Journey capture is off by default. A local run asks with the same variable a managed worker uses.
  const asked=!assignment&&!core&&process.env.MAXOPERF_RUNNER_ERROR_BODY_CAPTURE==='1';
  if(asked&&!journeyEvidenceEligible)
    process.emitWarning('Failed-exchange capture is off: it requires HTTP request steps with stable labels and no privileged actions');
  if(noCapture)(options.onWarning??(text=>process.emitWarning(text)))('Failed-exchange capture is off: it requires HTTP request steps with stable labels and no privileged actions');
  // A thread hands its exchanges over, and the process that writes keeps the one store.
  const captureDue=captureGate();
  const exchanges=core?(options.capture&&capturable?{record:core.exchange!,finish:async()=>{}}:undefined):
    (assignment?assignment.captureErrorBodies&&capturable:asked&&journeyEvidenceEligible)
    ?journeyEvidence(options.directory,assignment?.runnerId??run.id):undefined;
  const outcomes=core?{path:'',record:core.outcome,close:async()=>{}}:outcomeWriter(writer.kpiPath,options.onJourneyOutcome);
  const stepEvents=options.stepEvents?stepEventWriter(options.stepEvents):undefined;
  const receipts:string[]=[];
  const operations=assignment?managedOperations():undefined;
  // Appended as calls finish, so a long load run holds none of them in memory.
  function registry(toolSignal:AbortSignal,origin:()=>Fields,currentSignal?:()=>AbortSignal){
    return createTools(project,root,toolSignal,options.tunnel,assignment?undefined:receipt=>
      appendFile(join(options.directory,run.id+'.tools.ldjson'),JSON.stringify({...origin(),...receipt})+'\n',{mode:0o600}),currentSignal);
  }
  let failed=0,completed=0,cancelled=0,running=0,failedIterations=0;
  // Errors raised inside a sample that a `fail` rule counts.
  const counted=new WeakSet<object>();
  // One error passes through its request, step and transaction samples. Report it once, where it began.
  const reported=new WeakSet<object>();
  let local:SharedOperations|undefined;
  const participants=sharedSteps.size||assignment?.shared?new AbortController():undefined;
  let participantError:unknown;
  function user(...args:Parameters<typeof runUser>){
    // Include setup and teardown failures. A normal retirement resolves without
    // interrupting the surviving sessions or their in-flight operations.
    return userScope.run('w'+partition.index+'-u'+args[1],()=>runUser(...args)).catch(error=>{
      if(participants&&!signal.aborted){
        // Keep the initiating assertion or HTTP status out of interrupted peers' samples.
        participantError=error;
        participants.abort(Error('Shared participant failed'));
        coordinator?.disconnect();
      }
      throw error;
    });
  }
  async function runUser(plan:Journey,id:number,browserName:string,pacer:ReturnType<typeof createPacer>,index:number,retire?:AbortSignal,started?:()=>void) {
    const {name,scenario}=plan;
    // Sampling counts the users of this scenario from 1. A replacement user belongs to no cohort.
    const gate=gates.get(plan)!,first=starts.get(plan)??0,size=plan.concurrency*plan.browsers.length,vu=id>first&&id<=first+size?id-first:Infinity;
    // Everything this user does observes its own signal, so peers are never interrupted.
    const cancel=new AbortController();
    const userSignal=AbortSignal.any([signal,cancel.signal]);
    let currentSignal=()=>userSignal;
    const iteration=vars.user(id,scenario,plan);
    async function refresh(){
      if(!coordinator)return;
      const snapshot=await coordinator.apply({action:'snapshot'},currentSignal()) as Fields;
      currentSignal().throwIfAborted();
      // Preserve the shared object captured by variable defaults.
      Object.assign(vars.shared.values,snapshot);
    }
    const cookies=plan.mixed?mixed.cookies:new Map<string,string>();
    // A later response can echo an earlier request. Keep the masks per user
    // across iterations, but never carry the response across step lists.
    const masks=apiUsers.has(plan)?new Set(sensitive.filter(Boolean)):undefined;
    // Follow-up requests each HTTP runtime step has spent for this user.
    const spent=new Map<string,number>();
    let unsafe=false;
    let browser:Awaited<ReturnType<typeof launchBrowser>>|undefined;
    const origin=()=>({scenario:name,userId:id,iteration:iterationNumber});
    const tools=options.trustTools||grant?registry(userSignal,origin,()=>currentSignal()):undefined;
    let scope:Fields={};
    const resolve=(value:unknown)=>interpolate(value,scope);
    let iterationNumber=1;
    let opening=false;
    let authoredStep:Fields|undefined;
    // Browser start, AI inference, tool and driver time so far. Response times leave it out.
    let overheadMs=0;
    async function brokerTime<T>(work:()=>Promise<T>){
      const start=performance.now();
      try{return await work();}
      finally{overheadMs+=Math.round(performance.now()-start);}
    }
    const userHooks=(active:AbortSignal)=>lifecycle(project,active,tools,()=>registry(AbortSignal.timeout(5000),origin),()=>scope,()=>({
      page:browser?.page,user:scope.user,run,...(opening?{}:{getPage:async()=>(await session()).page})
    }),value=>vars.mark(value,true),options.pluginHooks);
    let hooks=userHooks(userSignal);
    const plugins=options.pluginHooks;
    const openPage=<T>(work:()=>Promise<T>)=>plugins?plugins.around('Page',currentSignal(),work,{run}):work();
    let inSession=false,pagesRead:(()=>Promise<void>)|undefined;
    async function session():Promise<Awaited<ReturnType<typeof launchBrowser>>> {
      currentSignal().throwIfAborted();
      if(browser) return browser;
      if(opening) throw Error('Browser launch already in progress');
      opening=true;
      try {
        inSession=true;
        await plugins?.emit('beforeSession',currentSignal(),{run});
        return await hooks.phase('Browser',async()=>{
          browser=await openPage(()=>brokerTime(()=>launchBrowser(browserName,
            {...browserConfiguration(project,scenario).options,...options.browserEndpoint},currentSignal(),
            options.trustTools?join(options.directory,'user-'+id):undefined,options.debug?.fixture,options.debug?.scripts,trace,options.deterministic)));
          if(JSON.stringify(plan.steps).includes('"wait":{"message":'))await browser.rememberMessages();
          options.debug?.opened?.(browser.page);
          if(exchanges&&(options.platformRun||assignment?.platformRun))pagesRead=watchFailedPages(browser.page.context(),failure=>captureDue('page '+currentStep+' '+failure),({method,status,message,wire})=>{
            const label=transactionName||name;
            exchanges.record({scenarioId:plan.scenarioId??name,scenarioRef:name,executor:plan.executor,label,stepLabel:currentStep||label,sampleKind:'request',
              timestampMs:Date.now(),elapsedMs:null,outcome:'failed_error_code',...(status!==null&&{responseCode:String(status)}),
              error:{code:status===null?'REQUEST_FAILED':String(status),message}},{...failurePreview(method,!!wire.requestBody,status,null,''),full:shownExchange(wire)});
          });
          return browser;
        });
      } finally {opening=false;}
    }
    const execution=plans.indexOf(plan);
    function observeOperation(step:object, status:'passed'|'skipped'|'operational_failure'){
      const operation=operations&&compiledOperation(step);
      if(operation)operations!.observe(name,operation,status);
    }
    // The step that is passed over now, so its event carries its own id and label.
    let passedOver:Fields|undefined;
    const skipped=(steps:unknown[],prefix:string,record:Parameters<typeof skipSteps>[2],start=0)=>
      skipSteps(steps,prefix,record,start,step=>{passedOver=step as Fields;observeOperation(step,'skipped');}).finally(()=>{passedOver=undefined;});
    // The user and what it is in now, as the events of its steps name them.
    const eventUser='w'+partition.index+'-u'+id;
    let transactionName='',currentStep='',opened:string|undefined;
    const measured=new WeakSet<object>();
    const stepEvent=(state:'started'|'passed'|'failed'|'skipped',step:string,label:string,timestampMs:number,rest:{elapsedMs?:number;message?:string;url?:string}={})=>
      stepEvents?.event({v:1,ts:timestampMs,user:eventUser,iteration:iterationNumber,transaction:transactionName,step,label,state,...rest});
    // What this user received and how long its connections took to open, so a step or transaction reports its own share.
    let received=0,connecting=0;
    const cut:{error?:unknown;off:boolean}={off:false};
    const known=()=>[...vars.sensitive,...sensitive.filter(value=>value.length>=4),...masks??[]];
    const mask=(text:string)=>masker(known())(vars.redact(text));
    const maskThrown=(text:string)=>thrownMasker(known())(text);
    // A platform run keeps whole exchanges: each secret is hidden in its plain, URL, JSON and base64 spelling.
    const shownExchange=(wire:WireExchange)=>{
      const secrets=secretForms(known()),hide=masker(secrets);
      return maskExchange(wire,text=>hide(vars.redact(text)),Math.max(0,...secrets.map(secret=>secret.length)));
    };
    function record(sampleKind:JourneyOutcome['sampleKind'],position:string,outcome:JourneyOutcome['outcome']='skipped',timestampMs=Date.now()){
      if(outcome==='skipped'&&sampleKind==='step')
        stepEvent('skipped',String(passedOver?.id??position),named(String(passedOver?.label??passedOver?.id??('Step '+position))),timestampMs);
      return outcomes.record({schemaVersion:position.includes('.cases.')?'1.1.0':'1.0.0',execution,userId:id,iteration:iterationNumber,sampleKind,position,outcome,timestampMs});
    }
    async function measure(position:string,kind:SampleObservation['sampleKind'],label:string,stepLabel:string|undefined,fn:(timing:Pick<SampleObservation,'latencyMs'|'bytes'|'connectMs'>,onFailure?: (item:FailurePreview,wire?:WireExchange)=>void)=>Promise<unknown>) {
      cut.error=undefined;
      const start=performance.now(),overheadBefore=overheadMs,receivedBefore=received,connectingBefore=connecting;
      const timing:Pick<SampleObservation,'latencyMs'|'bytes'|'connectMs'>={};
      const stepId=String(authoredStep?.id??position);
      if(kind==='transaction')transactionName=label;
      if(kind==='step'){currentStep=stepLabel!;opened=undefined;stepEvent('started',stepId,stepLabel!,Date.now());}
      let error:unknown,code:string|undefined,preview:FailurePreview|undefined,exchanged:WireExchange|undefined;
      try {
        const result=await fn(timing,exchanges&&kind==='request'?(item,wire)=>{preview=item;exchanged=wire;}:undefined);
        if(kind==='request') code=String(fields(result,'response').status);
        return result;
      } catch(e) {
        error=e;
        if(e&&typeof e==='object')measured.add(e);
        if(e instanceof Error && 'responseCode' in e && typeof e.responseCode==='string') code=e.responseCode;
        else if(e instanceof Error && 'status' in e && typeof e.status==='number'&&Number.isInteger(e.status)&&e.status>=100&&e.status<=599)
          code=String(e.status);
        throw e;
      } finally {
        const interrupted=interruption(error);
        const wallMs=Math.round(performance.now()-start),overhead=overheadMs-overheadBefore;
        // A step that a stop cut off has no result, so it gives no failed row. One that hung for the whole
        // drain grace, or until a deadline, did fail. The innermost step decides for those around it.
        // A tool call that was cut off may have had its effect, so its row stays and says so.
        if(error!==undefined&&cut.error!==error)Object.assign(cut,{error,off:code===undefined&&wallMs<drainGraceMs&&
          (signal.aborted?(signal.reason as Error|undefined)?.name!=='TimeoutError':drained(error))&&
          !(error instanceof Error&&error.name==='AssertionError')&&!(interrupted==='uncertain'&&authoredStep?.call!==undefined)});
        const cutOff=error!==undefined&&cut.off;
        // A request reports what it received. A step or a transaction reports what its requests received.
        if(kind==='request'){received+=timing.bytes??0;connecting+=timing.connectMs??0;}
        const bytes=kind==='request'?timing.bytes??0:received-receivedBefore,connectMs=kind==='request'?timing.connectMs??0:connecting-connectingBefore;
        const message=error===undefined?undefined:rowMessage(error,mask,authoredStep,maskThrown);
        const labelTemplate=labels.written(label),stepTemplate=stepLabel===undefined?undefined:labels.written(stepLabel);
        const sample:SampleObservation={
          scenarioId:plan.scenarioId??name,scenarioRef:name,executor:assignment||options.planExecutor?plan.executor:'journey',label,stepLabel,sampleKind:kind,
          timestampMs:Date.now(),elapsedMs:Math.max(0,wallMs-overhead),...(overhead&&{wallMs}),...timing,bytes,connectMs,
          concurrency:running,partitionId:'p'+partition.index,
          outcome:error===undefined?'passed':error instanceof Error&&error.name==='AssertionError'?'failed_assertion':'failed_error_code',
          ...(code?{responseCode:code}:{}),
          ...(labelTemplate&&{labelTemplate}),...(stepTemplate&&{stepLabelTemplate:stepTemplate}),
          ...(message!==undefined?{error:{code:code??interrupted?.toUpperCase()??'STEP_FAILED',message}}:{})
        };
        // A rule names the label as written or one final label.
        const [seen,seenTemplate]=kind==='request'?[stepLabel??label,stepTemplate]:[label,labelTemplate];
        if(error&&typeof error==='object'&&kind!=='step'&&(options.tolerates?.(kind,seen)||seenTemplate&&options.tolerates?.(kind,seenTemplate)))counted.add(error);
        if(kind==='step')stepEvent(error===undefined?'passed':cutOff?'skipped':'failed',stepId,stepLabel!,sample.timestampMs,
          {elapsedMs:Number(sample.elapsedMs),...(message!==undefined&&{message}),...(opened!==undefined&&{url:opened})});
        const add=()=>writer.add(sample);
        if(!cutOff)await (options.pluginHooks?options.pluginHooks.around('Sample',userSignal,add,{run},true):add());
        if(used?.outputs&&!cutOff)await used.outputs.add(sample);
        if(preview&&!cutOff&&(!exchanged||captureDue(position+' '+sample.error?.code+' '+sample.error?.message)))
          exchanges?.record(sample,exchanged?{...preview,full:shownExchange(exchanged)}:preview);
        if(interrupted)await record(sample.sampleKind,position,interrupted,sample.timestampMs);
        if(!cutOff)options.sample?.(sample);
        if(options.onStepFailure&&authoredStep&&kind!=='transaction'&&error&&typeof error==='object'&&
          !userSignal.aborted&&!reported.has(error)){
          reported.add(error);
          options.onStepFailure({error,scenario:name,step:authoredStep,label:stepLabel??label,elapsedMs:Number(sample.elapsedMs),
            ...(Number(code)>=100&&{status:Number(code)}),
            secrets:()=>[...vars.sensitive,...sensitive.filter(value=>value.length>=4),...masks??[]]});
        }
      }
    }

    // Entries keep authored order and let keys reference variables.
    const rules=[project,scenario].map(owner=>Object.entries(fields(owner.headerRules??{},'headerRules')));
    const layersFor=(plain:unknown[])=>headerLayers(plain,rules,resolve);
    // A branch or loop starts a new list. Preserve its structural position so
    // unrelated steps never merge merely because each was first in its list.
    const stepPath=(s:object)=>'scenarios.'+name+'.'+stepPaths.get(s as Fields);
    const requestParts=(path:string,label:string)=>used?.request(plan,path,{user:id,iteration:iterationNumber,label},vars.redact);
    // A label may hold references. It carries the value of this iteration, masked, on one line. A value that is missing stays as written.
    const named=(template:string)=>{
      if(!template.includes('${'))return template;
      const value=(name:string)=>{try {const found=resolve('${'+name+'}');return found!==null&&typeof found==='object'?undefined:String(found);}catch {return undefined;}};
      return labels.admit(template,oneLine(mask(renderLabel(template,value)))||template);
    };
    async function walk(steps:unknown[],transaction:string,headers:unknown[],prefix='',stepSignal:AbortSignal=userSignal,inheritedOrigin?:string,occurrence:number[]=[],onChildSuccess?:(index:number)=>void) {
      const loop=createLoop(plan,stepSignal,session);
      let knownOrigin=inheritedOrigin;
      let evidence:HttpRuntimeEvidence|undefined;
      // Think time follows a passed request, outside every step sample.
      let wait=0;
      function onSensitive(value:unknown,explicit:boolean) {
        vars.mark(value,explicit);
        // The same response is evidence for a following runtime assertion.
        if(masks&&typeof value!=='object'&&vars.sensitive.has(String(value)))masks.add(String(value));
      }
      function captureEvidence(){
        return masks&&!unsafe?(data:HttpRuntimeEvidence)=>{
          for(const value of data.secrets){
            if(value)masks.add(value);
            if(masks.size>128)return;
          }
          evidence=data;
        }:undefined;
      }
      const judgeRuntime=(position:string)=>({
        ctx:{signal:userSignal,credentials:{},...(options.judge??resolveJudgeSettings())},outcomesPath:outcomes.path,record:outcomes.record,
        key:{project:String(project.name??''),scenario:name,step:position},
        redact:(text:string)=>[...vars.sensitive].reduce((out:string,secret)=>secret?out.split(String(secret)).join('[redacted]'):out,text),
      });
      async function exchange(kind:ProtocolKind,s:Fields,position:string,label:string) {
        const {rest:spec,judge}=splitJudge(fields(resolve(s[kind]),kind));
        const capture=captureEvidence();
        const response=await hooks.phase('Request',()=>measure(position,'request',transaction,label,async timing=>{
          const step=fields(scope.step,'step');
          const reply=await protocolRequest(kind,spec,{root,timing,headers:mergeRequestHeaders(...headers.map(resolve)),layers:layersFor(headers),headerOverrides:step.headers,
            signal:stepSignal,cookies,onSensitive,maxResponseBytes:options.maxResponseBytes,builtin,onEvidence:capture,
            parts:requestParts(stepPath(s)+'.'+kind,label)},step);
          if(judge)await judgeResponse(judge,reply,judgeRuntime(position));
          return reply;
        })) as Awaited<ReturnType<typeof protocolRequest>>;
        if(masks&&!evidence)unsafe=true;
        for(const [key,value] of Object.entries(response.extracted)) assign(scope,key,value);
        return response;
      }
      function sendRequest(spec:Fields,position:string,label:string,path:string,requestSignal:AbortSignal,context?:Parameters<typeof checkedRequest>[2],judge?:ReturnType<typeof splitJudge>['judge']){
        const capture=captureEvidence();
        return hooks.phase('Request',()=>measure(position,'request',transaction,label,async (timing,onFailure)=>{
          currentSignal().throwIfAborted();
          const step=fields(scope.step,'step');
          const reply=await checkedRequest(spec,{onSensitive,timing,onFailure,layers:layersFor(headers),headerOverrides:step.headers,
            signal:requestSignal,cookies,trace,maxResponseBytes:options.maxResponseBytes,builtin,platformRun:options.platformRun||assignment?.platformRun,pollEnds:pacer.deadline,parts:requestParts(path,label),async onRetry(status,attempt){
              step.retry={status,attempt};
              await hooks.event('onRetry');
            }},context,step,capture);
          if(judge)await judgeResponse(judge,reply,judgeRuntime(position));
          return reply;
        })) as Promise<Awaited<ReturnType<typeof checkedRequest>>>;
      }
      const handlers:Record<ActionKind,(s:Fields,position:string,label:string)=>Promise<unknown>>={
        async choice() {throw Error('AI controls require the decision runtime');},
        async decision() {throw Error('AI controls require the decision runtime');},
        async transaction(s,position) {
          const label=named(String(s.transaction));
          try {
            await measure(position,'transaction',label,undefined,()=>hooks.phase('Transaction',()=>
              hooks.local(s.hooks,'transaction',()=>walk(list(s.steps,label),label,[...headers,s.headers],position+'.',stepSignal,knownOrigin,occurrence))));
          } catch(error) {
            // The failed sample and the skipped steps are written. The user goes on with the next transaction.
            if(!await continues(error))throw error;
            continued=true;
          }
        },
        async loop(s,position) {
          let visited=false,pass=0;
          await hooks.phase('Loop',()=>hooks.local(s.hooks,'loop',()=>
            loop(s,scope,body=>{
              visited=true;
              return hooks.phase('LoopItem',()=>hooks.item(s.hooks,()=>walk(body,transaction,headers,position+'.',stepSignal,knownOrigin,[...occurrence,++pass])));
            })));
          if(!visited){
            await hooks.event('onSkip');
            await skipped(list(s.steps??s.do,'steps'),position+'.',record);
          }
        },
        async branch(s,position) {
          await hooks.phase('Branch',()=>hooks.local(s.hooks,'branch',async()=>{
            const branch=predicates.get(s)!(scope)?'then':'else';
            const other=branch==='then'?'else':'then';
            if(list(s[other]??[],'branch').length)await hooks.event('onSkip');
            await skipped(list(s[other]??[],'branch'),position+'.'+other+'.',record);
            return walk(list(s[branch]??[],'branch'),transaction,headers,position+'.'+branch+'.',stepSignal,knownOrigin,occurrence);
          }));
        },
        async resetVariables(s) {
          resetVariables(scope,s.resetVariables);
        },
        async request(s,position,label) {
          // A judged step loses its judge block before parsing, so it is resolved in full each time.
          const judged=!!s.request&&typeof s.request==='object'&&'judge' in s.request;
          const {rest,judge}=judged?splitJudge(fields(resolve(s.request),'request')):
            {rest:fields(requestValue(prepareRequest(s.request).resolve(scope)),'request'),judge:undefined};
          // A prepared request is shared by every use of the step, so the address goes into a copy.
          const url=project.baseURL===undefined?rest.url:basedURL(rest.url,resolve(project.baseURL));
          const spec=url===rest.url?rest:{...rest,url};
          checkQueryNames(s.request,spec);
          const pause=parseThinkTime(spec,'request',parseThinkTime(scenario,name));
          const context=spec.cookieTransfer?(await session()).page.context():undefined;
          const response=await sendRequest(spec,position,label,stepPath(s)+'.request',stepSignal,context,judge);
          if(masks&&!evidence)unsafe=true;
          knownOrigin=evidence?.origin;
          for(const [key,value] of Object.entries(response.extracted)) assign(scope,key,value);
          wait=pause??0;
          return response;
        },
        websocket:(s,position,label)=>exchange('websocket',s,position,label),
        grpc:(s,position,label)=>exchange('grpc',s,position,label),
        async call(s) {
          if(!tools||typeof s.call!=='string')throw Error('Tool execution requires --trust-tools');
          const method=s.call;
          return hooks.phase('Tool',async()=>{
            const args=fields(resolve(s.with??{}),'tool arguments');
            const derived=vars.contains(args);
            let result;
            try {result=await tools.call(method,args,{page:browser?.page,getPage:async()=>(await session()).page,user:scope.user,run});}
            catch(error){
              // A cancelled tool may already have applied its effect.
              if(cancel.signal.aborted)throw new DOMException('Tool outcome uncertain. Check effects before retrying.','UncertainError');
              throw error;
            }
            // A transformed credential no longer contains the original text.
            if(derived)vars.mark(result);
            // A question after the step reads what it returned. The values it was given are the ones that it could echo.
            const capture=captureEvidence(),data=capture&&toolEvidence(args,result);
            if(data)capture!(data);
            return result;
          });
        },
        async plugin(s,_position,label) {
          return hooks.phase('Tool',()=>used!.steps.run(s,{scenario:name,path:stepPath(s),user:id,iteration:iterationNumber,
            label,signal:stepSignal,resolve,vars}));
        },
        async ai(s,position,label) {
          const assertion=preparedHttpAssertion(s);
          if(!assertion&&!provider&&!assignment?.broker)throw Error('Missing runtime provider');
          const found=assertion?runtimeNode(name,assertion.path,'assert','http'):plan.runtimeNodes?.get(s);
          if(!found)throw Error('Missing compiled runtime identity');
          // A platform knows its steps by the id it saved them under, so its grants and receipts carry that id.
          const node=assignment?.platformRun&&plan.executor!=='http'&&typeof s.id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(s.id)?{...found,stepId:s.id}:found;
          const ai=typeof s.ai==='string'?{instruction:s.ai}:fields(s.ai,'ai');
          type Receipt=Parameters<NonNullable<RuntimeOptions['onReceipt']>>[0];
          const record=(receipt:Omit<Receipt,'outcome'>&{outcome:Receipt['outcome']|'skipped'})=>{
            const row={scenario:name,...node,userId:id,iteration:iterationNumber,browser:plan.executor==='http'?'http':browserName,...receipt,...(assertion&&{chargeStatus:'unbilled' as const})};
            account.add(receipt);checkBudget();
            if(receipt.outcome==='skipped')return;
            overheadMs+=receipt.aiMs+(receipt.toolMs??0)+(receipt.driverMs??0);
            receipts.push(JSON.stringify({...row,step:label}));
            options.onRuntimeReceipt?.(row as typeof row&{outcome:Receipt['outcome']});
          };
          // Inference hooks run off the decision clock. Their errors surface as themselves.
          const clock=decisionClock();
          function hookFailure(error:unknown):never {
            throw clock.failure?clock.failure.error:error;
          }
          if(plan.executor==='http'){
            const source=evidence;
            const mode=ai.action as ApiRuntimeMode;
            const allow=mode==='act'||mode==='type'?apiAllow.parse(ai.allow):undefined;
            function refuse(reason:string):never {
              record({invocationId:randomUUID(),outcome:'operational_failure',reasonCode:'RUNTIME_AI_'+reason,
                decisions:0,aiMs:0,actionMs:0});
              throw new RuntimeFailure(reason);
            }
            const key=mode==='assert'&&source?evidenceKey(node.stepId,JSON.stringify(source.response)):undefined;
            const sampled=gate.sampled(vu,iterationNumber);
            if(key&&!sampled){
              // As in the bridge, only compile_majority reuses an agreed verdict for a sampled-out iteration.
              const known=gate.majority?gate.known(key):undefined;
              if(known){
                record({invocationId:randomUUID(),outcome:known.outcome,reasonCode:known.reasonCode,decisions:0,aiMs:0,actionMs:0,deduplicated:true});
                if(known.outcome==='assertion_failed')throw new AssertionError({message:known.reasonCode});
              }else record({invocationId:randomUUID(),...sampledOutReceipt,actionMs:0});
              return;
            }
            const receipt=await hooks.phase('Decision',async()=>{
              if(!source||unsafe||!masks)return refuse('EVIDENCE_UNAVAILABLE');
              if(allow&&(spent.get(node.stepId)??0)>=allow.calls)return refuse('CALL_BUDGET_EXCEEDED');
              // Include values another user or a tool marked, only where this response carries them.
              const wire=JSON.stringify(source.response);
              const present=[...vars.sensitive].filter(value=>wire.includes(value));
              const granted=Array.isArray(ai.tools)&&ai.tools.length
                ?tools!.aiAccess(runtimeTools(ai.tools).names,{phase:'runtime',user:scope.user,run},
                  [...sensitive,...vars.sensitive,...masks]):undefined;
              const step=stepTools(ai.tools,granted);
              const execute=async(evaluator:ApiRuntimeProvider)=>step.settle(await evaluateApiRuntime(runtimeInstruction(ai),source.response,
                {mode,...(allow&&{allow:{origins:allow.origins,methods:allow.methods}}),signal:stepSignal,allowRuntime:true,
                  budget,clock,secrets:[...new Set([...masks,...present])],
                  provider:{async decideApi(instruction,observation,signal){
                    const lookups=await step.lookups(signal);
                    return hooks.phase('Inference',()=>
                      evaluator.decideApi!(instruction,lookups?{...observation,lookups}:observation,signal,step.model),clock.off);
                  }}}));
              if(!assertion&&assignment?.broker){
                await brokerApiStep(assignment.broker,assignment.runId,assignment.runnerId,
                  node,source.origin,stepSignal,record,execute);
                return;
              }
              const {observationId,choice,...result}=assertion?
                compiledApiAssertion(assertion.predicate,String(ai.instruction),source.response,[...new Set([...masks,...present])]):
                await execute(provider as ApiRuntimeProvider);
              const receipt={...result,invocationId:observationId,actionMs:0};
              if(key&&(receipt.outcome==='passed'||receipt.outcome==='assertion_failed'))
                gate.settle(key,{outcome:receipt.outcome,reasonCode:receipt.reasonCode},true);
              if(receipt.outcome!=='passed'){
                record(receipt);
                if(receipt.outcome==='assertion_failed')throw new AssertionError({message:receipt.reasonCode});
                throw new RuntimeFailure(receipt.reasonCode.replace(/^RUNTIME_AI_/,''));
              }
              return {...receipt,choice};
            }).catch(hookFailure);
            if(!receipt)return;
            const {choice,...done}=receipt;
            if(!choice||!('url' in choice)){
              record(done);
              return choice?.value;
            }
            const started=performance.now();
            try {
              await followUp(choice,mode==='type'?resolve(ai.input):undefined,source!.origin);
            } catch(error) {
              // The server answered or never got the request, or delivery and effects are unknown.
              const cause=error instanceof Error&&error.cause instanceof Error&&'code' in error.cause?error.cause.code:undefined;
              record({...done,outcome:'operational_failure',actionMs:Math.round(performance.now()-started),
                reasonCode:error instanceof Error&&('status' in error||cause==='ECONNREFUSED'||cause==='ENOTFOUND')
                  ?'RUNTIME_AI_REQUEST_FAILED':'RUNTIME_AI_ACTION_UNCERTAIN'});
              throw error;
            }
            record({...done,actionMs:Math.round(performance.now()-started)});
            async function followUp(choice:{method:string;url:string},input:unknown,origin:string){
              let payload={};
              if(mode==='type'){
                if(typeof input!=='string'||Buffer.byteLength(input)>32768)throw Error('HTTP runtime input exceeds 32 KiB');
                if(input)masks!.add(input);
                try {payload={json:JSON.parse(input)};} catch {payload={body:input};}
              }
              spent.set(node!.stepId,(spent.get(node!.stepId)??0)+1);
              evidence=undefined;
              const capture=captureEvidence();
              await hooks.phase('Request',()=>measure(position,'request',transaction,label,(timing,onFailure)=>{
                const step=fields(scope.step,'step');
                return checkedRequest({url:choice.url,method:choice.method,followRedirects:false,...payload},
                  {onSensitive,timing,onFailure,fullExchange:options.platformRun||assignment?.platformRun,layers:layersFor(headers),headerOverrides:step.headers,
                    scopedHeadersOnly:new URL(choice.url).origin!==origin,signal:stepSignal,cookies,trace,
                    maxResponseBytes:Math.min(options.maxResponseBytes??32768,32768),
                    parts:requestParts(stepPath(s)+'.request',label)},undefined,step,capture);
              }));
              if(capture&&!evidence)unsafe=true;
            }
          }else{
            if(plans.some(plan=>plan.controls?.length)&&([...vars.sensitive,...sensitive.filter(value=>value.length>=4)].some(Boolean)))
              throw new RuntimeFailure('UNISOLATED_EVIDENCE');
            const active=await session();
            await active.setHeaders(layersFor(headers));
            await active.settle();
            const access=Array.isArray(ai.tools)&&ai.tools.length
              ?tools!.aiAccess(runtimeTools(ai.tools).names,{phase:'runtime',page:active.page,user:scope.user,run},[...sensitive,...vars.sensitive])
              :undefined;
            // The values a platform's instruction names. A secret, or anything holding one, is never sent.
            const platformValues=(names:readonly string[])=>Object.fromEntries(names.map(variable=>{
              const row=Object.hasOwn(scope,variable)?scope[variable]:Object.values(fields(scope.data??{},'data')).map(set=>fields(set,'data')).find(set=>Object.hasOwn(set,variable))?.[variable];
              const text=typeof row==='string'||typeof row==='number'||typeof row==='boolean'?String(row):undefined;
              if(text===undefined||vars.contains(text)||[...vars.sensitive,...sensitive.filter(value=>value.length>=4)].some(secret=>secret&&text.includes(String(secret))))
                throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
              return [variable,text];
            }));
            const execute=(evaluator:Evaluator,managed?:RuntimeOptions)=>
              runRuntimeStep(ai,resolve(ai.input),active,{supportsVision:evaluator.supportsVision,remember:evaluator.remember,
                decide:(...request)=>hooks.phase('Inference',()=>evaluator.decide(...request),clock.off)},
                // Short environment values such as "1" are not secrets and would black out the page.
                stepSignal,access,{budget,clock,onReceipt:record,
                  sample:{gate,vu,iteration:iterationNumber,onSkipped:skipped=>record({...skipped,actionMs:0})},
                  secrets:[...vars.sensitive,...sensitive.filter(value=>value.length>=4)],...managed});
            return hooks.phase('Decision',()=>assignment?.broker
              ?brokerStep(assignment.broker,assignment.runId,assignment.runnerId,node,active.page,stepSignal,record,execute,runtimeOperationBinding(ai.runtimeOperation,ai.runtimeArguments),
                assignment.platformRun?{values:platformValues}:undefined)
              :execute(provider as Evaluator)).catch(hookFailure);
          }
        },
        async shared(s) {
          const action=sharedSteps.get(s)!;
          const spec=fields(resolve(s[action]),action);
          const name=checkShared(action,spec);
          const marks=coordinator&&(action==='publish'||action==='push')?vars.marksIn(spec.value):[];
          const input=action==='publish'||action==='push'?{value:spec.value,...(marks.length&&{sensitive:marks})}:
            action==='increment'?{by:spec.by??1}:
            {timeoutMs:sharedTimeout(spec),...(action==='barrier'?{count:spec.count}:{})};
          const operation={action,name,...input};
          const value=coordinator?await coordinator.apply(operation,stepSignal):await local!.apply(operation,stepSignal);
          if(action==='increment'||action==='await'||action==='pop')return value;
        },
        async assert(s) {
          const predicate=predicates.get(s);
          if(predicate) {
            if(!predicate(scope)) {
              const names:string[]=[];
              condition(s.assert,name=>names.push(name));
              const values=Object.fromEntries(names.map(name=>[name,
                // The condition may stop before a name that has no value.
                (()=>{try{return interpolate('${'+name+'}',scope);}catch{return;}})()]));
              throw noteFailure(Object.assign(Error('Assertion failed'),{name:'AssertionError'}),
                {reason:'condition is false',...(names.length&&{actual:values})});
            }
          } else {
            const {css,text}=fields(resolve(s.assert),'assert');
            await (await session()).execute({assertText:{css,expected:text}});
          }
        },
        async browser(s,_position,stepName) {
          const {save,sensitive:_marked,hooks:_stepHooks,id,label,headers:stepHeaders,ai_fallback:aiFallback,heal:healSetting,intent,visualIgnore,...action}=s;
          const active=await session();
          await active.setHeaders(layersFor([...headers,stepHeaders]));
          const resolved=scriptAccess(action)?action:fields(resolve(action),'browser action');
          const files=uploadFiles(action);
          if(files) {
            const spec=action.action==='upload'?resolved:fields(resolved.upload,'upload');
            spec.files=files.map(file=>localFile(root,file));
          }
          const loads=['go','back','forward','reload'].some(key=>action.action===key||Object.hasOwn(action,key));
          const opens=action.action==='openWindow'||Object.hasOwn(action,'openWindow');
          // Rungs 3-4 need a provider that can decide on page evidence. A managed broker grants decisions per
          // reviewed node, so heal escalation stays off there rather than guessing a grant.
          const evaluator=!assignment?.broker&&typeof provider?.decide==='function'?provider as Evaluator:undefined;
          const verb=typeof action.action==='string'?action.action:Object.keys(action).find(key=>(browserActions as readonly string[]).includes(key));
          // Rungs 3-4 perform the action through the runtime decision loop, so the fence against replaying an
          // uncertain mutation and the decision budget stay the single source of truth. Only the verbs the loop
          // can express escalate; a secret entry never reaches a provider.
          const inner=resolved[verb??''];
          const spec=inner&&typeof inner==='object'?inner as Fields:resolved;
          if(verb==='go')opened=mask(String(spec.url??inner)).replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i,'$1');
          const typed=verb==='type'&&typeof (spec.text??spec.value)==='string'?String(spec.text??spec.value):undefined;
          const authored=action.action===undefined?action[verb??'']:action;
          const written=typeof authored==='string'?undefined:(authored as Fields|undefined)?.text??(authored as Fields|undefined)?.value;
          // A trusted test may name a project file to type, as `upload` does. A page may not, so the name holds no variable.
          const typedFile=options.trustTools&&typed!==undefined?typed===''?[]:written===typed&&projectFile(root,typed):undefined;
          const loopMode=['click','doubleClick','contextClick'].includes(String(verb))?'act' as const:typed!==undefined?'type' as const:undefined;
          const rung=(decisions:number):Rung<never>|undefined=>evaluator&&loopMode&&typeof intent==='string'&&(async()=>{
            const rungClock=decisionClock();
            // The rung gets its own slice of the run budget and hands back what it did not spend.
            const slice={remaining:budget?Math.min(decisions,budget.remaining):decisions};
            const before=slice.remaining;
            try{
              await runRuntimeStep({instruction:intent,action:loopMode,...(typed!==undefined&&{input:typed})},typed,active,
                {supportsVision:evaluator.supportsVision,remember:evaluator.remember,decide:(...request)=>hooks.phase('Inference',()=>evaluator.decide(...request),rungClock.off)},
                stepSignal,undefined,{budget:slice,clock:rungClock,secrets:[...vars.sensitive,...sensitive.filter(value=>value.length>=4)]});
            }catch(error){
              // Nothing was touched when the provider is unsure of the target, so the next rung may try.
              if(error instanceof Error&&error.message==='RUNTIME_AI_TARGET_UNCERTAIN')return undefined;
              throw error;
            }finally{if(budget)budget.remaining-=before-slice.remaining;}
            return {performed:true,to:{instruction:intent},confidence:1,reason:'the runtime decision loop performed the step'};
          })||undefined;
          const runStep=()=>{currentSignal().throwIfAborted();return active.execute(resolved,scope,{
            narrow:rung(1),full:rung(decisionsPerStep),typedFile,
            aiFallback:typeof aiFallback==='boolean'?aiFallback:undefined,frozen:s.mode==='frozen'||options.frozen===true,step:stepName,
            heal:healSetting==='forbidden'?healSetting:healFromStep(healSetting),
            // A heal rides the receipt channel as a row with its own step and heal fields.
            onHeal:heal=>{
              const row={scenario:name,stepId:id??label,iteration:iterationNumber,browser:browserName,step:label,heal};
              receipts.push(JSON.stringify(row));
            }});};
          const det=options.deterministic;
          const execute=det?async()=>{
            const result=await runStep();
            await afterStep(det,active.page,name,next,Number(browserConfiguration(project,scenario).options.timeout??30000),Array.isArray(visualIgnore)?visualIgnore.map(String):[]);
            return result;
          }:runStep;
          // What a step makes of a hidden value is hidden as a whole, before a page or a line can show it.
          const access=scriptAccess(action);
          const code=runsScript(action)?String(spec.code??spec.expression??inner):undefined;
          const reading=code===undefined?['storeCookie','storeStorage'].includes(String(verb)):
            readsStorage.test(code)||vars.contains(code)||!!access?.read.some(name=>Object.hasOwn(scope,name)&&vars.contains(scope[name]));
          const hide=(value:unknown)=>{if(typeof value==='object'&&value||!/^(?:true|false|null|undefined)$/.test(String(value)))onSensitive(value,false);};
          const kept=async()=>{
            const result=await execute();
            if(reading||verb==='storeString'&&vars.contains(result))hide(result);
            if(reading)for(const name of access?.write??[])if(Object.hasOwn(scope,name))hide(scope[name]);
            return result;
          };
          return loads?hooks.phase('Navigation',kept):opens?openPage(kept):kept();
        }
      };
      let next=0;
      async function rest(){
        const ms=wait;
        wait=0;
        if(ms)await delay(ms,undefined,{signal:stepSignal});
      }
      for(const [index,raw] of steps.entries()) try {
        currentSignal().throwIfAborted();
        const held=options.core?.held();
        // Waiting for the parent is not part of a response time.
        if(held)await brokerTime(()=>held);
        if(coordinator)await refresh();
        if(plan.mixed)mixed.sync(scope);
        scope.step={};
        const s=fields(raw,'step');
        authoredStep=s;
        const kind=actions.get(s);
        if(!kind)throw Error('Missing checked step action');
        const control=controlNodes.get(s);
        if(kind!=='ai'&&!control)evidence=undefined;
        // HTTP assertions belong to the request before them, so they run first.
        if((kind!=='ai'&&!control)||plan.executor!=='http')await rest();
        const position=prefix+(index+1);
        next=index+1;
        if(control){
          const localScope=control.kind==='while'||control.kind==='until'?'loop':control.kind==='if'||control.kind==='switch'?'branch':'step';
          const phase=localScope==='loop'?'Loop':localScope==='branch'?'Branch':'Step';
          let routed=false,bodyCount=0,attempt=0,finishing=false,terminalEmitted=false,charged=false;
          let exhaustion:RuntimeFailure|undefined;
          let controlVisitId:string=randomUUID(),lastObservationId:string|undefined,staleObservationId:string|undefined;
          const controlIdentity=controlReceiptIdentity(name,control.path,plan.executor,plan.executor==='http'?'http':browserName,
            run.id,id,iterationNumber,occurrence);
          const executedEffects:number[]=[];
          const reviewedEffects=assignment?controlEffects(s,browserConfiguration(project,scenario).options.baseURL):[];
          const observed=(slot:string)=>(childIndex:number)=>{
            const effectIndex=reviewedEffects.findIndex(item=>item.slot===slot&&item.index===childIndex);
            if(effectIndex>=0)executedEffects.push(effectIndex);
          };
          const terminal=(outcome:'passed'|'operational_failure',reasonCode:string)=>{
            if(terminalEmitted)return;
            terminalEmitted=true;
            const row=controlTerminal(controlIdentity,controlVisitId,attempt,bodyCount,skippedSlots,lastObservationId,outcome,reasonCode,charged);
            receipts.push(JSON.stringify({...row,...(assignment&&{executedEffects}),step:String(s.label??s.id??('Step '+position))}));
            options.onRuntimeReceipt?.(row);
          };
          const skippedSlots:string[]=[];
          let visit:Awaited<ReturnType<typeof openControlVisit>>|undefined;
          let requiredOrigin:string|undefined;
          // The question reads a reply, not a page, when the step before it left one. This is per question, not per plan.
          const viaReply=plan.executor==='http'||replyStep(steps,index)!==undefined;
          const leaf=localScope==='step';
          if(leaf&&options.debug){
            if(options.debug.scripts)await browser?.settle();
            await options.debug.beforeStep(index,browser?.page,position,s,scope);
          }
          const parentHooks=hooks,parentSignal=currentSignal;
          const limit=control.timeoutMs?new AbortController():undefined;
          const expires=performance.now()+(control.timeoutMs??Infinity);
          const expire=()=>limit?.abort(new RuntimeFailure('TIMEOUT'));
          const timer=limit?setTimeout(expire,control.timeoutMs):undefined;
          const deadline=limit?AbortSignal.any([stepSignal,limit.signal]):stepSignal;
          const cancelBrowser=()=>{void browser?.close().catch(()=>{});};
          if(limit){
            // Synchronous hooks can run past a deadline before Node services its timer.
            currentSignal=()=>{
              parentSignal();
              if(performance.now()>=expires&&!limit.signal.aborted)expire();
              return deadline;
            };
            hooks=userHooks(deadline);
            deadline.addEventListener('abort',cancelBrowser,{once:true});
          }
          const timedOut=()=>deadline.aborted&&deadline.reason instanceof RuntimeFailure&&deadline.reason.message==='RUNTIME_AI_TIMEOUT';
          try {
            currentSignal().throwIfAborted();
            if(assignment?.broker&&!preparedControl(s)?.predicate){
              const node=plan.controls?.find(node=>node.path===control.path);
              const revision=assignment.broker.revision;
              // The result of a plugin step came from no request, so it has no origin; the node must still be granted and approved.
              const toolReply=viaReply&&evidence?.origin==='';
              requiredOrigin=toolReply?undefined:viaReply?evidence?.origin||knownOrigin||(node?.refresh?new URL(node.refresh.url).origin:undefined):URL.parse((await session()).page.url())?.origin;
              if(!node||!requiredOrigin&&!toolReply||!revision)throw new RuntimeFailure('NOT_AUTHORIZED');
              visit=await brokerTime(()=>openControlVisit(assignment.broker!,assignment.runId,assignment.runnerId,revision,node,{
                nodeId:node.id,path:node.path,user:id,iteration:iterationNumber,loop:occurrence,attempt:1
              },requiredOrigin,deadline,name));
              controlVisitId=visit.visitId;
            }
            if(!visit&&!provider?.decideControl&&!preparedControl(s)?.predicate)throw Error('AI control requires a decision provider');
            await hooks.phase(phase,()=>hooks.local(s.hooks,localScope,async()=>{
              const recordControl:NonNullable<RuntimeOptions['onReceipt']>=receipt=>{
                if(receipt.reasonCode==='RUNTIME_AI_CANCELLED'&&timedOut())receipt={...receipt,reasonCode:'RUNTIME_AI_TIMEOUT'};
                charged ||= receipt.decisions>0;
                lastObservationId=receipt.observationId??lastObservationId;
                if(!viaReply&&receipt.reasonCode==='RUNTIME_AI_TARGET_CHANGED')staleObservationId=receipt.observationId;
                const row={...controlIdentity,event:'decision' as const,visitId:controlVisitId,chargeStatus:receipt.decisions?'unknown' as const:'unbilled' as const,attempt,...receipt};
                overheadMs+=receipt.aiMs+(receipt.toolMs??0)+(receipt.driverMs??0);
                receipts.push(JSON.stringify({...row,step:String(s.label??s.id??('Step '+position))}));
                options.onRuntimeReceipt?.(row);
              };
              const clock=decisionClock();
              const controlProvider={decideControl:(instruction:string,observation:unknown,signal:AbortSignal)=>
                hooks.phase('Inference',()=>{
                  currentSignal().throwIfAborted();
                  signal.throwIfAborted();
                  return visit?visit.decideControl(instruction,observation,signal):provider!.decideControl!(instruction,observation,signal);
                },clock.off)};
              const evaluate=async (controlSignal:AbortSignal)=>measure(position,'step',transaction,named(String(s.label??s.id??('Step '+position))),()=>hooks.phase('Decision',async()=>{
                attempt++;
                if(viaReply){
                  if(!evidence||unsafe||!masks)throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
                  const result=await evaluateApiControl(preparedControl(s)?.predicate?control.question:controlInstruction(control),evidence.response,{provider:{...provider,...controlProvider} as ApiRuntimeProvider,signal:controlSignal,allowRuntime:true,budget,clock,predicate:preparedControl(s)?.predicate,labels:control.labels,secrets:[...masks,...vars.sensitive]});
                  if(result.reasonCode==='RUNTIME_AI_CANCELLED'&&timedOut())result.reasonCode='RUNTIME_AI_TIMEOUT';
                  if(visit&&result.outcome==='passed'&&result.value!==undefined){
                    try{await brokerTime(()=>visit!.confirm(result.observationId,result.value!,controlSignal));}
                    catch(error){
                      const reason=userSignal.aborted?'CANCELLED':timedOut()?'TIMEOUT':'RECEIPT_UNCONFIRMED';
                      recordControl({...result,invocationId:result.observationId,actionMs:0,value:undefined,
                        outcome:'operational_failure',reasonCode:'RUNTIME_AI_'+reason});
                      if(controlSignal.aborted)throw new RuntimeFailure(reason);
                      throw error;
                    }
                  }
                  recordControl({...result,invocationId:result.observationId,actionMs:0});
                  if(result.outcome!=='passed'||result.value===undefined)throw new RuntimeFailure(result.reasonCode.replace(/^RUNTIME_AI_/,''));
                  return result.value;
                }
                const active=await session();
                await active.setHeaders(layersFor(headers));
                await active.settle();
                return runControlStep(preparedControl(s)?.predicate?control.question:controlInstruction(control),control.labels,active,controlProvider,controlSignal,{budget,clock,predicate:preparedControl(s)?.predicate,requiredOrigin,confirmControl:visit?.confirm,onReceipt:recordControl,secrets:[...vars.sensitive,...sensitive.filter(value=>value.length>=4)]});
              })).catch(error=>{if(clock.failure)throw clock.failure.error;throw error;}) as Promise<boolean|string>;
              let value:boolean|string;
              if(control.maxAttempts){
                // HTTP polling always makes an explicit safe request; it never replays the initiating request.
                const raw=control.kind==='waitFor'?fields(s.waitFor,'waitFor').refresh:s.refresh;
                const refresh=raw===undefined?undefined:fields(raw,'refresh');
                const sourceOrigin=evidence?.origin||knownOrigin||(refresh?new URL(String(refresh.url)).origin:undefined);
                if(viaReply&&(!sourceOrigin||!refresh))throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
                const observe=async()=>{
                  currentSignal().throwIfAborted();
                  if(refresh){
                    const url=new URL(String(refresh.url));
                    if(url.origin!==sourceOrigin)throw new RuntimeFailure('NOT_AUTHORIZED');
                    evidence=undefined;
                    scope.step={};
                    await sendRequest({url:url.href,method:refresh.method??'GET',followRedirects:false},position,
                      named(String(s.label??s.id??('Step '+position))),stepPath(s)+'.refresh',deadline);
                    if(!evidence)throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
                  }
                  return evaluate(deadline);
                };
                const body=()=>withLoopScope(scope,bodyCount++,control.maxAttempts!,()=>hooks.phase('LoopItem',
                  ()=>hooks.item(s.hooks,()=>walk(list(s.steps??s.do,'steps'),transaction,headers,position+'.',deadline,knownOrigin,[...occurrence,bodyCount],observed(childSlots(s)[0]?.key??'')))));

                value=false;
                for(let attempt=0;attempt<control.maxAttempts;attempt++){
                  currentSignal().throwIfAborted();
                  if(control.kind==='until')await body();
                  value=await observe();
                  currentSignal().throwIfAborted();
                  if(control.kind==='while'){
                    if(!value)break;
                    currentSignal().throwIfAborted();
                    await body();
                  }else if(value)break;
                  if(attempt===control.maxAttempts-1){
                    currentSignal().throwIfAborted();
                    exhaustion=new RuntimeFailure('ATTEMPTS_EXHAUSTED');
                    throw exhaustion;
                  }
                  await delay(control.intervalMs!,undefined,{signal:deadline});
                }
                currentSignal().throwIfAborted();
                if((control.kind==='while'||control.kind==='until')&&!bodyCount){
                  skippedSlots.push(...childSlots(s).map(slot=>slot.key));
                  await hooks.event('onSkip');
                  await skipped(list(s.steps??s.do,'steps'),position+'.',record);
                }
              }else value=await evaluate(deadline);
              currentSignal().throwIfAborted();
              if(control.destination)assign(scope,control.destination,value,true);
              if(control.kind==='if'||control.kind==='switch'){
                const chosen=control.kind==='if'?(value===true?'then':'else'):String(value);
                const key=control.kind==='switch'?'cases.'+chosen:chosen;
                const slots=childSlots(s);
                const selected=slots.find(slot=>slot.key===key);
                if(!selected&&control.kind==='switch')throw new RuntimeFailure('DECISION_INVALID');
                for(const slot of slots){
                  if(slot===selected)continue;
                  skippedSlots.push(slot.key);
                  if(slot.steps.length)await hooks.event('onSkip');
                  await skipped(slot.steps,position+'.'+slot.key+'.',record);
                }
                routed=true;
                if(selected)await walk(selected.steps,transaction,headers,position+'.'+selected.key+'.',stepSignal,knownOrigin,occurrence,observed(selected.key));
              }
              if(control.kind!=='decide')evidence=undefined;
            }));
            currentSignal().throwIfAborted();
            finishing=true;
            if(visit)await brokerTime(()=>visit!.finish('passed',bodyCount,skippedSlots));
            terminal('passed','RUNTIME_AI_CONTROL_PASSED');
            if(leaf)options.debug?.afterStep(scope);
          } catch(error){
            if(terminalEmitted)throw error;
            if(control.destination){
              const keys=control.destination.split('.');
              let parent:unknown=scope;
              for(const key of keys.slice(0,-1))parent=isObject(parent)?parent[key]:undefined;
              if(isObject(parent))delete parent[keys.at(-1)!];
            }
            if(!routed&&(control.kind==='if'||control.kind==='switch'))
              for(const slot of childSlots(s)){
                if(!skippedSlots.includes(slot.key))skippedSlots.push(slot.key);
                await skipped(slot.steps,position+'.'+slot.key+'.',record);
              }
            if(!bodyCount&&(control.kind==='while'||control.kind==='until'))
              for(const slot of childSlots(s)){
                if(!skippedSlots.includes(slot.key))skippedSlots.push(slot.key);
                await skipped(slot.steps,position+'.'+slot.key+'.',record);
              }
            const failure=userSignal.aborted?undefined:timedOut()?'timedOut':exhaustion&&error===exhaustion?'exhausted':undefined;
            try{
              if(visit&&!finishing)await brokerTime(()=>visit!.finish(userSignal.aborted?'cancelled':'operational_failure',
                bodyCount,skippedSlots,AbortSignal.timeout(5000),userSignal.aborted||failure?undefined:staleObservationId,failure));
            }
            catch{terminal('operational_failure','RUNTIME_AI_RECEIPT_UNCONFIRMED');throw new RuntimeFailure('RECEIPT_UNCONFIRMED');}
            if(error instanceof RuntimeFailure&&error.message==='RUNTIME_AI_RECEIPT_UNCONFIRMED'){
              terminal('operational_failure',error.message);throw error;
            }
            if(timedOut()){terminal('operational_failure','RUNTIME_AI_TIMEOUT');throw deadline.reason;}
            terminal('operational_failure',userSignal.aborted?'RUNTIME_AI_CANCELLED':
              error instanceof RuntimeFailure&&(error===exhaustion||error.message!=='RUNTIME_AI_ATTEMPTS_EXHAUSTED')?error.message:'RUNTIME_AI_CONTROL_FAILED');
            throw error;
          }finally{
            visit?.close();
            clearTimeout(timer);
            if(limit)deadline.removeEventListener('abort',cancelBrowser);
            hooks=parentHooks;
            currentSignal=parentSignal;
          }
          onChildSuccess?.(index);
          continue;
        }
        if(isContainer(kind)){
          await handlers[kind](s,position,transaction);
          onChildSuccess?.(index);
          continue;
        }
        const label=named(String(s.label??s.id??('Step '+position)));
        if(options.debug?.scripts) await browser?.settle();
        if(options.debug) await options.debug.beforeStep(index,browser?.page,position,s,scope);
        try {
          await measure(position,'step',transaction,label,()=>hooks.phase('Step',()=>
          hooks.local(s.hooks,'step',async()=>{
            currentSignal().throwIfAborted();
            // A `plugin` step runs an external step type. Every other leaf step is a built-in part.
            const result=await handlers[kind==='plugin'?kind:builtin.steps[kind]!](s,position,label);
            if(typeof s.save==='string'){
              if(s.sensitive===true)onSensitive(result,true);
              assign(scope,s.save,result);
            }
            options.debug?.afterStep(scope);
          })));
        } catch(error) {
          observeOperation(s,'operational_failure');
          throw error;
        }
        observeOperation(s,'passed');
        onChildSuccess?.(index);
      } catch(error) {
        await skipped(steps,prefix,record,next);
        throw error;
      }
      await rest();
      if(plan.mixed)mixed.sync(scope);
    }
    // With `onFailure: next-transaction` a failed step ends only its transaction.
    let continued=false;
    async function continues(error:unknown){
      if(plan.onFailure!=='next-transaction'||userSignal.aborted||drained(error)||!(isStepFailure(error)||error instanceof MissingVariable)||browser?.lost)return false;
      // A missed deadline closes the session. The next transaction opens a new one.
      if(browser?.closed){await browser.close().catch(()=>{});browser=undefined;}
      return true;
    }
    // A failed assertion or cleanup is still a failure after this user was cancelled.
    function drained(error:unknown){
      return cancel.signal.aborted&&!signal.aborted&&!(error instanceof AggregateError)&&
        !(error instanceof Error&&error.name==='AssertionError');
    }
    let grace:ReturnType<typeof setTimeout>|undefined;
    function drain(){
      grace??=setTimeout(()=>cancel.abort(new DOMException('Virtual user drain grace exceeded','TimeoutError')),drainGraceMs);
    }
    // Deadline and peer-failure closes retire without a reason and let the iteration finish.
    function resized(){if(retire?.reason==='resize')drain();}
    pacer.stopped.addEventListener('abort',drain,{once:true});
    retire?.addEventListener('abort',resized,{once:true});
    let active=false;
    try {
      if(!await pacer.admit(index,1,retire)) return;
      if(coordinator)await refresh();
      try {scope=iteration(1);}
      catch(error) {if(error instanceof DatasetExhausted&&error.stop)return;throw error;}
      await hooks.phase('User',async()=>{
        // A reserved slot is active only once its data and setup hooks succeeded.
        started?.();
        active=true;
        running++;
        options.onUsers?.(running,failed);
        for(let i=1;;i++) {
          userSignal.throwIfAborted();
          if(i>1){
            if(!await pacer.admit(index,i,retire)) break;
            iterationNumber=i;
            if(coordinator)await refresh();
            // The end of the rows of a dataset with `exhaustion: stop` ends this user without a failed sample.
            try {scope=iteration(i);}
            catch(error) {if(error instanceof DatasetExhausted&&error.stop)break;throw error;}
          }
          const began=performance.now();
          try {
            await hooks.phase('Iteration',()=>hooks.phase('Scenario',()=>hooks.local(scenario.hooks,'scenario',async()=>{
              const headers=[project.headers,scenario.headers];
              if(explicitTransactions.has(plan)) try {await walk(plan.steps,name,headers);}
              catch(error) {
                // A condition that breaks belongs to no transaction, so its failure counts for the scenario.
                if(userSignal.aborted||drained(error)||measured.has(error as object))throw error;
                await measure('root','transaction',name,undefined,()=>{throw error;});
              }
              else await measure('root','transaction',name,undefined,()=>hooks.phase('Transaction',()=>walk(plan.steps,name,headers)));
            })));
            completed++;
            // A target that fails at once must not be called in a tight loop for the whole duration.
            if(continued){
              continued=false;
              if(plan.pacing.durationMs!==null&&performance.now()-began<100)await delay(100,undefined,{signal:userSignal});
            }
          } catch(error) {
            // A stop or the end of the drain time is no failed step, although its error may look like one.
            // A browser that crashed ends this iteration. The next one opens a new browser.
            const reopen=plan.onFailure==='next-transaction'&&!!browser?.lost;
            if(!userSignal.aborted&&!drained(error)&&(reopen||(counted.has(error as object)&&isStepFailure(error)||plan.onFailure==='next-transaction'&&(isStepFailure(error)||error instanceof MissingVariable))&&!browser?.lost)){
              failedIterations++;
              // A missed deadline closes the session. The next iteration opens a new one.
              if(browser&&(reopen||browser.closed)){await browser.close().catch(()=>{});browser=undefined;}
              // A target that fails at once must not be called in a tight loop for the whole duration.
              if(plan.pacing.durationMs!==null&&performance.now()-began<100)await delay(100,undefined,{signal:userSignal});
              continue;
            }
            if(!drained(error))failed++;
            throw error;
          }
        }
      });
    } catch(error) {
      if(!drained(error))throw error;
      cancelled++;
    } finally {
      if(active){
        running--;
        options.onUsers?.(running,failed);
      }
      clearTimeout(grace);
      pacer.stopped.removeEventListener('abort',drain);
      retire?.removeEventListener('abort',resized);
      try {await pagesRead?.();await Promise.all([browser?.close(),tools?.close()]);}
      finally {if(inSession)await plugins?.emit('afterSession',userSignal,{run});}
    }
  }
  let id=0,localUsers=0;
  // Replacement sessions must never reuse another row or partition's user ID.
  let nextUser=total+(partition.index-total%partition.count+partition.count)%partition.count+1;
  const runTools=options.trustTools&&project.hooks?registry(signal,()=>({})):undefined;
  const state={run,tunnel:options.tunnel??{},config:vars.config,shared:vars.shared.values,env:options.env??{},secret:options.secrets??{}};
  const hooks=lifecycle(project,signal,runTools,()=>registry(AbortSignal.timeout(5000),()=>({})),()=>state,()=>({run}),value=>vars.mark(value,true),options.pluginHooks);
  const plugins=options.pluginHooks;
  const hooked=<T>(phase:'Aggregate'|'Report'|'Export',work:()=>T|Promise<T>)=>
    plugins?plugins.around(phase,signal,work,{run},true):work();
  let used:Awaited<ReturnType<typeof usedParts>>|undefined;
  let aggregated=false,exported=false;
  async function aggregate(){
    if(aggregated)return;
    aggregated=true;
    await hooked('Aggregate',()=>writer.finalize());
  }
  async function exportEvidence(){
    if(exported)return;
    exported=true;
    await hooked('Export',async()=>{try {await outcomes.close();} finally {try {await stepEvents?.close();} finally {await exchanges?.finish();}}});
  }
  try {
    await options.onOutput?.(writer);
    // Every part exists before the first request. Managed and native runs have none.
    if(refs.length)used=usedParts(bundle,options,{signal,runId:run.id,partition,warn,fail:error=>halt.abort(error)});
    await used?.start();
    if(plans[0].browserDriver){
      if(!executeBrowserControls)throw Error('Missing native browser control executor');
      options.onExecutionStart?.();
      return await executeBrowserControls(plans[0],{...options,signal},assignment,run.id,writer,receipts,verifiedFiles,formMasks(plans));
    }
    if(native){
      options.onExecutionStart?.();
      return await executeNativeJourney(plans[0],native,assignment,
        {...options,runId:run.id,drainGraceMs,trustTools:options.trustTools?{root}:undefined},writer,receipts,verifiedFiles);
    }
    if(assignment?.shared){
      if(!assignment.partition)throw Error('Missing shared worker partition');
      const hash=coordinationDigest(bundle);
      coordinator=await connectShared(assignment.shared,{...assignment,partition},hash,vars.shared.values,signal,
        values=>vars.mark(values,true));
      signal=AbortSignal.any([signal,coordinator.signal]);
    }else if(sharedSteps.size||Object.hasOwn(project.variables??{},'shared')){
      local=new SharedOperations(vars.shared.values,vars.shared);
    }
    if(participants)signal=AbortSignal.any([signal,participants.signal]);
    const report=await hooks.phase('Run',async()=>{
      const release=core?await core.ready(plans.map(plan=>[...pacerControls,...used?.schedulers.get(plan)?.part.control?.capabilities??[],
        ...plan.pacing.initialConcurrency===undefined?[]:[{kind:'concurrency' as const,unit:'virtual-users' as const}]])):assignment?.releasedAtUnixMs;
      const start=release!==undefined&&partition.count>1?performance.now()+(release-Date.now()):undefined;
      if(start!==undefined&&plans.some(plan=>plan.pacing.durationMs!==null&&start+plan.pacing.durationMs<=performance.now()))
        throw Error('Managed release window already ended');
      signal.throwIfAborted();
      options.onExecutionStart?.();
      // With plugins, results are written inside the run so their events precede afterRun and teardown.
      try {return await hooks.phase('Worker',async()=>{
        const outputs=used?.outputs;
        const jobs=options.spread?[options.spread.run({runId:run.id,signal,writer,record:outcomes.record,
          ...(exchanges&&{exchange:exchanges.record}),
          ...(outputs&&{output:(sample:SampleObservation)=>outputs.add(sample)})})
          .then(total=>{({users:localUsers,completed,failed,cancelled,failedIterations}=total);})]:plans.map(async (plan,planIndex)=>{
          // Stripe the globally numbered user slots across workers, including browser matrices.
          const first=(partition.index-id%partition.count+partition.count)%partition.count;
          const size=plan.concurrency*plan.browsers.length;
          const slots=Math.ceil((size-first)/partition.count);
          const offset=id;
          starts.set(plan,offset);
          id+=size;

          const scheduler=used?.schedulers.get(plan);
          const pacer=createPacer(plan.pacing,slots,signal,used?used.drain:options.drainSignal,
            start===undefined?undefined:{start,first,stride:partition.count,total:size,
              ...(core&&{slots:core.slots.subarray(planIndex*2,planIndex*2+2),atUnixMs:release})},scheduler,builtin.pacing);
          // Execution rows can repeat the same scenario. Keep local actor keys unique
          // and filesystem-safe while preserving the name used by saved samples.
          const actorId=journeyActor(plan,planIndex);
          const initial=plan.pacing.initialConcurrency;
          const pool=initial===undefined?undefined:journeyPool(pacer,
            Array.from({length:slots},(_,i)=>i).sort((a,b)=>
              (first+a*partition.count)%plan.concurrency-(first+b*partition.count)%plan.concurrency),
            Array.from({length:slots},(_,i)=>first+i*partition.count).filter(slot=>slot%plan.concurrency<initial).length,
            (index,original,retire,started)=>{
              const slot=first+index*partition.count;
              const userId=original?offset+slot+1:nextUser;
              if(!original)nextUser+=partition.count;
              return user(plan,userId,plan.browsers[Math.floor(slot/plan.concurrency)]!,pacer,index,retire,()=>{
                localUsers++;
                started();
              // A thread names the slot of a failed user, as a fixed journey does, so the run ends with the same failure on any number of cores.
              }).catch(reason=>{
                core?.failed(planIndex,slot,{name:reason instanceof Error?reason.name:'Error',message:vars.redact(reason instanceof Error?reason.message:'Test failed')});
                throw reason;
              });
            });
          core?.pacer(planIndex,pacer.snapshot);
          options.controls?.registerNative(actorId,{
            runnerId:assignment?.runnerId??'local',scenarioId:plan.scenarioId??plan.name
          },pool?.control??pacer.control);
          try {
            if(pool)return await pool.run();
            localUsers+=slots;
            const users=Array.from({length:slots},(_,index)=>{
              const slot=first+index*partition.count;
              return user(plan,offset+slot+1,plan.browsers[Math.floor(slot/plan.concurrency)]!,pacer,index);
            });
            const results=await Promise.allSettled(users);
            const failure=results.find(r=>r.status==='rejected');
            if(failure){
              const {reason}=failure;
              core?.failed(planIndex,first+results.indexOf(failure)*partition.count,
                {name:reason instanceof Error?reason.name:'Error',message:vars.redact(reason instanceof Error?reason.message:'Test failed')});
              throw reason;
            }
          } finally {
            options.controls?.unregister(actorId);
            pacer.dispose();
          }
        });
        const results=await Promise.allSettled(jobs);
        // Preserve the cause even if a lower-numbered peer rejected on cancellation.
        if(participants?.signal.aborted)throw participantError;
        const rejected=results.find(r=>r.status==='rejected');
        if(rejected) throw rejected.reason;
        return hooked('Report',()=>({users:localUsers,completed,failed,...(failedIterations&&{failedIterations}),...(cancelled&&{cancelled}),directory:options.directory,...(options.drainSignal?.aborted?{drained:true}:{}),...mixedVus,...(plans.some(plan=>plan.scenario.runtimeAi)||account.summary().aiDecisions.count?account.summary():{})}));
      });} finally {
        if(plugins)try {await aggregate();} finally {await exportEvidence();}
      }
    });
    await coordinator?.finish();
    // Outputs get every sample and close before the verdict, so their failure reaches it.
    await used?.close();
    if(used?.failure)throw used.failure;
    return report;
  } catch(thrown) {
    // The failure of a plugin ended the run, whatever the users threw while stopping.
    const error=used?.broken??thrown;
    // A server can echo transformed credentials in arbitrary fields, including
    // object keys and queue names. Never forward dynamic diagnostics to a worker log.
    const captured=assignment?exchanges:undefined;
    if(managedSecrets||captured){
      if(captured&&error instanceof Error&&'status' in error&&typeof error.status==='number'&&
         Number.isInteger(error.status)&&error.status>=100&&error.status<=599)
        throw Error('Managed request failed (HTTP '+error.status+'). Check the failed step in the results.');
      const kind=error instanceof Error&&error.name==='AssertionError'?'assertion':'action';
      throw Error('Managed '+kind+' failed. Check the failed step and response code in the results.');
    }
    throw Error(vars.redact(error instanceof Error?error.message:'Test failed'));
  } finally {
    coordinator?.disconnect();
    await used?.close();
    try {await runTools?.close();} finally {
      try {await aggregate();} finally {await exportEvidence();}
    }
    if(trace) await writeFile(join(options.directory,'apm-trace-applied.jsonl'),trace.confirmation(),{flag:'wx',mode:0o600})
      .catch(()=>process.emitWarning('Could not write managed trace confirmation'));
    await operations?.write(options.directory,run.id);
    if(receipts.length) await writeFile(join(options.directory,run.id+'.ai.ldjson'),receipts.join('\n')+'\n',{flag:'wx',mode:0o600});
  }
}
