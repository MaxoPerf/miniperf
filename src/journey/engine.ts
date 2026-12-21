import {journeyEvidence,safeJourneyLabel,type FailurePreview} from './http-evidence.js';
import {nativeProjection} from './native-projection.js';
import {providerHint} from './provider-defaults.js';
import {executeNativeJourney} from './native-journey.js';
import {resourceReview} from './resource-review.js';
import {runtimeTools} from './runtime-tools.js';
import {scriptAccess} from './script-vars.js';
import {SharedOperations} from './shared-operations.js';
import {connectShared} from './coordinator.js';
import {traceSession} from './trace.js';
import {brokerApiStep,brokerStep} from './broker.js';
import {apiAllow,evaluateApiRuntime,type ApiRuntimeMode,type ApiRuntimeProvider} from './api-runtime.js';
import {AssertionError} from 'node:assert';
import {resolveJudgeSettings,type JudgeContext} from './judge.js';
import {judgeResponse,splitJudge} from './judge-step.js';
import {interruption,outcomeWriter,skipSteps,type JourneyOutcome} from './outcomes.js';
import {RuntimeFailure,type RuntimeOptions} from './runtime.js';
import {checkLoop,createLoop} from './loops.js';
import {aiAccount,budgetCounter,decisionClock,decisionsPerRun,decisionsPerStep} from './decision-budget.js';
import {evidenceKey,runtimeGate,sampledOutReceipt,type RuntimeAiPolicy} from './runtime-sampling.js';
import type {ActiveControlRegistry} from '../controls/registry.js';
import {lifecycle,validateHooks} from './hooks.js';
import {uploadFiles,protoFiles,localFile,coordinationDigest} from './dependencies.js';
import {journeyPool} from './pool.js';
import {MixedState} from './mixed-load.js';
import {createPacer,parseThinkTime} from './pacing.js';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {join} from 'node:path';
import {appendFile,mkdir,writeFile} from 'node:fs/promises';
import {LdjsonWriter} from '../ldjson.js';
import type {SampleObservation} from '../results.js';
import {condition} from './conditions.js';
import {isObject} from '../plan.js';
import {browserActions,sharedFields,type SharedAction} from './declarations.js';
import {protocolRequest,type ProtocolKind} from './protocols.js';
import {checkBrowserKeys,checkStepAction,sharedAction,type ActionKind,browserConfiguration,requiresBrowser,fields,list,positive,only,type Fields,type Journey,type Project} from './project.js';
import {assign,createVariables,prepareDatasets,interpolate,resetNames,resetVariables,resolvedDuration} from './variables.js';
import {createTools} from './tools.js';
import {checkQueryNames,checkedRequest,type HttpRuntimeEvidence} from './http.js';
import {headerLayers,mergeRequestHeaders,ruleTarget} from './header-rules.js';
import {BrowserSelectionError,launchBrowser,validateBrowser} from './browser.js';
import {healDefaults} from './flows.js';
import type {Rung} from './heal.js';
import {checkRuntimeStep,checkStepTools,stepTools,runRuntimeStep,runtimeInstruction,type Evaluator} from './runtime-step.js';
import {afterStep} from './deterministic-replay.js';

// Step-level heal settings in authored snake_case; absent means the permissive default.
function healFromStep(value:unknown){
  const h=(value&&typeof value==='object'?value:{}) as Record<string,unknown>;
  return {maxAttempts:typeof h.max_attempts==='number'?h.max_attempts:healDefaults.maxAttempts,
    confidence:typeof h.confidence==='number'?h.confidence:healDefaults.confidence,
    reviewDiff:typeof h.review_diff==='boolean'?h.review_diff:healDefaults.reviewDiff};
}

interface RunOptions {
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
  provider?:Partial<Evaluator & ApiRuntimeProvider>;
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
  sample?:(sample:SampleObservation)=>void;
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
  options:{trustTools?:boolean;evaluator:boolean;managedRuntime?:boolean;apiEvaluator?:boolean;workers:number;coordinated?:boolean;resourceReads?:boolean;inspectToolStep?:(step:Fields)=>void}) {
  const predicates=new Map<Fields,ReturnType<typeof condition>>();
  const sharedSteps=new Map<Fields,SharedAction>();
  const actions=new Map<Fields,ActionKind>();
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
    function check(steps:unknown[]) {
      let precedingRequest=false;
      for(const value of steps) {
        const s=fields(value,'step');
        const kind=checkStepAction(s,plan.name);
        actions.set(s,kind);
        if(s.sensitive!==undefined&&(typeof s.sensitive!=='boolean'||s.save===undefined))
          throw Error('sensitive: true or false marks a saved step result. Add save to '+plan.name+', or set sensitive on an extractor.');
        if(['upload','download','screenshot','scriptEval','storeEval','assertEval'].some(key=>key===s.action||Object.hasOwn(s,key)))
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
        }else if(kind==='transaction') check(list(s.steps,'steps'));
        else if(kind==='loop') {
          checkLoop(s,plan);
          check(list(s.steps??s.do,'steps'));
        } else if(kind==='branch') {
          only(s,['id','label','hooks','if','then','else'],'if');
          predicates.set(s,condition(s.if));
          check(list(s.then,'then'));
          check(list(s.else??[],'else'));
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
          if(httpAssertion){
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
            if(!(options.apiEvaluator??options.evaluator))throw Error('HTTP runtime AI requires a provider with decideApi');
            apiUsers.add(plan);
          }else{
            checkRuntimeStep(ai,options.trustTools);
            if(Array.isArray(ai.tools)&&ai.tools.length) permissions.add('tools');
            if(!options.evaluator) throw Error('Runtime AI requires an explicit --provider or --runtime-provider.'+providerHint);
          }
        } else if(kind==='call') {
          requireTrust('tools','Tool execution requires --trust-tools');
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
  const journeyEvidenceEligible=explicitHttp&&eligible&&!permissions.size;
  return {predicates,actions,sharedSteps,total,permissions:[...permissions].sort(),browserUsers,apiUsers,journeyEvidenceEligible};
}

export async function executeProject(bundle:Project,options:RunOptions,assignment?:Omit<import('./managed.js').Assignment,'manifestPath'>,
  datasets=prepareDatasets(bundle.project,bundle.root,bundle.plans,assignment?.partition)) {
  const {project,plans,root}=bundle;
  const {provider,drainGraceMs=30000}=options;
  if(!Number.isSafeInteger(drainGraceMs)||drainGraceMs<0||drainGraceMs>2147483647)
    throw Error('drainGraceMs must be an integer from 0 to 2147483647 milliseconds');
  let signal=options.signal;
  let coordinator:Awaited<ReturnType<typeof connectShared>>|undefined;
  const managedSecrets=assignment&&Object.keys(options.secrets??{}).length>0;
  const trace=assignment?.trace?traceSession(assignment.trace):undefined;
  // The scenario's runtimeAi block configures this run: decision limit, cost limit, sampling and verdict reuse.
  const policy=(plans.find(plan=>plan.scenario.runtimeAi)?.scenario.runtimeAi??{}) as RuntimeAiPolicy;
  const limit=policy.budget?.max_decisions??decisionsPerRun;
  const budget={remaining:limit};
  const mixed=new MixedState();
  const warn=options.onWarning??(message=>process.emitWarning(message));
  const counter=budgetCounter(budget,policy.budget?.max_cost_usd,warn);
  const account=aiAccount(budget,limit,counter);
  const gate=runtimeGate(policy,warn);
  const halt=new AbortController();
  signal=AbortSignal.any([signal,halt.signal]);
  const checkBudget=()=>{if(counter.exhausted.exhausted&&policy.budget?.stop_on_exhaust==='hard'&&!halt.signal.aborted)
    halt.abort(new Error('Runtime AI budget exhausted: '+counter.exhausted.reason));};
  const count=(kind:'protocol'|'browser')=>plans.filter(plan=>plan.mixed===kind).reduce((n,plan)=>n+plan.concurrency*plan.browsers.length,0);
  const mixedVus=plans.some(plan=>plan.mixed)?{mixedVus:{protocol:count('protocol'),browser:count('browser')}}:{};
  const sensitive=[...Object.values(options.secrets??{}),...Object.values(options.env??{}),...Object.values(options.browserEndpoint??{})];
  const run={id:assignment?.runId??options.controls?.runId??randomUUID()};
  const partition=assignment?.partition??{index:0,count:1};
  const vars=createVariables(project,root,{datasets,partition,tunnel:options.tunnel,profile:options.profile,secrets:options.secrets,env:options.env,run});
  const grant=assignment?.resourceGrant;
  const review=grant?resourceReview():undefined;
  const {predicates,actions,sharedSteps,total,permissions,browserUsers,apiUsers,journeyEvidenceEligible}=checkProject({project,plans},{
    resourceReads:!!grant,inspectToolStep:review?.visit,
    trustTools:options.trustTools,evaluator:!!assignment?.broker||typeof provider?.decide==='function',managedRuntime:!!assignment?.broker,
    apiEvaluator:!!assignment?.broker||typeof provider?.decideApi==='function',workers:partition.count,coordinated:!!assignment?.shared
  });
  const transactionOnly=(steps:unknown[]):boolean=>steps.length>0 && steps.every(step=>{
    const s=fields(step,'step'), kind=actions.get(s);
    return kind==='transaction' || (kind==='loop' && typeof s.repeat==='number' && s.repeat>0 && transactionOnly(list(s.steps??s.do,'steps')));
  });
  const explicitTransactions=new Set(plans.filter(plan=>transactionOnly(plan.steps)));
  // A connection the plan cannot use must stop the run before any browser in the matrix opens.
  if(options.browserEndpoint) for(const plan of browserUsers) for(const browser of plan.browsers)
    validateBrowser(browser,{...browserConfiguration(project,plan.scenario).options,...options.browserEndpoint});
  // One endpoint is one browser. A matrix would label the same session as several browsers.
  if(options.browserEndpoint&&[...browserUsers].some(plan=>plan.browsers.length>1))
    throw new BrowserSelectionError('A remote browser endpoint serves one browser. Choose one browser per scenario.');
  options.debug?.check?.(plans);
  if(assignment?.captureErrorBodies&&!journeyEvidenceEligible)
    throw Error('Managed capture requires HTTP request steps with stable labels and no privileged actions');
  if(grant){
    const checked=review?.inspect(project,permissions);
    const remaining=grant.expiresAtMs-Date.now();
    if(!checked||checked.sha256!==grant.sha256||checked.reads.some(read=>read.evidence)||
      remaining<=0||remaining>2147483647)throw Error('Invalid or expired managed MCP resource grant');
    signal=AbortSignal.any([signal,AbortSignal.timeout(remaining)]);
  }
  await mkdir(options.directory,{recursive:true});
  const native=nativeProjection(bundle);
  const writer=await LdjsonWriter.create({directory:options.directory,
    ...(native&&{flushIntervalMs:0,maxBufferedSamples:decisionsPerRun*10000}),
    runnerId:assignment?.runnerId,kpiFormat:assignment?'managed-v1':'saved'});
  // Journey capture is off by default. A local run asks with the same variable a managed worker uses.
  const asked=!assignment&&process.env.MAXOPERF_RUNNER_ERROR_BODY_CAPTURE==='1';
  if(asked&&!journeyEvidenceEligible)
    process.emitWarning('Failed-exchange capture is off: it requires HTTP request steps with stable labels and no privileged actions');
  const exchanges=(assignment?assignment.captureErrorBodies:asked&&journeyEvidenceEligible)
    ?journeyEvidence(options.directory,assignment?.runnerId??run.id):undefined;
  const outcomes=outcomeWriter(writer.kpiPath,options.onJourneyOutcome);
  const receipts:string[]=[];
  // Appended as calls finish, so a long load run holds none of them in memory.
  function registry(toolSignal:AbortSignal,origin:()=>Fields){
    return createTools(project,root,toolSignal,options.tunnel,assignment?undefined:receipt=>
      appendFile(join(options.directory,run.id+'.tools.ldjson'),JSON.stringify({...origin(),...receipt})+'\n',{mode:0o600}));
  }
  let failed=0,completed=0,cancelled=0,running=0;
  let local:SharedOperations|undefined;
  const participants=sharedSteps.size||assignment?.shared?new AbortController():undefined;
  let participantError:unknown;
  function user(...args:Parameters<typeof runUser>){
    // Include setup and teardown failures. A normal retirement resolves without
    // interrupting the surviving sessions or their in-flight operations.
    return runUser(...args).catch(error=>{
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
    // Everything this user does observes its own signal, so peers are never interrupted.
    const cancel=new AbortController();
    const userSignal=AbortSignal.any([signal,cancel.signal]);
    const iteration=vars.user(id,scenario,plan);
    async function refresh(){
      if(!coordinator)return;
      const snapshot=await coordinator.apply({action:'snapshot'},userSignal) as Fields;
      userSignal.throwIfAborted();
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
    const tools=options.trustTools||grant?registry(userSignal,origin):undefined;
    let scope:Fields={};
    const resolve=(value:unknown)=>interpolate(value,scope);
    let iterationNumber=1;
    let opening=false;
    // AI inference, tool and driver time so far. Response times leave it out.
    let overheadMs=0;
    const hooks=lifecycle(project,userSignal,tools,()=>registry(AbortSignal.timeout(5000),origin),()=>scope,()=>({
      page:browser?.page,user:scope.user,run,...(opening?{}:{getPage:async()=>(await session()).page})
    }),value=>vars.mark(value,true),options.pluginHooks);
    const plugins=options.pluginHooks;
    const openPage=<T>(work:()=>Promise<T>)=>plugins?plugins.around('Page',userSignal,work,{run}):work();
    let inSession=false;
    async function session():Promise<Awaited<ReturnType<typeof launchBrowser>>> {
      if(browser) return browser;
      if(opening) throw Error('Browser launch already in progress');
      opening=true;
      try {
        inSession=true;
        await plugins?.emit('beforeSession',userSignal,{run});
        return await hooks.phase('Browser',async()=>{
          browser=await openPage(()=>launchBrowser(browserName,
            {...browserConfiguration(project,scenario).options,...options.browserEndpoint},userSignal,
            options.trustTools?join(options.directory,'user-'+id):undefined,options.debug?.fixture,options.debug?.scripts,trace,options.deterministic));
          options.debug?.opened?.(browser.page);
          return browser;
        });
      } finally {opening=false;}
    }
    const execution=plans.indexOf(plan);
    function record(sampleKind:JourneyOutcome['sampleKind'],position:string,outcome:JourneyOutcome['outcome']='skipped',timestampMs=Date.now()){
      return outcomes.record({schemaVersion:'1.0.0',execution,userId:id,iteration:iterationNumber,sampleKind,position,outcome,timestampMs});
    }
    async function measure(position:string,kind:SampleObservation['sampleKind'],label:string,stepLabel:string|undefined,fn:(timing:Pick<SampleObservation,'latencyMs'>,onFailure?: (item:FailurePreview)=>void)=>Promise<unknown>) {
      const start=performance.now(),overheadBefore=overheadMs;
      const timing:Pick<SampleObservation,'latencyMs'>={};
      let error:unknown,code:string|undefined,preview:FailurePreview|undefined;
      try {
        const result=await fn(timing,exchanges&&kind==='request'?item=>{preview=item;}:undefined);
        if(kind==='request') code=String(fields(result,'response').status);
        return result;
      } catch(e) {
        error=e;
        if(e instanceof Error && 'responseCode' in e && typeof e.responseCode==='string') code=e.responseCode;
        else if(e instanceof Error && 'status' in e && typeof e.status==='number'&&Number.isInteger(e.status)&&e.status>=100&&e.status<=599)
          code=String(e.status);
        throw e;
      } finally {
        const interrupted=interruption(error);
        const wallMs=Math.round(performance.now()-start),overhead=overheadMs-overheadBefore;
        const sample:SampleObservation={
          scenarioId:plan.scenarioId??name,scenarioRef:name,executor:assignment?plan.executor:'journey',label,stepLabel,sampleKind:kind,
          timestampMs:Date.now(),elapsedMs:Math.max(0,wallMs-overhead),...(overhead&&{wallMs}),...timing,
          outcome:error===undefined?'passed':error instanceof Error&&error.name==='AssertionError'?'failed_assertion':'failed_error_code',
          ...(code?{responseCode:code}:{}),
          ...(error!==undefined?{error:{code:code??interrupted?.toUpperCase()??'STEP_FAILED',
            message:interrupted==='uncertain'?'Journey outcome uncertain. Check effects before retrying.':
              interrupted==='timed_out'?(error as {safeMessage?:boolean}|undefined)?.safeMessage===true?(error as Error).message:'Journey action timed out':'Journey action failed'}}:{})
        };
        const add=()=>writer.add(sample);
        await (options.pluginHooks?options.pluginHooks.around('Sample',userSignal,add,{run},true):add());
        if(preview)exchanges?.record(sample,preview);
        if(interrupted)await record(sample.sampleKind,position,interrupted,sample.timestampMs);
        options.sample?.(sample);
      }
    }
    const loop=createLoop(plan,userSignal,session);
    // Entries keep authored order and let keys reference variables.
    const rules=[project,scenario].map(owner=>Object.entries(fields(owner.headerRules??{},'headerRules')));
    const layersFor=(plain:unknown[])=>headerLayers(plain.map(resolve),rules.map(resolve));
    // A branch or loop starts a new list. Preserve its structural position so
    // unrelated steps never merge merely because each was first in its list.
    async function walk(steps:unknown[],transaction:string,headers:unknown[],prefix='') {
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
        const response=await hooks.phase('Request',()=>measure(position,'request',transaction,label,async timing=>{
          const step=fields(scope.step,'step');
          const reply=await protocolRequest(kind,spec,{root,timing,headers:mergeRequestHeaders(...headers.map(resolve)),headerOverrides:step.headers,
            signal:userSignal,cookies,onSensitive,maxResponseBytes:options.maxResponseBytes},step);
          if(judge)await judgeResponse(spec,judge,reply,judgeRuntime(position));
          return reply;
        })) as Awaited<ReturnType<typeof protocolRequest>>;
        for(const [key,value] of Object.entries(response.extracted)) assign(scope,key,value);
        return response;
      }
      const handlers:Record<ActionKind,(s:Fields,position:string,label:string)=>Promise<unknown>>={
        async transaction(s,position) {
          const label=String(s.transaction);
          await measure(position,'transaction',label,undefined,()=>hooks.phase('Transaction',()=>
            hooks.local(s.hooks,'transaction',()=>walk(list(s.steps,label),label,[...headers,s.headers],position+'.'))));
        },
        async loop(s,position) {
          let visited=false;
          await hooks.phase('Loop',()=>hooks.local(s.hooks,'loop',()=>
            loop(s,scope,body=>{
              visited=true;
              return hooks.phase('LoopItem',()=>hooks.item(s.hooks,()=>walk(body,transaction,headers,position+'.')));
            })));
          if(!visited){
            await hooks.event('onSkip');
            await skipSteps(list(s.steps??s.do,'steps'),position+'.',record);
          }
        },
        async branch(s,position) {
          await hooks.phase('Branch',()=>hooks.local(s.hooks,'branch',async()=>{
            const branch=predicates.get(s)!(scope)?'then':'else';
            const other=branch==='then'?'else':'then';
            if(list(s[other]??[],'branch').length)await hooks.event('onSkip');
            await skipSteps(list(s[other]??[],'branch'),position+'.'+other+'.',record);
            return walk(list(s[branch]??[],'branch'),transaction,headers,position+'.'+branch+'.');
          }));
        },
        async resetVariables(s) {
          resetVariables(scope,s.resetVariables);
        },
        async request(s,position,label) {
          const {rest:spec,judge}=splitJudge(fields(resolve(s.request),'request'));
          checkQueryNames(s.request,spec);
          const pause=parseThinkTime(spec,'request',parseThinkTime(scenario,name));
          const context=spec.cookieTransfer?(await session()).page.context():undefined;
          const capture=captureEvidence();
          const response=await hooks.phase('Request',()=>measure(position,'request',transaction,label,async (timing,onFailure)=>{
            const step=fields(scope.step,'step');
            const reply=await checkedRequest(spec,{onSensitive,timing,onFailure,layers:layersFor(headers),headerOverrides:step.headers,
              signal:userSignal,cookies,trace,maxResponseBytes:options.maxResponseBytes,async onRetry(status,attempt){
                step.retry={status,attempt};
                await hooks.event('onRetry');
              }},context,step,capture);
            if(judge)await judgeResponse(spec,judge,reply,judgeRuntime(position));
            return reply;
          })) as Awaited<ReturnType<typeof checkedRequest>>;
          if(capture&&!evidence)unsafe=true;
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
            return result;
          });
        },
        async ai(s,position,label) {
          if(!provider&&!assignment?.broker)throw Error('Missing runtime provider');
          const node=plan.runtimeNodes?.get(s);
          if(!node)throw Error('Missing compiled runtime identity');
          const ai=typeof s.ai==='string'?{instruction:s.ai}:fields(s.ai,'ai');
          type Receipt=Parameters<NonNullable<RuntimeOptions['onReceipt']>>[0];
          const record=(receipt:Omit<Receipt,'outcome'>&{outcome:Receipt['outcome']|'skipped'})=>{
            const row={scenario:name,...node,userId:id,iteration:iterationNumber,browser:plan.executor==='http'?'http':browserName,...receipt};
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
            const sampled=gate.sampled(id,iterationNumber);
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
                {mode,...(allow&&{allow:{origins:allow.origins,methods:allow.methods}}),signal:userSignal,allowRuntime:true,
                  budget,clock,secrets:[...new Set([...masks,...present])],
                  provider:{async decideApi(instruction,observation,signal){
                    const lookups=await step.lookups(signal);
                    return hooks.phase('Inference',()=>
                      evaluator.decideApi(instruction,lookups?{...observation,lookups}:observation,signal,step.model),clock.off);
                  }}}));
              if(assignment?.broker){
                await brokerApiStep(assignment.broker,assignment.runId,assignment.runnerId,
                  node,source.origin,userSignal,record,execute);
                return;
              }
              const {observationId,choice,...result}=await execute(provider as ApiRuntimeProvider);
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
                  {onSensitive,timing,onFailure,layers:layersFor(headers),headerOverrides:step.headers,
                    scopedHeadersOnly:new URL(choice.url).origin!==origin,signal:userSignal,cookies,trace,
                    maxResponseBytes:Math.min(options.maxResponseBytes??32768,32768)},undefined,step,capture);
              }));
              if(capture&&!evidence)unsafe=true;
            }
          }else{
            const active=await session();
            await active.setHeaders(layersFor(headers));
            await active.settle();
            const access=Array.isArray(ai.tools)&&ai.tools.length
              ?tools!.aiAccess(runtimeTools(ai.tools).names,{phase:'runtime',page:active.page,user:scope.user,run},[...sensitive,...vars.sensitive])
              :undefined;
            const execute=(evaluator:Evaluator,managed?:RuntimeOptions)=>
              runRuntimeStep(ai,resolve(ai.input),active,{supportsVision:evaluator.supportsVision,
                decide:(...request)=>hooks.phase('Inference',()=>evaluator.decide(...request),clock.off)},
                // Short environment values such as "1" are not secrets and would black out the page.
                userSignal,access,{budget,clock,onReceipt:record,
                  sample:{gate,vu:id,iteration:iterationNumber,onSkipped:skipped=>record({...skipped,actionMs:0})},
                  secrets:[...vars.sensitive,...sensitive.filter(value=>value.length>=4)],...managed});
            return hooks.phase('Decision',()=>assignment?.broker
              ?brokerStep(assignment.broker,assignment.runId,assignment.runnerId,node,active.page,userSignal,record,execute)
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
          const value=coordinator?await coordinator.apply(operation,userSignal):await local!.apply(operation,userSignal);
          if(action==='increment'||action==='await'||action==='pop')return value;
        },
        async assert(s) {
          const predicate=predicates.get(s);
          if(predicate) {
            if(!predicate(scope)) throw Object.assign(Error('Assertion failed'),{name:'AssertionError'});
          } else {
            const {css,text}=fields(resolve(s.assert),'assert');
            await (await session()).execute({assertText:{css,expected:text}});
          }
        },
        async browser(s) {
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
          const typed=verb==='type'&&typeof (spec.text??spec.value)==='string'?String(spec.text??spec.value):undefined;
          const loopMode=['click','doubleClick','contextClick'].includes(String(verb))?'act' as const:typed!==undefined?'type' as const:undefined;
          const rung=(decisions:number):Rung<never>|undefined=>evaluator&&loopMode&&typeof intent==='string'&&(async()=>{
            const rungClock=decisionClock();
            // The rung gets its own slice of the run budget and hands back what it did not spend.
            const slice={remaining:budget?Math.min(decisions,budget.remaining):decisions};
            const before=slice.remaining;
            try{
              await runRuntimeStep({instruction:intent,action:loopMode,...(typed!==undefined&&{input:typed})},typed,active,
                {supportsVision:evaluator.supportsVision,decide:(...request)=>hooks.phase('Inference',()=>evaluator.decide(...request),rungClock.off)},
                userSignal,undefined,{budget:slice,clock:rungClock,secrets:[...vars.sensitive,...sensitive.filter(value=>value.length>=4)]});
            }catch(error){
              // Nothing was touched when the provider is unsure of the target, so the next rung may try.
              if(error instanceof Error&&error.message==='RUNTIME_AI_TARGET_UNCERTAIN')return undefined;
              throw error;
            }finally{if(budget)budget.remaining-=before-slice.remaining;}
            return {performed:true,to:{instruction:intent},confidence:1,reason:'the runtime decision loop performed the step'};
          })||undefined;
          const runStep=()=>active.execute(resolved,scope,{
            narrow:rung(1),full:rung(decisionsPerStep),
            aiFallback:typeof aiFallback==='boolean'?aiFallback:undefined,frozen:s.mode==='frozen'||options.frozen===true,
            heal:healSetting==='forbidden'?healSetting:healFromStep(healSetting),
            // A heal rides the receipt channel as a row with its own step and heal fields.
            onHeal:heal=>{
              const row={scenario:name,stepId:id??label,iteration:iterationNumber,browser:browserName,step:label,heal};
              receipts.push(JSON.stringify(row));
            }});
          const det=options.deterministic;
          const execute=det?async()=>{
            const result=await runStep();
            await afterStep(det,active.page,name,next,Number(browserConfiguration(project,scenario).options.timeout??30000),Array.isArray(visualIgnore)?visualIgnore.map(String):[]);
            return result;
          }:runStep;
          return loads?hooks.phase('Navigation',execute):opens?openPage(execute):execute();
        }
      };
      let next=0;
      async function rest(){
        const ms=wait;
        wait=0;
        if(ms)await delay(ms,undefined,{signal:userSignal});
      }
      for(const [index,raw] of steps.entries()) try {
        userSignal.throwIfAborted();
        if(coordinator)await refresh();
        if(plan.mixed)mixed.sync(scope);
        scope.step={};
        const s=fields(raw,'step');
        const kind=actions.get(s);
        if(!kind)throw Error('Missing checked journey action');
        if(kind!=='ai')evidence=undefined;
        // HTTP assertions belong to the request before them, so they run first.
        if(kind!=='ai'||plan.executor!=='http')await rest();
        const position=prefix+(index+1);
        next=index+1;
        if(isContainer(kind)){
          await handlers[kind](s,position,transaction);
          continue;
        }
        const label=String(s.label??s.id??('Step '+position));
        if(options.debug?.scripts) await browser?.settle();
        if(options.debug) await options.debug.beforeStep(index,browser?.page,position,s,scope);
        await measure(position,'step',transaction,label,()=>hooks.phase('Step',()=>
          hooks.local(s.hooks,'step',async()=>{
            const result=await handlers[kind](s,position,label);
            if(typeof s.save==='string'){
              if(s.sensitive===true)onSensitive(result,true);
              assign(scope,s.save,result);
            }
            options.debug?.afterStep(scope);
          })));
      } catch(error) {
        await skipSteps(steps,prefix,record,next);
        throw error;
      }
      await rest();
      if(plan.mixed)mixed.sync(scope);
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
    let counted=false;
    try {
      if(!await pacer.admit(index,1,retire)) return;
      if(coordinator)await refresh();
      scope=iteration(1);
      await hooks.phase('User',async()=>{
        // A reserved slot is active only once its data and setup hooks succeeded.
        started?.();
        counted=true;
        options.onUsers?.(++running,failed);
        for(let i=1;;i++) {
          userSignal.throwIfAborted();
          if(i>1){
            if(!await pacer.admit(index,i,retire)) break;
            iterationNumber=i;
            if(coordinator)await refresh();
            scope=iteration(i);
          }
          try {
            await hooks.phase('Iteration',()=>hooks.phase('Scenario',()=>hooks.local(scenario.hooks,'scenario',async()=>{
              const headers=[project.headers,scenario.headers];
              if(explicitTransactions.has(plan)) await walk(plan.steps,name,headers);
              else await measure('root','transaction',name,undefined,()=>hooks.phase('Transaction',()=>walk(plan.steps,name,headers)));
            })));
            completed++;
          } catch(error) {
            if(!drained(error))failed++;
            throw error;
          }
        }
      });
    } catch(error) {
      if(!drained(error))throw error;
      cancelled++;
    } finally {
      if(counted)options.onUsers?.(--running,failed);
      clearTimeout(grace);
      pacer.stopped.removeEventListener('abort',drain);
      retire?.removeEventListener('abort',resized);
      try {await Promise.all([browser?.close(),tools?.close()]);}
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
  let aggregated=false,exported=false;
  async function aggregate(){
    if(aggregated)return;
    aggregated=true;
    await hooked('Aggregate',()=>writer.finalize());
  }
  async function exportEvidence(){
    if(exported)return;
    exported=true;
    await hooked('Export',async()=>{try {await outcomes.close();} finally {await exchanges?.finish();}});
  }
  try {
    await options.onOutput?.(writer);
    if(native){
      options.onExecutionStart?.();
      return await executeNativeJourney(plans[0],native,assignment,
        {...options,drainGraceMs,trustTools:options.trustTools?{root}:undefined},writer,receipts);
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
      const release=assignment?.releasedAtUnixMs;
      const start=release!==undefined&&partition.count>1?performance.now()+(release-Date.now()):undefined;
      if(start!==undefined&&plans.some(plan=>plan.pacing.durationMs!==null&&start+plan.pacing.durationMs<=performance.now()))
        throw Error('Managed release window already ended');
      signal.throwIfAborted();
      options.onExecutionStart?.();
      // With plugins, results are written inside the run so their events precede afterRun and teardown.
      try {return await hooks.phase('Worker',async()=>{
        const jobs=plans.map(async (plan,planIndex)=>{
          // Stripe the globally numbered user slots across workers, including browser matrices.
          const first=(partition.index-id%partition.count+partition.count)%partition.count;
          const size=plan.concurrency*plan.browsers.length;
          const slots=Math.ceil((size-first)/partition.count);
          const offset=id;
          id+=size;

          const pacer=createPacer(plan.pacing,slots,signal,options.drainSignal,
            start===undefined?undefined:{start,first,stride:partition.count,total:size});
          // Execution rows can repeat the same scenario. Keep local actor keys unique
          // and filesystem-safe while preserving the name used by saved samples.
          const actorId='journey-'+(plan.scenarioId??'local-'+(planIndex+1));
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
              });
            });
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
            if(failure) throw failure.reason;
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
        return hooked('Report',()=>({users:localUsers,completed,failed,...(cancelled&&{cancelled}),directory:options.directory,...(options.drainSignal?.aborted?{drained:true}:{}),...mixedVus,...(plans.some(plan=>plan.scenario.runtimeAi)||account.summary().aiDecisions.count?account.summary():{})}));
      });} finally {
        if(plugins)try {await aggregate();} finally {await exportEvidence();}
      }
    });
    await coordinator?.finish();
    return report;
  } catch(error) {
    // A server can echo transformed credentials in arbitrary fields, including
    // object keys and queue names. Never forward dynamic diagnostics to a worker log.
    const captured=assignment?exchanges:undefined;
    if(managedSecrets||captured){
      if(captured&&error instanceof Error&&'status' in error&&typeof error.status==='number'&&
         Number.isInteger(error.status)&&error.status>=100&&error.status<=599)
        throw Error('Managed journey request failed (HTTP '+error.status+'). Check the failed step in the results.');
      const kind=error instanceof Error&&error.name==='AssertionError'?'assertion':'action';
      throw Error('Managed journey '+kind+' failed. Check the failed step and response code in the results.');
    }
    throw Error(vars.redact(error instanceof Error?error.message:'Journey failed'));
  } finally {
    coordinator?.disconnect();
    try {await runTools?.close();} finally {
      try {await aggregate();} finally {await exportEvidence();}
    }
    if(trace) await writeFile(join(options.directory,'apm-trace-applied.jsonl'),trace.confirmation(),{flag:'wx',mode:0o600})
      .catch(()=>process.emitWarning('Could not write managed trace confirmation'));
    if(receipts.length) await writeFile(join(options.directory,run.id+'.ai.ldjson'),receipts.join('\n')+'\n',{flag:'wx',mode:0o600});
  }
}
