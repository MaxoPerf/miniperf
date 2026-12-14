import {journeyEvidence,safeJourneyLabel,type FailurePreview} from './http-evidence.js';
import {nativeProjection} from './native-projection.js';
import {executeNativeJourney} from './native-journey.js';
import {resourceReview} from './resource-review.js';
import {runtimeTools} from './runtime-tools.js';
import {scriptAccess} from './script-vars.js';
import {connectShared} from './coordinator.js';
import {traceSession} from './trace.js';
import {brokerApiStep,brokerStep} from './broker.js';
import {evaluateApiRuntime,type ApiRuntimeProvider} from './api-runtime.js';
import {AssertionError} from 'node:assert';
import type {RuntimeOptions} from './runtime.js';
import {checkLoop,createLoop} from './loops.js';
import {decisionsPerRun} from './decision-budget.js';
import type {ActiveControlRegistry} from '../controls/registry.js';
import {lifecycle,validateHooks} from './hooks.js';
import {uploadFiles,localFile,coordinationDigest} from './dependencies.js';
import {journeyPool} from './pool.js';
import {createPacer} from './pacing.js';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {LdjsonWriter} from '../ldjson.js';
import type {SampleObservation} from '../results.js';
import {condition} from './conditions.js';
import {isObject} from '../plan.js';
import {sharedFields,browserConfiguration,requiresBrowser,fields,list,positive,only,type Fields,type Journey,type Project} from './project.js';
import {assign,createVariables,prepareDatasets,interpolate,resetNames,resetVariables,resolvedDuration} from './variables.js';
import {createTools} from './tools.js';
import {checkQueryNames,checkedRequest,type HttpRuntimeEvidence} from './http.js';
import {launchBrowser,isBrowserStep} from './browser.js';
import {checkRuntimeStep,runRuntimeStep,runtimeInstruction,type Evaluator} from './runtime-step.js';

interface RunOptions {
  debug?:{
    scripts?:boolean;
    fixture:NonNullable<Parameters<typeof launchBrowser>[4]>;
    beforeStep:(index:number,page?:import('playwright-core').Page)=>Promise<void>;
    afterStep:(scope:Fields)=>void;
  };
  directory:string;
  tunnel?:Record<string,string>;
  controls?:ActiveControlRegistry;
  /** Stop admitting iterations. The regular signal still cancels work in flight. */
  drainSignal?:AbortSignal;
  maxResponseBytes?:number;
  signal:AbortSignal;
  profile?:string;
  secrets?:Record<string,string>;
  env?:Record<string,string>;
  trustTools?:boolean;
  provider?:Partial<Evaluator & ApiRuntimeProvider>;
  onRuntimeReceipt?:(receipt:import('./runtime-step.js').ReplayReceipt)=>void;
  /** Once per execution after run setup and before dispatching scenario workers. */
  onExecutionStart?:()=>void;
  sample?:(sample:SampleObservation)=>void;
}
// HTTP needs explicit removals until the transport applies its cookie policy.
export function mergeRequestHeaders(...sources:unknown[]) {
  const result:Record<string,string|null> = Object.create(null);
  for(const source of sources) for(const [key,value] of Object.entries(fields(source??{},'headers'))) {
    if(value!==null && typeof value!=='string') throw Error('Expected a string header');
    result[key.toLowerCase()]=value;
  }
  return result;
}

export function mergeHeaders(...sources:unknown[]) {
  const result:Record<string,string> = Object.create(null);
  for(const [key,value] of Object.entries(mergeRequestHeaders(...sources))) {
    if(value!==null) result[key]=value;
  }
  return result;
}
function sharedTimeout(spec:Fields) {
  if (spec.timeout!==undefined && spec.timeoutMs!==undefined) throw Error('Use either timeout or timeoutMs');
  return positive(spec.timeoutMs??resolvedDuration(spec.timeout??'30s','shared timeout'),'timeoutMs',2147483647);
}

function checkShared(action:string,spec:Fields) {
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

// Shared by the executor and the offline package inspector. Only examine
// compiled actions here. Never resolve credentials, import tools or launch a driver.
export function checkProject({project,plans}:Pick<Project,'project'|'plans'>,
  options:{trustTools?:boolean;evaluator:boolean;apiEvaluator?:boolean;workers:number;coordinated?:boolean;resourceReads?:boolean;inspectToolStep?:(step:Fields)=>void}) {
  const predicates=new Map<Fields,ReturnType<typeof condition>>();
  const sharedSteps=new Map<Fields,string>();
  const total=plans.reduce((n,p)=>n+p.concurrency*p.browsers.length,0);
  positive(total,'local user count',10000);
  const permissions=new Set<string>();
  const browserUsers=new Set<Journey>();
  const apiUsers=new Set<Journey>();
  let explicitHttp=false;
  let eligible=!project.datasets&&!Object.hasOwn(project.variables??{},'shared');
  function requireTrust(kind:string,message:string){
    permissions.add(kind);
    if(!options.trustTools&&!(kind==='tools'&&options.resourceReads)) throw Error(message);
  }
  if(project.tools||project.mcp) requireTrust('tools','Review project tools and enable --trust-tools to execute them');
  if(project.hooks) permissions.add('hooks');
  validateHooks(project.hooks,'project');
  for(const plan of plans) {
    if(plan.driver||plan.loopFiles?.size||!safeJourneyLabel(plan.name))eligible=false;
    if(plan.scenario.hooks) permissions.add('hooks');
    validateHooks(plan.scenario.hooks,'scenario');
    const opts=browserConfiguration(project,plan.scenario).options;
    if(['trace','video','har'].some(k=>k in opts)) throw Error('Use browser.recording to save artifacts under the run directory');
    if(['executablePath','wsEndpoint','cdp','recording'].some(k=>k in opts))
      requireTrust('browser-options','Review browser paths and connections before enabling --trust-tools');
    if(!plan.steps.length) throw Error(plan.name+' has no steps');
    function check(steps:unknown[]) {
      let precedingRequest=false;
      for(const value of steps) {
        const s=fields(value,'step');
        if(['upload','screenshot','scriptEval','storeEval','assertEval'].some(key=>key===s.action||Object.hasOwn(s,key)))
          requireTrust('browser-actions','Review browser files and scripts before enabling --trust-tools');
        scriptAccess(s);
        if(s.hooks) permissions.add('hooks');
        if(s.ai!==undefined||s.call!==undefined)options.inspectToolStep?.(s);
        if(s.ai!==undefined||s.transaction!==undefined&&!safeJourneyLabel(s.transaction))eligible=false;
        if(s.request!==undefined){
          explicitHttp=true;
          if(!safeJourneyLabel(s.label??s.id??'Step'))eligible=false;
        }
        const httpAssertion=plan.executor==='http'&&s.ai!==undefined;
        if(!httpAssertion&&requiresBrowser(s)) browserUsers.add(plan);
        if(!httpAssertion)precedingRequest=s.request!==undefined;
        validateHooks(s.hooks,s.transaction!==undefined?'transaction':
          s.repeat!==undefined||s['for-each']!==undefined?'loop':s.if!==undefined?'branch':'step');
        const sharedAction=Object.keys(sharedFields).find(k=>Object.hasOwn(s,k));
        const actions=['resetVariables','transaction','if','repeat','for-each','call','ai','request','assert',...Object.keys(sharedFields)];
        if(actions.filter(k=>Object.hasOwn(s,k)).length+Number(isBrowserStep(s))!==1) throw Error('Expected exactly one step action in '+plan.name);
        if(s.resetVariables!==undefined){
          only(s,['id','label','resetVariables','hooks'],'resetVariables');
          resetNames(s.resetVariables);
        }else if(s.transaction!==undefined) check(list(s.steps,'steps'));
        else if(s.repeat!==undefined || s['for-each']!==undefined) {
          checkLoop(s,plan);
          check(list(s.steps??s.do,'steps'));
        } else if(s.if!==undefined) {
          only(s,['id','label','hooks','if','then','else'],'if');
          predicates.set(s,condition(s.if));
          check(list(s.then,'then'));
          check(list(s.else??[],'else'));
        } else if(s.assert!==undefined) {
          only(s,['id','label','assert','hooks'],'assert');
          if(isObject(s.assert) && Object.hasOwn(s.assert,'css')) {
            only(s.assert,['css','text'],'assert');
            if(typeof s.assert.css!=='string'||!Object.hasOwn(s.assert,'text')) throw Error('Expected CSS selector and text');
          } else predicates.set(s,condition(s.assert));
        } else if(sharedAction) {
          if(options.workers>1&&!options.coordinated) throw Error('Shared actions require a single worker or a shared coordinator');
          only(s,['id','label','hooks','save',sharedAction],sharedAction);
          const spec=fields(s[sharedAction],sharedAction);
          const isTemplate=(value:unknown)=>typeof value==='string' && value.includes('${');
          const validation={...spec};
          for(const k of ['timeoutMs','timeout','count','by']) if(isTemplate(spec[k])) validation[k]=1;
          checkShared(sharedAction,validation);
          sharedSteps.set(s,sharedAction);
        } else if(s.ai!==undefined) {
          const ai=fields(s.ai,'runtime action');
          if(httpAssertion){
            if(ai.action!=='assert'||ai.input!==undefined)throw Error('HTTP runtime AI supports only assertions');
            if(ai.tools!==undefined&&(!Array.isArray(ai.tools)||ai.tools.length))
              throw Error('HTTP runtime AI does not support tools');
            if(!precedingRequest)throw Error('HTTP runtime AI requires a preceding request in the same step list');
            const instruction=runtimeInstruction(ai);
            if(!instruction.trim()||instruction.length>2000)
              throw Error('HTTP runtime AI requires 1–2000 characters including inherited instructions');
            if(!(options.apiEvaluator??options.evaluator))throw Error('HTTP runtime AI requires a provider with decideApi');
            apiUsers.add(plan);
          }else{
            checkRuntimeStep(ai,options.trustTools);
            if(Array.isArray(ai.tools)&&ai.tools.length) permissions.add('tools');
            if(!options.evaluator) throw Error('Runtime AI requires an explicit --provider or --runtime-provider');
          }
        } else if(s.call!==undefined) {
          requireTrust('tools','Tool execution requires --trust-tools');
        }
      }
    }
    check(plan.steps);
    if(plan.pacing.rampWorkers!==undefined && browserUsers.has(plan))
      throw Error('rampWorkers requires HTTP steps without browser actions or cookie transfer');
  }
  if(options.coordinated&&(permissions.has('hooks')||permissions.has('tools')))
    throw Error('Shared coordinator requires a project without hooks or tools');
  const journeyEvidenceEligible=explicitHttp&&eligible&&!permissions.size&&!sharedSteps.size;
  return {predicates,sharedSteps,total,permissions:[...permissions].sort(),browserUsers,apiUsers,journeyEvidenceEligible};
}

export async function executeProject(bundle:Project,options:RunOptions,assignment?:Omit<import('./managed.js').Assignment,'manifestPath'>,
  datasets=prepareDatasets(bundle.project,bundle.root,bundle.plans,assignment?.partition)) {
  const {project,plans,root}=bundle;
  const {provider}=options;
  let signal=options.signal;
  let coordinator:Awaited<ReturnType<typeof connectShared>>|undefined;
  const managedSecrets=assignment&&Object.keys(options.secrets??{}).length>0;
  const trace=assignment?.trace?traceSession(assignment.trace):undefined;
  const budget={remaining:decisionsPerRun};
  const sensitive=[...Object.values(options.secrets??{}),...Object.values(options.env??{})];
  const run={id:assignment?.runId??options.controls?.runId??randomUUID()};
  const partition=assignment?.partition??{index:0,count:1};
  const vars=createVariables(project,root,{datasets,partition,tunnel:options.tunnel,profile:options.profile,secrets:options.secrets,env:options.env,run});
  const grant=assignment?.resourceGrant;
  const review=grant?resourceReview():undefined;
  const {predicates,sharedSteps,total,permissions,apiUsers,journeyEvidenceEligible}=checkProject({project,plans},{
    resourceReads:!!grant,inspectToolStep:review?.visit,
    trustTools:options.trustTools,evaluator:!!assignment?.broker||typeof provider?.decide==='function',
    apiEvaluator:!!assignment?.broker||typeof provider?.decideApi==='function',workers:partition.count,coordinated:!!assignment?.shared
  });
  if(assignment?.captureErrorBodies&&!journeyEvidenceEligible)
    throw Error('Managed capture requires deterministic HTTP request steps without data sources, shared state or privileged actions');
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
  const exchanges=assignment?.captureErrorBodies?journeyEvidence(options.directory,assignment.runnerId):undefined;
  const receipts:string[]=[];
  let failed=0,completed=0;
  async function user(plan:Journey,id:number,browserName:string,pacer:ReturnType<typeof createPacer>,index:number,retire?:AbortSignal,started?:()=>void) {
    const {name,scenario}=plan;
    const iteration=vars.user(id,scenario,plan);
    async function refresh(){
      if(!coordinator)return;
      const snapshot=await coordinator.apply({action:'snapshot'}) as Fields;
      // Preserve the shared object captured by variable defaults.
      Object.assign(vars.shared.values,snapshot);
    }
    const cookies=new Map<string,string>();
    // A later response can echo an earlier request. Keep the masks per user
    // across iterations, but never carry the response across step lists.
    const masks=apiUsers.has(plan)?new Set(sensitive.filter(Boolean)):undefined;
    let unsafe=false;
    let browser:Awaited<ReturnType<typeof launchBrowser>>|undefined;
    const tools=options.trustTools||grant?createTools(project,root,signal,options.tunnel):undefined;
    let scope:Fields={};
    const resolve=(value:unknown)=>interpolate(value,scope);
    let iterationNumber=1;
    let opening=false;
    const hooks=lifecycle(project,root,signal,tools,()=>scope,()=>({
      page:browser?.page,user:scope.user,run,...(opening?{}:{getPage:async()=>(await session()).page})
    }));
    async function session():Promise<Awaited<ReturnType<typeof launchBrowser>>> {
      if(browser) return browser;
      if(opening) throw Error('Browser launch already in progress');
      opening=true;
      try {
        return await hooks.phase('Browser',async()=>browser=await launchBrowser(browserName,
          browserConfiguration(project,scenario).options,signal,
          options.trustTools?join(options.directory,'user-'+id):undefined,options.debug?.fixture,options.debug?.scripts,trace));
      } finally {opening=false;}
    }
    async function measure(kind:SampleObservation['sampleKind'],label:string,stepLabel:string|undefined,fn:(onFailure?: (item:FailurePreview)=>void)=>Promise<unknown>) {
      const start=performance.now();
      let error:unknown,code:string|undefined,preview:FailurePreview|undefined;
      try {
        const result=await fn(exchanges&&kind==='request'?item=>{preview=item;}:undefined);
        if(kind==='request') code=String(fields(result,'response').status);
        return result;
      } catch(e) {
        error=e;
        if(e instanceof Error && 'status' in e && typeof e.status==='number'&&Number.isInteger(e.status)&&e.status>=100&&e.status<=599)
          code=String(e.status);
        throw e;
      } finally {
        const sample:SampleObservation={
          scenarioId:plan.scenarioId??name,scenarioRef:name,executor:assignment?plan.executor:'journey',label,stepLabel,sampleKind:kind,
          timestampMs:Date.now(),elapsedMs:Math.round(performance.now()-start),
          outcome:error===undefined?'passed':error instanceof Error&&error.name==='AssertionError'?'failed_assertion':'failed_error_code',
          ...(code?{responseCode:code}:{}),
          ...(error!==undefined?{error:{code:code??'STEP_FAILED',message:'Journey action failed'}}:{})
        };
        await writer.add(sample);
        if(preview)exchanges?.record(sample,preview);
        options.sample?.(sample);
      }
    }
    const loop=createLoop(plan,signal,session);
    // A branch or loop starts a new list. Preserve its structural position so
    // unrelated steps never merge merely because each was first in its list.
    async function walk(steps:unknown[],transaction:string,headers:unknown[],prefix='') {
      let evidence:HttpRuntimeEvidence|undefined;
      for(const [index,raw] of steps.entries()) {
        signal.throwIfAborted();
        if(coordinator)await refresh();
        scope.step={};
        const s=fields(raw,'step');
        if(s.ai===undefined)evidence=undefined;
        const position=prefix+(index+1);
        if(s.transaction!==undefined) {
          const label=String(s.transaction);
          await measure('transaction',label,undefined,()=>hooks.phase('Transaction',()=>
            hooks.local(s.hooks,'transaction',()=>walk(list(s.steps,label),label,[...headers,s.headers],position+'.'))));
          continue;
        }
        if(s.repeat!==undefined||s['for-each']!==undefined) {
          await hooks.phase('Loop',()=>hooks.local(s.hooks,'loop',()=>
            loop(s,scope,body=>hooks.phase('LoopItem',()=>
              hooks.item(s.hooks,()=>walk(body,transaction,headers,position+'.'))))));
          continue;
        }
        if(s.if!==undefined) {
          await hooks.phase('Branch',()=>hooks.local(s.hooks,'branch',()=>{
            const branch=predicates.get(s)!(scope)?'then':'else';
            return walk(list(s[branch]??[],'branch'),transaction,headers,position+'.'+branch+'.');
          }));
          continue;
        }
        const label=String(s.label??s.id??('Step '+position));
        if(options.debug?.scripts) await browser?.settle();
        if(options.debug) await options.debug.beforeStep(index,browser?.page);
        await measure('step',transaction,label,()=>hooks.phase('Step',()=>
          hooks.local(s.hooks,'step',async()=>{
            let result:unknown;
            if(s.resetVariables!==undefined){
              resetVariables(scope,s.resetVariables);
            }else if(s.request!==undefined) {
              const spec=fields(resolve(s.request),'request');
              checkQueryNames(s.request,spec);
              const context=spec.cookieTransfer?(await session()).page.context():undefined;
              const capture=masks&&!unsafe?(data:HttpRuntimeEvidence)=>{
                for(const value of data.secrets){
                  if(value)masks.add(value);
                  if(masks.size>128)return;
                }
                evidence=data;
              }:undefined;
              const response=await hooks.phase('Request',()=>measure('request',transaction,label,async onFailure=>{
                const step=fields(scope.step,'step');
                return checkedRequest(spec,{onFailure,headers:mergeRequestHeaders(...headers.map(resolve)),headerOverrides:step.headers,
                  signal,cookies,trace,maxResponseBytes:options.maxResponseBytes},context,step,capture);
              })) as Awaited<ReturnType<typeof checkedRequest>>;
              if(capture&&!evidence)unsafe=true;
              for(const [key,value] of Object.entries(response.extracted)) assign(scope,key,value);
              result=response;
            } else if(typeof s.call==='string' && tools) {
              result=await hooks.phase('Tool',()=>tools.call(s.call as string,fields(resolve(s.with??{}),'tool arguments'),{page:browser?.page,getPage:async()=>(await session()).page,user:scope.user,run}));
            } else if(s.ai!==undefined && (provider||assignment?.broker)) {
              const node=plan.runtimeNodes?.get(s);
              if(!node)throw Error('Missing compiled runtime identity');
              const ai=typeof s.ai==='string'?{instruction:s.ai}:fields(s.ai,'ai');
              const record:NonNullable<RuntimeOptions['onReceipt']>=receipt=>{
                const row={scenario:name,...node,userId:id,iteration:iterationNumber,browser:plan.executor==='http'?'http':browserName,...receipt};
                receipts.push(JSON.stringify({...row,step:label}));
                options.onRuntimeReceipt?.(row);
              };
              if(plan.executor==='http'){
                const source=evidence;
                await hooks.phase('Decision',async()=>{
                  if(!source||unsafe||!masks){
                    record({invocationId:randomUUID(),outcome:'operational_failure',reasonCode:'RUNTIME_AI_EVIDENCE_UNAVAILABLE',
                      decisions:0,aiMs:0,actionMs:0});
                    throw Error('RUNTIME_AI_EVIDENCE_UNAVAILABLE');
                  }
                  const execute=(evaluator:ApiRuntimeProvider)=>evaluateApiRuntime(runtimeInstruction(ai),source.response,
                    {provider:evaluator,signal,allowRuntime:true,budget,secrets:[...masks]});
                  if(assignment?.broker)return brokerApiStep(assignment.broker,assignment.runId,assignment.runnerId,
                    node,source.origin,signal,record,execute);
                  const {observationId,...receipt}=await execute(provider as ApiRuntimeProvider);
                  record({...receipt,invocationId:observationId,actionMs:0});
                  if(receipt.outcome==='assertion_failed')throw new AssertionError({message:receipt.reasonCode});
                  if(receipt.outcome!=='passed')throw Error(receipt.reasonCode);
                });
              }else{
                const active=await session();
                await active.setHeaders(mergeHeaders(...headers.map(resolve)));
                await active.settle();
                const access=Array.isArray(ai.tools)&&ai.tools.length
                  ?tools!.aiAccess(runtimeTools(ai.tools).names,{phase:'runtime',page:active.page,user:scope.user,run},sensitive)
                  :undefined;
                const execute=(evaluator:Evaluator,managed?:RuntimeOptions)=>
                  runRuntimeStep(ai,resolve(ai.input),active,evaluator,signal,access,{budget,onReceipt:record,...managed});
                result=await hooks.phase('Decision',()=>assignment?.broker
                  ?brokerStep(assignment.broker,assignment.runId,assignment.runnerId,node,active.page,signal,record,execute)
                  :execute(provider as Evaluator));
              }
            } else if(sharedSteps.has(s)) {
              const action=sharedSteps.get(s)!;
              const spec=fields(resolve(s[action]),action);
              const name=checkShared(action,spec);
              if(coordinator){
                const input=action==='publish'||action==='push'?{value:spec.value}:
                  action==='increment'?{by:spec.by??1}:
                  {timeoutMs:sharedTimeout(spec),...(action==='barrier'?{count:spec.count}:{})};
                const value=await coordinator.apply({action,name,...input});
                if(action==='increment'||action==='await'||action==='pop')result=value;
              } else switch(action) {
                case 'publish': vars.shared.publish(name,spec.value); break;
                case 'await': result=await vars.shared.wait(name,sharedTimeout(spec),signal); break;
                case 'increment': result=vars.shared.increment(name,spec.by as number|undefined); break;
                case 'push': vars.shared.push(name,spec.value); break;
                case 'pop': result=await vars.shared.pop(name,sharedTimeout(spec),signal); break;
                case 'barrier': await vars.shared.barrier(name,positive(spec.count,'barrier count'),sharedTimeout(spec),signal); break;
              }
            } else if(s.assert!==undefined) {
              const predicate=predicates.get(s);
              if(predicate) {
                if(!predicate(scope)) throw Object.assign(Error('Assertion failed'),{name:'AssertionError'});
              } else {
                const {css,text}=fields(resolve(s.assert),'assert');
                await (await session()).execute({assertText:{css,expected:text}});
              }
            } else {
              const {save,hooks,id,label,headers:stepHeaders,...action}=s;
              const active=await session();
              await active.setHeaders(mergeHeaders(...headers.map(resolve),resolve(stepHeaders)));
              const resolved=scriptAccess(action)?action:fields(resolve(action),'browser action');
              const files=uploadFiles(action);
              if(files) {
                const spec=action.action==='upload'?resolved:fields(resolved.upload,'upload');
                spec.files=files.map(file=>localFile(root,file));
              }
              result=await active.execute(resolved,scope);
            }
            if(typeof s.save==='string') assign(scope,s.save,result);
            options.debug?.afterStep(scope);
          })));
      }
    }
    try {
      if(!await pacer.admit(index,1,retire)) return;
      if(coordinator)await refresh();
      scope=iteration(1);
      await hooks.phase('User',async()=>{
        // A reserved slot is active only once its data and setup hooks succeeded.
        started?.();
        for(let i=1;;i++) {
          signal.throwIfAborted();
          if(i>1){
            if(!await pacer.admit(index,i,retire)) break;
            iterationNumber=i;
            if(coordinator)await refresh();
            scope=iteration(i);
          }
          try {
            await hooks.phase('Iteration',()=>hooks.local(scenario.hooks,'scenario',async()=>{
              const headers=[project.headers,scenario.headers];
              if(plan.steps.every(s=>fields(s,'step').transaction!==undefined)) await walk(plan.steps,name,headers);
              else await measure('transaction',name,undefined,()=>hooks.phase('Transaction',()=>walk(plan.steps,name,headers)));
            }));
            completed++;
          } catch(error) {
            failed++;
            throw error;
          }
        }
      });
    } catch(error) {
      // A failed participant may have siblings waiting for it on the same
      // worker. Release them before waiting for every user to settle.
      coordinator?.disconnect();
      throw error;
    } finally {await Promise.all([browser?.close(),tools?.close()]);}
  }
  let id=0,localUsers=0;
  // Replacement sessions must never reuse another row or partition's user ID.
  let nextUser=total+(partition.index-total%partition.count+partition.count)%partition.count+1;
  const runTools=options.trustTools&&project.hooks?createTools(project,root,signal,options.tunnel):undefined;
  const state={run,tunnel:options.tunnel??{},config:vars.config,shared:vars.shared.values,env:options.env??{},secret:options.secrets??{}};
  const hooks=lifecycle(project,root,signal,runTools,()=>state,()=>({run}));
  try {
    if(native){
      options.onExecutionStart?.();
      return await executeNativeJourney(plans[0],native,assignment,options,writer,receipts);
    }
    if(assignment?.shared){
      if(!assignment.partition)throw Error('Missing shared worker partition');
      const hash=coordinationDigest(bundle);
      coordinator=await connectShared(assignment.shared,{...assignment,partition},hash,vars.shared.values,signal);
      signal=AbortSignal.any([signal,coordinator.signal]);
    }
    const report=await hooks.phase('Run',async()=>{
      const release=assignment?.releasedAtUnixMs;
      const start=release!==undefined&&partition.count>1?performance.now()+(release-Date.now()):undefined;
      if(start!==undefined&&plans.some(plan=>plan.pacing.durationMs!==null&&start+plan.pacing.durationMs<=performance.now()))
        throw Error('Managed release window already ended');
      signal.throwIfAborted();
      options.onExecutionStart?.();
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
      const rejected=results.find(r=>r.status==='rejected');
      if(rejected) throw rejected.reason;
      return {users:localUsers,completed,failed,directory:options.directory,...(options.drainSignal?.aborted?{drained:true}:{})};
    });
    await coordinator?.finish();
    return report;
  } catch(error) {
    // A server can echo transformed credentials in arbitrary fields, including
    // object keys and queue names. Never forward dynamic diagnostics to a worker log.
    if(managedSecrets||exchanges){
      if(exchanges&&error instanceof Error&&'status' in error&&typeof error.status==='number'&&
         Number.isInteger(error.status)&&error.status>=100&&error.status<=599)
        throw Error('Managed journey request failed (HTTP '+error.status+'). Check the failed step in the results.');
      const kind=error instanceof Error&&error.name==='AssertionError'?'assertion':'action';
      throw Error('Managed journey '+kind+' failed. Check the failed step and response code in the results.');
    }
    throw Error(vars.redact(error instanceof Error?error.message:'Journey failed'));
  } finally {
    coordinator?.disconnect();
    try {await runTools?.close();} finally {
      try {await writer.finalize();} finally {await exchanges?.finish();}
    }
    if(trace) await writeFile(join(options.directory,'apm-trace-applied.jsonl'),trace.confirmation(),{flag:'wx',mode:0o600})
      .catch(()=>process.emitWarning('Could not write managed trace confirmation'));
    if(receipts.length) await writeFile(join(options.directory,run.id+'.ai.ldjson'),receipts.join('\n')+'\n',{flag:'wx',mode:0o600});
  }
}
