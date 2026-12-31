import {formMasks} from './form-masks.js';
import {foundByWords,stateWait,wordsOf} from './check-lines.js';
import {localFile,namedFiles,unnamedFile,uploadFiles} from './dependencies.js';
import {goneSelector,goneTexts,inFrame,pageDom,pageImage,pageView,redactUrl,redactor,heldRowSelector,targetSelector,type Seen} from './page-look.js';
import {controlMode,controlNode,childSlots,controlInstruction,preparedControl,preparedHttpAssertion,replyStep,type ControlMode} from './control.js';

/** The start of a text, in bytes. A cut character at the end is left out. */
const fit=(text:string,bytes:number)=>new TextDecoder().decode(Buffer.from(text).subarray(0,bytes),{stream:true});
import {runtimeTools} from './runtime-tools.js';
import {actionSequence} from './twin.js';
import {providerHint} from './provider-defaults.js';
import {runsScript,scriptAccess} from './script-vars.js';
import {ownScript,addressesIn} from './line-steps.js';
import {reviewMaps} from './flows.js';
import {runtimeNode,checkRuntimeStep,runRuntimeStep,runControlStep,type Evaluator,type LiveReceipt} from './runtime-step.js';
import {admitFreeRuntime,type FreeRuntimeOptions} from './free-runtime.js';
import {decisionsPerRun} from './decision-budget.js';
import {controlReceiptIdentity,controlTerminal} from './control-receipt.js';
import {checkLoop,createLoop,withLoopScope} from './loops.js';
import {condition} from './conditions.js';
import {interruption} from './outcomes.js';
import {redactEvidenceText} from '../evidence.js';
import {pageSuggestion,type PageSuggestion} from './page-suggestions.js';
import {chooseTarget,type QuestionHandler} from './questions.js';
import type {BrowserContext,ElementHandle,Frame,FrameLocator,Page} from 'playwright-core';
import {eligibleClick,pageContent,visibleClickTargets,RuntimeFailure,type RuntimeOptions} from './runtime.js';
import {checkQueryNames,checkedRequest,toolEvidence,type HttpRuntimeEvidence} from './http.js';
import {compiledApiAssertion,evaluateApiControl,httpSample,type ApiRuntimeProvider} from './api-runtime.js';
import {createTools} from './tools.js';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import {absentRead,launchBrowser,locator} from './browser.js';
import {protocolRequest} from './protocols.js';
import {entrySample,evidenceLimits,type PageSnapshot,type TapeEntry} from './question-evidence.js';
import {hrefsIn,looksLikeAddress,runProbe} from './question-look.js';
import {evaluatePredicate} from './predicate.js';
import {tapeEntry} from './question-evidence-mask.js';
import {headerLayers,mergeRequestHeaders} from './header-rules.js';
import {browserConfiguration,checkStepAction,fields,list,only,type Fields,type Project} from './project.js';
import {basedURL,projectBaseURL,requestValue,withBaseURL} from './yaml-keys.js';
import {assign,createVariables,interpolate,resetNames,resetVariables} from './variables.js';
import {inventedField,secretField,secretFits,takesInvented} from './secret-field.js';
import {asksMadeUp} from './form-fixture.js';

type Target={role:'button'|'link';name:string};
// The one page identity every live-target comparison uses: a hash-only change is the same page, a new query, path or origin is not.
const bare=(href:string)=>{const u=new URL(href);u.hash='';return u.href;};
export type LiveEvidence={url:string;targets:Target[];
  forms:{css:string;type:string;label:string}[];headings:{css:string}[];done?:object[]};
/** A step the browser pass cannot run. Without --live, compile falls back to offline. */
export class LiveUnsupported extends Error {}
type Settings={
  /** Questions that stay live as in older versions. Showing the page to the compiler is no consent for their answers. */
  legacy?:ReadonlySet<string>;
  forced?:boolean;evaluateRuntime?:boolean;evaluator?:Partial<Evaluator> & {decideControl?:(instruction:string,evidence:unknown,signal:AbortSignal)=>Promise<unknown>};freeRuntime?:FreeRuntimeOptions;
  onRuntimeReceipt?:(receipt:LiveReceipt)=>void;checkSource:()=>void;
  suggestions?:PageSuggestion[];
  /** The compile provider looks at the page itself and picks among equal targets. */
  looking?:boolean;
  onQuestion?:QuestionHandler;signal:AbortSignal;trustTools?:boolean;allowGenerated?:boolean;sharePage?:boolean;
  tunnel?:Record<string,string>;profile?:string;env?:Record<string,string>;secrets?:Record<string,string>;
  /** A page that the caller opened. The driver uses it and its context and never closes them. */
  page?:Page;
  /** Values the caller marks as private. Unlike the rest they are hidden whatever their length. */
  mask?:readonly string[];
  /** Called with each value that joins the private ones while compiling (read from a cookie, storage or a script, or marked by a step). */
  onMark?:(value:string)=>void;
  /** Variables that the caller sets before the first step, such as the ones that earlier scripts forwarded. */
  variables?:Readonly<Record<string,string>>;
  /** Called once with the variables of the compile, which later steps change. The caller reads them when the compile ends. */
  onScope?:(scope:Readonly<Record<string,unknown>>)=>void;
  /** Origins the page may visit beside those the steps name. */
  origins?:readonly string[];
  /** First-row values of data columns, by `set.column`, for `${data.set.column}`. */
  data?:Readonly<Record<string,string>>;
  /** A script that the provider wrote: true returns it with its line and does not run it, false runs it. Left out, a line that needs one fails. */
  holdScripts?:boolean;
  /**
   * The caller owns the page and the steps of the project: they are its own saved steps, so frames, files and screenshots may be among them.
   * The origins stay those of `origins`: a step of the project does not add one.
   */
  owned?:boolean;
};

/** A selector that reads field values would tell the provider what they are. Escapes, namespaces and
 *  comments can hide the attribute name, and >> starts another selector engine. */
export function noValueSelector(css:unknown){
  if(typeof css==='string'&&/>>|\/\*|\[\s*(?:\*?\|\s*)?value\b|\[[^\]]*\\/i.test(css))throw Error('a selector may not read field values');
}

// The browser is intentionally opt-in. Never infer a control-flow path or replay
// an interrupted action in order to recover a missing target.
export function liveDriver(bundle:Project,options:Settings){
  const {plans,project,root}=bundle;
  const budget={remaining:decisionsPerRun};
  const runtimeSteps:Fields[]=[];
  let free:Awaited<ReturnType<typeof admitFreeRuntime>>;
  if(plans.length!==1||plans[0].browsers.length!==1)
    throw Error('Live compilation requires one browser per scenario. Select --browsers.');
  const plan=plans[0];
  const maps=options.suggestions?reviewMaps(root,project.pages,plan.flowPins,plan.scenario.flowSnapshot!==undefined):[];
  const config=browserConfiguration(project,plan.scenario).options,base=projectBaseURL(project.baseURL);
  if(!options.trustTools&&['executablePath','wsEndpoint','cdp'].some(key=>key in config))
    throw Error('Review the live browser connection before enabling --trust-tools');
  const unsupported=()=>new LiveUnsupported('Live compilation does not support hooks, browser scripts, file actions or frame switches.');
  if(project.hooks||plan.scenario.hooks||['recording','trace','video','har'].some(key=>key in config)) throw unsupported();
  const predicates=new Map<string,ReturnType<typeof condition>>();
  const headers=new Map<string,unknown[]>();
  const origins=new Set<string>();
  // An opaque origin ("null": about:blank, error pages, data:) names no destination and is never allowed.
  function allowOrigin(url:string,base?:string){const parsed=URL.parse(url,base);if(parsed&&parsed.origin!=='null')origins.add(parsed.origin);}
  for(const origin of options.origins??[])allowOrigin(origin);
  // "*" lets links lead to any address of http and https. A secret is still typed only on an origin that is named.
  const anywhere=options.origins?.includes('*')===true;
  const namedOrigin=(origin:string)=>origins.has(origin)||anywhere&&/^https?:\/\//.test(origin);
  const farTabs:string[]=[];
  function checkOrigin(url:string){
    if(farTabs.length||url!=='about:blank'&&!namedOrigin(URL.parse(url)?.origin??''))
      throw Error('Live compilation left the origins this scenario names. Add the destination URL to a go step or instruction.');
  }
  // A destination of a step that the caller saved has to be an origin that the caller gave.
  function ownedOrigin(url:string,relativeTo?:string){
    const parsed=URL.parse(url,relativeTo);
    if(parsed&&parsed.origin!=='null'&&!namedOrigin(parsed.origin))
      throw Error('Live compilation left the origins this scenario names. Add the destination URL to the origins of the call.');
  }
  const rules=[project,plan.scenario].map(owner=>Object.entries(fields(owner.headerRules??{},'headerRules')));
  const layersFor=(plain:unknown[])=>headerLayers(plain.map(value=>resolve(value)),rules.map(value=>resolve(value)));
  function preflight(steps:unknown[],path:string,inherited:unknown[],bounded=false){
    for(const [index,value] of steps.entries()){
      const key=path+'['+index+']';
      // A refusal names its step, the deepest one first, so that a caller can say which of its lines it is.
      try{
        const step=fields(value,'live step');
        if(step.hooks!==undefined)throw unsupported();
        const layers=[...inherited,step.headers];
        const kind=checkStepAction(step,plan.name);
        const control=controlNode(step,key,plan.executor);
        if(control){
          if(plan.executor!=='http'&&replyStep(steps,index)===undefined&&!['chrome','chromium','edge','msedge'].includes(plan.browsers[0].toLowerCase()))
            throw Error('AI controls require isolated browser evidence, unavailable for the selected browser');
          headers.set(key,layers);
          for(const slot of childSlots(step))preflight(slot.steps,key+'.'+slot.key,inherited,bounded||!!control.maxAttempts);
          continue;
        }
        if(kind==='shared'||(bounded&&kind==='call')) throw unsupported();
        if(kind==='loop'){
          checkLoop(step,plan);
          const body=step.steps!==undefined?'steps':'do';
          preflight(list(step[body],'loop'),key+'.'+body,inherited,bounded);
          continue;
        }
        if(kind==='branch'){
          only(step,['id','label','if','then','else'],'if');
          predicates.set(key,condition(step.if));
          preflight(list(step.then,'then'),key+'.then',inherited,bounded);
          preflight(list(step.else??[],'else'),key+'.else',inherited,bounded);
          continue;
        }
        if(kind==='assert'){
          only(step,['id','label','assert'],'assert');
          if(typeof step.assert==='object'&&step.assert&&Object.hasOwn(step.assert,'css')){
            const assertion=fields(step.assert,'assert');
            only(assertion,['css','text'],'assert');
            if(typeof assertion.css!=='string'||!Object.hasOwn(assertion,'text'))throw Error('Expected CSS selector and text');
          }else predicates.set(key,condition(step.assert));
        }
        if(kind==='resetVariables'){
          only(step,['id','label','resetVariables'],'resetVariables');
          resetNames(step.resetVariables);
        }
        if(kind==='call'&&!options.trustTools)
          throw Error('Review live tool calls before enabling --trust-tools');
        if(kind==='transaction'){
          preflight(list(step.steps,'transaction'),key+'.steps',layers,bounded);
          continue;
        }
        if(kind==='ai'){
          const ai=typeof step.ai==='string'?{}:fields(step.ai,'ai');
          if(bounded&&Array.isArray(ai.tools)&&ai.tools.length)throw unsupported();
          if((ai.mode??step.mode)==='runtime'){
            // A runtime assertion is pinned without being checked. Every other runtime action needs the flag.
            if(!options.evaluateRuntime){
              if(ai.action!=='assert')throw new LiveUnsupported('Live compilation requires --evaluate-runtime to share masked runtime evidence and execute runtime steps.');
            }else{
              checkRuntimeStep(ai,options.trustTools);
              if(options.freeRuntime){
                if(Array.isArray(ai.tools)&&ai.tools.length)throw Error('Free runtime does not accept tool calls. Select a tool-capable runtime provider.');
              }else{
                if(typeof options.evaluator?.decide!=='function')throw Error('Runtime AI requires an explicit --provider or --runtime-provider.'+providerHint);
                if(options.evaluator.supportsVision===false)throw Error('Runtime AI requires a visual provider');
              }
              runtimeSteps.push(step);
            }
          }else if(ai.allow!==undefined||plan.executor==='http'&&ai.action==='request'){
            // HTTP requests. Compilation validates them and no page is observed.
          }else if(Array.isArray(ai.action)||ai.action==='click'){
            if(actionSequence(ai,ai.mode??step.mode,key)![0]==='scriptEval'&&options.holdScripts===undefined)
              throw new LiveUnsupported('Compile a JavaScript block without --live. Live compilation never runs generated code that has not been reviewed.');
          }else if(ai.compiled===undefined&&ai.action!==undefined&&ai.action!=='act'&&ai.action!=='assert'&&
            !(options.looking&&ai.action==='type'))throw unsupported();
          // Instructions and directives name the origins a browser pass may visit.
          for(const text of [typeof step.ai==='string'?step.ai:ai.instruction,...(Array.isArray(ai.directives)?ai.directives:[])])
            for(const url of addressesIn(String(text??'')))allowOrigin(url);
        }
        if(['scriptEval','storeEval','assertEval'].some(k=>step.action===k||Object.hasOwn(step,k))) {
          if(!scriptAccess(step)) throw unsupported();
          if(!options.trustTools) throw Error('Review live browser scripts before enabling --trust-tools');
        }
        if(uploadFiles(step)&&!options.trustTools)throw Error('Review browser files before enabling --trust-tools');
        if(['repeat','if','for-each','steps','do','then','else',...options.owned?[]:['download','screenshot','switchFrame']].some(k=>step.action===k||Object.hasOwn(step,k))) throw unsupported();
        headers.set(key,layers);
      }catch(error){
        if(error&&typeof error==='object'&&!('stepPath' in error))Object.defineProperty(error,'stepPath',{value:key,configurable:true});
        throw error;
      }
    }
  }
  preflight(plan.steps,'steps',[project.headers,plan.scenario.headers]);
  const run={id:randomUUID()};
  const cookies=new Map<string,string>();
  const vars=createVariables(project,root,{tunnel:options.tunnel,profile:options.profile,env:options.env,secrets:options.secrets,run});
  const tools=options.trustTools?createTools(project,root,options.signal,options.tunnel):undefined;
  const scope=vars.user(1,plan.scenario)(1);
  const resolve=(v:unknown)=>interpolate(v,scope);
  for(const [name,value] of Object.entries(options.variables??{}))assign(scope,name,value);
  options.onScope?.(scope);
  // Keep marked values out of page observations, evidence and error text.
  function mark(value:unknown,explicit=true){
    vars.mark(value,explicit);
    for(const item of vars.marksIn(value).filter(item=>!sensitive.includes(item))){sensitive.push(item);options.onMark?.(item);}
  }
  function keep(marked:unknown,value:unknown){if(marked===true)mark(value);}
  const sensitive=[...Object.values(options.tunnel??{}),...Object.values(options.env??{}),...Object.values(options.secrets??{}),...(options.mask??[]),...formMasks(plans)].filter(Boolean);
  for(const [name,value] of Object.entries(options.data??{})){
    const [set,column]=name.split('.');
    ((scope.data as Fields)[set] as Fields)[column]=value;
    if(value)mark(value);
  }
  let browser:Awaited<ReturnType<typeof launchBrowser>>|undefined;
  // A tab opened by a click is checked once it commits. One outside the named origins stops the compile.
  const tabChecks:Promise<void>[]=[];
  const openTabs=new Set<Page>();
  function watch(tab:Page){
    if(openTabs.add(tab).size>10)farTabs.push('more than 10 extra tabs');
    tab.on('close',()=>openTabs.delete(tab));
    if(tab.isClosed())openTabs.delete(tab);
    const verify=()=>{
      const url=tab.url();
      if(!url||url==='about:blank'||namedOrigin(URL.parse(url)?.origin??''))return;
      farTabs.push(url);
      tab.close().catch(()=>{});
    };
    tab.on('framenavigated',frame=>{if(frame===tab.mainFrame())verify();});
    const check=tab.waitForLoadState('domcontentloaded',{timeout:5000}).catch(()=>{}).then(verify).then(()=>{tabChecks.splice(tabChecks.indexOf(check),1);});
    tabChecks.push(check);
  }
  // A tab outside the named origins ends the whole compile, whenever it commits.
  async function clean(wait:boolean){
    if(wait&&browser){await browser.settle();await new Promise(done=>setTimeout(done,1500));}
    await Promise.all(tabChecks);
    if(farTabs.length){
      await Promise.allSettled([...openTabs].map(tab=>tab.close()));
      checkOrigin('about:blank');
    }
  }
  async function session(){
    if(!browser){
      browser=await launchBrowser(plan.browsers[0],config,options.signal,undefined,undefined,false,undefined,undefined,options.page);
      await browser.rememberMessages();
      browser.page.context().on('page',watch);
    }
    return browser;
  }
  // The tape of the visit feeds the compiler of a question. Without consent to share the page nothing is kept.
  const tape:TapeEntry[]=[];
  const taping=()=>options.sharePage!==false&&!!options.allowGenerated;
  const secretsNow=()=>[...new Set([...sensitive,...vars.sensitive])];
  // Links that the DOMs shown to the compiler had, and the cookies that the steps set or read: what a probe may follow and what it must not change.
  const seenLinks=new Set<string>();
  const keepEntry=(entry:TapeEntry)=>{tape.push(entry);if(tape.length>evidenceLimits.entries*2)tape.shift();};
  /** The page as a question may see it: the same masks as `sample`. A page outside the approved origins is not read. */
  async function snapshot():Promise<PageSnapshot|undefined> {
    try {
      const active=await session();
      await active.settle();
      checkOrigin(active.page.url());
      const secrets=secretsNow(),clean=redactor(secrets);
      const masked=await active.page.evaluate(pageContent,'input,textarea,select,[contenteditable],[data-runtime-ai-redact]');
      return {url:redactUrl(active.page.url(),base??active.page.url(),secrets),title:clean(await active.page.title()),text:fit(clean(masked.text),evidenceLimits.marked),
        elements:masked.elements.slice(0,150).map(({role,name})=>({role,name:clean(name)}))};
    } catch {return;}
  }
  let unsafeEvidence=false;
  let selectedPaths:ReadonlySet<string>|undefined;
  let currentSignal=options.signal;
  let assertionEvidence:HttpRuntimeEvidence|undefined,controlEvidence:HttpRuntimeEvidence|undefined;
  let captureLive:((data:HttpRuntimeEvidence)=>void)|undefined;
  async function liveRequest(spec:Fields,layers:ReturnType<typeof layersFor>,browserContext?:BrowserContext,
    onEvidence?:(data:HttpRuntimeEvidence)=>void){
    let captured=false;
    const capture=!unsafeEvidence?(data:HttpRuntimeEvidence)=>{
      captured=true;
      for(const value of data.secrets)mark(value);
      onEvidence?.(data);
    }:undefined;
    checkDispatch();
    const response=await checkedRequest(spec,{layers,signal:currentSignal,cookies,onSensitive:mark},browserContext,undefined,capture);
    // A later response can echo any earlier header, cookie or payload value.
    if(capture&&!captured)unsafeEvidence=true;
    return response;
  }
  // A partial selector stops at its first actual visit, including inside nested loops.
  const halt=Symbol('live selector reached');
  // Steps of a branch or a loop body that does not run: the compile looks at them in source order and never runs them.
  let untaken:((path:string,step:Fields)=>Promise<void>)|undefined;
  async function skip(steps:unknown[],path:string){
    if(!untaken)return;
    for(const [index,value] of steps.entries()){
      currentSignal.throwIfAborted();
      const step=fields(value,'live step'),key=path+'['+index+']';
      await untaken(key,step);
      for(const slot of childSlots(step))await skip(slot.steps,key+'.'+slot.key);
    }
  }
  async function walk(steps:unknown[],path:string,dispatch:(path:string,step:Fields)=>Promise<void>,target?:string,inheritedOrigin?:string,occurrence:number[]=[]){
    currentSignal.throwIfAborted();
    let evidence:HttpRuntimeEvidence|undefined,knownOrigin=inheritedOrigin;
    const capture=(data:HttpRuntimeEvidence)=>{evidence=data;knownOrigin=data.origin;};
    for(const [index,value] of steps.entries()){
      currentSignal.throwIfAborted();
      scope.step={};
      const step=fields(value,'live step');
      const key=path+'['+index+']';
      if(selectedPaths&&!selectedPaths.has(key))throw Error('Live compilation did not reach '+target+' before leaving the selected range.');
      const kind=checkStepAction(step,plan.name);
      const control=controlNode(step,key,plan.executor);
      // The question reads the reply of the step before it, wherever the plan runs.
      const viaReply=plan.executor==='http'||replyStep(steps,index)!==undefined;
      if(control){
        controlEvidence=evidence;
        try{await dispatch(key,step);}finally{controlEvidence=undefined;}
        if(!preparedControl(step)?.predicate){
          // The consent to share the page with the compiler covers its answers while compiling.
          const shared=!options.legacy?.has(plan.name+'.'+key)&&controlMode(control.mode,plan.resolution.find(row=>row.path===key)?.mode as ControlMode|undefined)==='auto'&&options.allowGenerated&&options.sharePage!==false;
          // Without a provider that can answer, the pass ends here. Later questions are compiled without the page.
          if(shared&&!options.forced&&(!options.evaluator?.decideControl||!viaReply&&options.evaluator.supportsVision===false))throw halt;
          if(!options.evaluateRuntime&&!shared)throw Error('Live compilation requires --evaluate-runtime for AI controls');
          if(!options.evaluator?.decideControl||options.freeRuntime)throw Error('Live controls require a decision provider');
          if(!viaReply&&options.evaluator.supportsVision===false)throw Error('Live controls require a visual provider');
        }
        const identity=controlReceiptIdentity(plan.name,key,plan.executor,plan.executor==='http'?'http':plan.browsers[0],run.id,1,1,occurrence);
        const visitId=randomUUID(),slots=childSlots(step);
        const skipped=new Set(slots.map(slot=>slot.key));
        let attempt=0,bodyCount=0,observationId:string|undefined,revisionChanged=false,charged=false;
        const record:NonNullable<RuntimeOptions['onReceipt']>=receipt=>{
          if(receipt.reasonCode==='RUNTIME_AI_CANCELLED'&&interruption(currentSignal.reason)==='timed_out')
            receipt={...receipt,reasonCode:'RUNTIME_AI_TIMEOUT'};
          charged ||= receipt.decisions>0;
          observationId=receipt.observationId??observationId;
          options.onRuntimeReceipt?.({...identity,...receipt,visitId,attempt,event:'decision',chargeStatus:receipt.decisions?'unknown':'unbilled'});
        };
        const finish=(outcome:'passed'|'operational_failure',reason:string)=>
          options.onRuntimeReceipt?.(controlTerminal(identity,visitId,attempt,bodyCount,[...skipped],observationId,outcome,reason,charged));
        try{
          if(control.destination){
            const parts=control.destination.split('.');
            let target:Fields=scope;
            for(const part of parts.slice(0,-1)){
              const value=target[part];
              if(!value||typeof value!=='object'||Array.isArray(value)){target={};break;}
              target=value as Fields;
            }
            delete target[parts.at(-1)!];
          }
          const evaluate=async()=>{
            checkDispatch();
            // A fixed rule over a reply that is not the last HTTP response of an HTTP plan reads the entry of the visit that the question is about.
            const rule=preparedControl(step)?.predicate;
            const entry=tape.at(-1);
            // The reply of the step before the question is read as it was captured, as a run reads it, when there is one: it needs no tape and no consent to share the page.
            const captured=viaReply&&!!evidence&&!unsafeEvidence;
            if(rule?.domain==='http'&&!captured&&(plan.executor!=='http'||entry&&entry.protocol!=='http')){
              if(!entry||!taping())throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
              attempt++;
              return evaluatePredicate(rule,{domain:'http',observationId:'visit',fresh:true,complete:true,redacted:false,...entrySample(entry)},'visit');
            }
            if(viaReply){
              if(unsafeEvidence||!evidence)throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
              attempt++;
              const result=await evaluateApiControl(preparedControl(step)?.predicate?control.question:controlInstruction(control),evidence.response,{
                provider:options.evaluator as unknown as ApiRuntimeProvider,signal:currentSignal,allowRuntime:true,budget,predicate:preparedControl(step)?.predicate,labels:control.labels,
                secrets:[...new Set([...sensitive,...vars.sensitive])]
              });
              const receipt={...result,invocationId:result.observationId,actionMs:0};
              try{options.checkSource();}
              catch(error){
                revisionChanged=true;
                record({...receipt,value:undefined,outcome:'operational_failure',reasonCode:'RUNTIME_AI_SOURCE_CHANGED'});
                throw error;
              }
              record(receipt);
              currentSignal.throwIfAborted();
              if(result.outcome!=='passed'||result.value===undefined)throw new RuntimeFailure(result.reasonCode.replace(/^RUNTIME_AI_/,''));
              return result.value;
            }
            const active=await session();
            await active.setHeaders(layersFor(headers.get(key)!));
            await active.settle();
            checkDispatch();
            attempt++;
            return runControlStep(preparedControl(step)?.predicate?control.question:controlInstruction(control),control.labels,active,{decideControl:options.evaluator?.decideControl??(async()=>{throw Error('Live controls require a decision provider');})},currentSignal,{
              budget,predicate:preparedControl(step)?.predicate,checkSource:options.checkSource,secrets:[...vars.sensitive,...sensitive.filter(value=>value.length>=4)],
              onReceipt:record
            });
          };
          let value:boolean|string;
          if(control.maxAttempts){
            const parent=currentSignal;
            const raw=control.kind==='waitFor'?fields(step.waitFor,'waitFor').refresh:step.refresh;
            const refresh=raw===undefined?undefined:fields(raw,'refresh');
            const origin=evidence?.origin||knownOrigin||(refresh?new URL(String(refresh.url)).origin:undefined);
            if(viaReply&&(!origin||!refresh))throw Error('HTTP control evidence unavailable');
            const deadline=AbortSignal.any([parent,AbortSignal.timeout(control.timeoutMs!)]);
            const cancelBrowser=()=>{void browser?.close().catch(()=>{});};
            currentSignal=deadline;
            deadline.addEventListener('abort',cancelBrowser,{once:true});
            const bodyName=step.steps!==undefined?'steps':'do';
            const body=()=>{
              skipped.delete(bodyName);
              const index=bodyCount++;
              return withLoopScope(scope,index,control.maxAttempts!,()=>walk(list(step[bodyName],'steps'),key+'.'+bodyName,dispatch,target,knownOrigin,[...occurrence,bodyCount]));
            };
            const observe=async()=>{
              checkDispatch();
              if(viaReply){
                if(unsafeEvidence)throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
                const url=new URL(String(refresh!.url));
                if(url.origin!==origin)throw Error('HTTP control refresh origin changed');
                evidence=undefined;
                await liveRequest({url:url.href,method:refresh!.method??'GET',followRedirects:false},
                  layersFor(headers.get(key)!),undefined,capture);
                if(!evidence)throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
              }
              return evaluate();
            };
            try{
              value=false;
              for(let index=0;index<control.maxAttempts;index++){
                deadline.throwIfAborted();
                if(control.kind==='until')await body();
                value=await observe();
                deadline.throwIfAborted();
                if(typeof value!=='boolean')throw Error('Invalid control result');
                if(control.kind==='while'){
                  if(!value)break;
                  await body();
                  if(index===control.maxAttempts-1)throw new RuntimeFailure('ATTEMPTS_EXHAUSTED');
                }else if(value)break;
                else if(index===control.maxAttempts-1)throw new RuntimeFailure('ATTEMPTS_EXHAUSTED');
                await delay(control.intervalMs!,undefined,{signal:deadline});
              }
              deadline.throwIfAborted();
            }catch(error){
              if(interruption(error)==='uncertain')throw error;
              deadline.throwIfAborted();
              throw error;
            }finally{deadline.removeEventListener('abort',cancelBrowser);currentSignal=parent;}
          }else value=await evaluate();
          checkDispatch();
          if(control.destination)assign(scope,control.destination,value,true);
          if(control.kind==='if'||control.kind==='switch'){
            const slot=control.kind==='if'?(value===true?'then':'else'):'cases.'+String(value);
            skipped.delete(slot);
            // In source order, so a step that does not run is compiled before the steps that follow it.
            for(const item of slots){
              if(item.key===slot)await walk(item.steps,key+'.'+slot,dispatch,target,knownOrigin,occurrence);
              else await skip(item.steps,key+'.'+item.key);
            }
          }
          if(control.maxAttempts&&!bodyCount&&(step.steps!==undefined||step.do!==undefined))await skip(list(step[step.steps!==undefined?'steps':'do'],'steps'),key+'.'+(step.steps!==undefined?'steps':'do'));
          if(control.kind!=='decide')evidence=undefined;
        }catch(error){
          if(error===halt)finish('passed','RUNTIME_AI_CONTROL_PASSED');
          else{
            const effect=interruption(error);
            const reason=effect==='uncertain'?'RUNTIME_AI_ACTION_UNCERTAIN':
              effect==='timed_out'?'RUNTIME_AI_TIMEOUT':
              currentSignal.aborted?'RUNTIME_AI_CANCELLED':revisionChanged?'RUNTIME_AI_SOURCE_CHANGED':
              error instanceof RuntimeFailure?error.message:'RUNTIME_AI_CONTROL_FAILED';
            finish('operational_failure',reason);
          }
          throw error;
        }
        finish('passed','RUNTIME_AI_CONTROL_PASSED');
      }else if(kind==='transaction'){
        evidence=undefined;await walk(list(step.steps,'transaction'),key+'.steps',dispatch,target,knownOrigin,occurrence);
      }
      else if(kind==='branch'){
        const branch=predicates.get(key)!(scope)?'then':'else';
        evidence=undefined;
        for(const slot of ['then','else'])
          if(slot===branch)await walk(list(step[slot]??[],slot),key+'.'+slot,dispatch,target,knownOrigin,occurrence);
          else await skip(list(step[slot]??[],slot),key+'.'+slot);
      }else if(kind==='loop'){
        const body=step.steps!==undefined?'steps':'do';
        let pass=0;
        evidence=undefined;
        await createLoop(plan,currentSignal,session)(step,scope,rows=>walk(rows,key+'.'+body,dispatch,target,knownOrigin,[...occurrence,++pass]));
        if(!pass)await skip(list(step[body],'loop'),key+'.'+body);
      }else{
        assertionEvidence=kind==='ai'?evidence:undefined;
        evidence=undefined;
        const previous=captureLive;
        captureLive=kind==='request'||kind==='websocket'||kind==='grpc'||kind==='call'||kind==='ai'&&plan.executor==='http'?capture:undefined;
        try {await dispatch(key,step);} finally {captureLive=previous;assertionEvidence=undefined;}
      }
      if(key===target)throw halt;
    }
  }
  // One filter for every name, label and id that may leave the machine.
  const shareable=(text:string)=>text.length<=120&&!/[\x00-\x1f]|\$\{|https?:|@|bearer |password|token[:=]/i.test(text)&&
    !sensitive.some(s=>text.includes(s))&&redactEvidenceText(text)===text;
  function secretSegment(segment:string){
    let text=segment;
    try{text=decodeURIComponent(segment);}catch{}
    return sensitive.some(s=>text.includes(s))||redactEvidenceText(text)!==text||/[^@]@[^@]+\.[^@]/.test(text)||
      /^eyJ[\w-]+\.[\w-]+\./.test(text)||text.length>=16&&/\d/.test(text);
  }
  async function observe(){
    const active=await session();
    await active.settle();
    await Promise.all(tabChecks);
    const page=active.page;
    checkOrigin(page.url());
    const tree=await page.locator('body').ariaSnapshot({timeout:5000}).catch(()=>{throw Error('Live page snapshot unavailable');});
    if(tree.length>524288) throw Error('Live page snapshot exceeds the observation limit');
    const all:Target[]=[];
    for(const match of tree.matchAll(/^\s*- (button|link) ("(?:[^"\\]|\\.)*")/gm)){
      let name:string;
      try{name=JSON.parse(match[2]);}catch{continue;}
      if(!name||!shareable(name)) continue;
      all.push({role:match[1] as Target['role'],name});
      if(all.length>200) throw Error('Too many live targets. Use an explicit browser action.');
    }
    const targets=all.filter(t=>all.filter(u=>isDeepStrictEqual(t,u)).length===1);
    return {all,targets,page,url:page.url()};
  }
  // Everything a provider may see: no query, values, heading text or hidden fields.
  const moved=()=>Error('Invalid or changed live target. Review the current page.');
  // A move during a read destroys the page context. Say so rather than surface the browser error.
  const settled=<T>(current:{page:Page;url:string},reading:Promise<T>)=>reading.catch((error):never=>{
    if(!current.page.isClosed()&&(bare(current.page.url())!==bare(current.url)||
      error instanceof Error&&error.message.includes('Execution context was destroyed')))throw moved();
    throw error;
  });
  async function look(){
    const current=await observe();
    return settled(current,read(current));
  }
  async function read(current:Awaited<ReturnType<typeof observe>>){
    // Runtime visibility is per viewport. Page through the document so lower targets are evidence too,
    // then restore the scroll position. A click scrolls its own target into view.
    const visible=await visibleClickTargets(current.page);
    const origin=await current.page.evaluate(()=>scrollY);
    try{
      for(let step=0;step<40;step++){
        const moved=await current.page.evaluate(()=>{const before=scrollY;scrollBy({top:innerHeight-100,behavior:'instant'});return scrollY>before;});
        if(!moved)break;
        visible.push(...await visibleClickTargets(current.page));
      }
    }finally{await current.page.evaluate(y=>scrollTo({top:y,behavior:'instant'}),origin);}
    current.targets=current.targets.filter(t=>visible.some(v=>isDeepStrictEqual(t,v)));
    const controls=await current.page.evaluate(()=>{
      const shown=(el:Element)=>el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&
        el.getClientRects().length>0&&!el.closest('[data-runtime-ai-redact]');
      const unique=(id:string)=>/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id)&&document.querySelectorAll('#'+id).length===1;
      const forms=[...document.querySelectorAll('input,textarea')].flatMap(el=>{
        const type=el.tagName==='TEXTAREA'?'textarea':(el.getAttribute('type')??'text').toLowerCase();
        if(!['textarea','text','email','search','tel','url','number'].includes(type)||!unique(el.id)||!shown(el))return [];
        // A label may wrap a control, whose text is its value.
        const tag=document.querySelector('label[for="'+el.id+'"]')?.cloneNode(true) as Element|undefined;
        tag?.querySelectorAll('input,textarea,select').forEach(node=>node.remove());
        const label=tag?.textContent?.trim()||el.getAttribute('aria-label')||el.getAttribute('placeholder')||'';
        return [{id:el.id,type,label:label.replace(/\s+/g,' ').trim()}];
      });
      const headings=[...document.querySelectorAll('h1,h2')].filter(shown).flatMap(el=>{
        const tag=el.tagName.toLowerCase();
        return unique(el.id)?[{id:el.id,css:'#'+el.id}]:document.querySelectorAll(tag).length===1?[{id:'',css:tag}]:[];
      });
      return {forms,headings};
    });
    // The page may have moved while the controls were read. The packet describes one URL only.
    // Only a hash change is tolerated. A new query, path or origin is a move.
    const after=current.page.url();
    checkOrigin(after);
    if(bare(after)!==bare(current.url))throw moved();
    current.url=after;
    const url=new URL(current.url);
    const packet:LiveEvidence={
      url:url.origin+url.pathname.split('/').map(part=>secretSegment(part)?':redacted':part).join('/'),
      targets:current.targets,
      forms:controls.forms.filter(f=>shareable(f.id)&&shareable(f.label)).map(({id,type,label})=>({css:'#'+id,type,label})),
      headings:controls.headings.filter(h=>shareable(h.id)).map(({css})=>({css})),
    };
    return {...current,packet};
  }
  let pending:Awaited<ReturnType<typeof look>>|undefined;
  const held=new Set<string>();
  let choice:{element:ElementHandle;target:Target;id:string;page:Awaited<ReturnType<typeof observe>>} | undefined;
  const handles:ElementHandle[]=[];
  function checkDispatch(){
    currentSignal.throwIfAborted();
    options.checkSource();
  }
  async function release(){
    await Promise.allSettled(handles.splice(0).map(h=>h.dispose()));
  }
  async function forget(){
    pending=undefined;
    await release();
  }
  // What the compile provider may see of the open page. Local input values are hidden like secrets.
  let seen:Seen|undefined,seenHidden=false;
  const local:string[]=[];
  const secrets=()=>[...new Set([...sensitive,...vars.sensitive,...local])].filter(value=>value.length>=3||!!options.mask?.includes(value));
  async function opened(){
    const active=await session();
    await active.settle();
    await Promise.all(tabChecks);
    checkOrigin(active.page.url());
    return active.page;
  }
  /** A frame is read when its origin is one the compile may use. A page without an address of its own (about:) belongs to the page around it. */
  function frameAllowed(frame:Frame){
    const url=frame.url();
    return url.startsWith('about:')||namedOrigin(URL.parse(url)?.origin??'');
  }
  /**
   * The view of the page, and below it the frames that the page itself cannot read (another origin, at any depth), each read from inside.
   * Their numbers continue after the ones of the page, so one [n] names one element.
   */
  async function viewWithFrames(page:Page,hide:string[],maxBytes:number,off=false,said=''):Promise<Seen>{
    const main=await pageView(page,hide,maxBytes,off,said);
    const parts:{from:number;seen:Seen}[]=[];
    const lines:string[]=[],number=(line:string)=>Number(/^\[(\d+)\]/.exec(line)?.[1]??0);
    const mainTop=Math.max(0,...main.view.elements.map(number));
    let top=mainTop,room=maxBytes-Buffer.byteLength(JSON.stringify(main.view)),cut=!!main.view.truncated;
    for(const frame of page.frames()){
      if(frame===page.mainFrame())continue;
      const owner=await frame.frameElement().catch(()=>undefined);
      const sealed=!!owner&&await owner.evaluate(node=>{try{return !(node as HTMLIFrameElement).contentDocument;}catch{return true;}}).catch(()=>false);
      await owner?.dispose().catch(()=>{});
      if(!sealed||!frameAllowed(frame))continue;
      if(room<1024){cut=true;continue;}
      const inside=await pageView({evaluateHandle:(...args:unknown[])=>(frame.evaluateHandle as (...a:unknown[])=>Promise<unknown>)(...args),url:()=>frame.url()} as unknown as Page,hide,room,off,said);
      const found=inside.view.elements.map(line=>line.replace(/^\[(\d+)\] /,(_,n)=>'['+(Number(n)+top)+'] (in a frame) '));
      lines.push(...found);
      room-=Buffer.byteLength(JSON.stringify(found));
      cut||=!!inside.view.truncated;
      parts.push({from:top,seen:inside});
      top+=Math.max(0,...inside.view.elements.map(number));
    }
    return {
      view:{...main.view,elements:[...main.view.elements,...lines],...(cut&&{truncated:true as const})},
      async element(ref){
        const part=parts.findLast(item=>ref>item.from);
        return part&&ref>mainTop?part.seen.element(ref-part.from):main.element(ref);
      },
      fields:async()=>(await Promise.all([main,...parts.map(part=>part.seen)].map(one=>one.fields()))).flat(),
      dispose:()=>Promise.all([main.dispose(),...parts.map(part=>part.seen.dispose())]).then(()=>{})
    };
  }
  const looks={
    hide(values:readonly string[]){local.push(...values);},
    async view(maxBytes:number,hidden?:boolean,said?:string){
      await forget();
      seenHidden=hidden===true;
      await seen?.dispose().catch(()=>{});
      // A page may still move on after a click, and the next one can be read.
      for(let turn=0;;turn++)try{seen=await viewWithFrames(await opened(),secrets(),maxBytes,seenHidden,said);break;}
      catch(error){if(turn>1||!/context was destroyed|frame was detached|frame got detached/i.test(String((error as Error).message)))throw error;await delay(300,undefined,{signal:currentSignal});}
      const gone=(await looks.gone()).map(text=>text.split('\n')[0]);
      return {...seen.view,...(gone.length&&{gone})};
    },
    async header(ref:number){
      const part=await seen?.element(ref).catch(()=>undefined);
      return !!await part?.handle.evaluate(node=>!!(node as Element).closest('th,[role=columnheader],[aria-sort]')).catch(()=>false);
    },
    async pinned(locators:readonly {by:string;value:string}[]){
      const places=locators.map(({by,value})=>by==='id'?{by:'css',value:'[id='+JSON.stringify(value)+']'}:by==='name'?{by:'css',value:'[name='+JSON.stringify(value)+']'}:{by,value});
      if(!places.length||!seen)return undefined;
      // A selector says which element it is. The words of an element only count when no selector fits.
      const found:number[]=[],worded:number[]=[];
      for(let ref=1;ref<=seen.view.elements.length+64&&found.length<2;ref++){
        const part=await seen.element(ref).catch(()=>undefined);
        if(!part)continue;
        const fits=await part.handle.evaluate((node,list)=>{
          const element=node as HTMLElement;
          if(list.some(({by,value})=>{
            try{
              return by==='css'?element.matches(value):by==='xpath'&&
                element.ownerDocument.evaluate(value,element.ownerDocument,null,XPathResult.FIRST_ORDERED_NODE_TYPE,null).singleNodeValue===element;
            }catch{return false;}
          }))return 'place';
          const words=(element.innerText??'').replace(/\s+/g,' ').trim();
          return list.some(({by,value})=>(by==='text'||by==='linktext')&&value.trim()!==''&&value.replace(/\s+/g,' ').trim()===words)?'words':undefined;
        },places).catch(()=>undefined);
        if(fits==='place')found.push(ref);
        else if(fits==='words')worded.push(ref);
      }
      return found.length===1?found[0]:!found.length&&worded.length===1?worded[0]:undefined;
    },
    /** Messages that the last action brought up and that are gone again. */
    async gone(){return goneTexts(await opened(),secrets());},
    async dom(css?:string,part?:number){
      noValueSelector(css);
      const page=await opened(),shown=await pageDom(page,secrets(),{css,part});
      for(const href of hrefsIn(shown.dom,page.url()))seenLinks.add(href);
      return shown;
    },
    /** One look in a second tab that cannot change the visit (scroll, hover, open, get). */
    async probe(probe:{kind:'scroll'|'hover'|'open'|'get';target?:string}){
      if(!looksLikeAddress(probe.target))noValueSelector(probe.target);
      return runProbe({main:await opened(),secrets:secrets(),seen:seenLinks,approved:namedOrigin,signal:currentSignal},probe);
    },
    async image(full:boolean){return (await pageImage(await opened(),secrets(),{full,signal:currentSignal})).png.toString('base64');},
    // The provider names a [n] of the view, or a selector. MiniPerf writes what goes to the lock
    // and requires exactly one element on the live page, so nothing is sent otherwise.
    /** The frame that the last target is in. */
    frame:undefined as string[]|undefined,
    /** Takes back the answers that no question used, and says how many. */
    async disarm(){return (await session()).disarm();},
    /** Whether the next answers are only for questions that the page asked before. */
    async onlyKnown(only:boolean){(await session()).onlyKnown(only);},
    /** Questions that the browser asked and that nobody answered. */
    async asked(){return (await session()).asked();},
    async target(action:Fields,sentence:string,checking:boolean,order?:boolean):Promise<Fields>{
      looks.frame=undefined;
      if('dialog' in action)return action;
      const [kind,value]=Object.entries(action)[0]??[];
      if(Object.keys(action).length!==1||!value||typeof value!=='object'||Array.isArray(value))return action;
      if(kind==='drag'){
        const {from,to,...more}=value as {from?:unknown;to?:unknown};
        if(!from||!to||Object.keys(more).length)throw Error('drag needs "from" and "to", each with a ref or a css selector');
        const end=async(item:unknown)=>({at:(await looks.target({hover:item},sentence,checking)).hover,frame:looks.frame});
        const [source,target]=[await end(from),await end(to)];
        if(JSON.stringify(source.frame)!==JSON.stringify(target.frame))throw Error('both ends of a drag have to be in the same frame');
        return {drag:{source:source.at,target:target.at}};
      }
      if(kind==='upload'){
        const {file,...rest}=value as Fields;
        if(typeof file!=='string'||!namedFiles(sentence).includes(file))throw Error(unnamedFile);
        const {hover:field}=await looks.target({hover:rest},sentence,checking) as {hover:{css:string}};
        const top=await opened(),chain=(looks as {frame:string[]|undefined}).frame,frame=chain?chain.reduce((around:Page|FrameLocator,css)=>around.frameLocator('css='+css),top) as Page:top;
        const stop=(text:string)=>Object.assign(Error(text),{final:true});
        if(!await frame.locator('css='+field.css).evaluate(node=>node instanceof HTMLInputElement&&node.type==='file',undefined,{timeout:2000}))throw Error('upload needs the file input of the page');
        try{localFile(root,file);}catch{throw stop('There is no file '+file+' in the project folder');}
        if(!options.trustTools)throw stop('This line sends the file '+file+' to the page. Review it, then add --trust-tools');
        return {upload:{css:field.css,file}};
      }
      const {ref,css,role,name,...rest}=value as Fields;
      let page:Page|Frame=await opened();
      noValueSelector(css);
      if(anywhere&&kind==='type'&&String(rest.value).includes('${secret.')&&!origins.has(URL.parse(page.url())?.origin??''))
        throw Error('a secret is only typed on a page of an origin that a line or the caller names, not on any address');
      const oneLine=async(selector:string)=>{
        const fields=await page.locator(selector).evaluateAll(nodes=>nodes.map(node=>node instanceof HTMLInputElement?{hidden:node.type==='password',
          words:[node.name,node.id,node.autocomplete,node.placeholder,node.ariaLabel,...[...node.labels??[]].map(label=>label.textContent)].join(' ')}:undefined));
        if(fields.some(field=>!field||!secretFits(field,String(rest.value),sentence)))throw Error(secretField);
      };
      // A line that asks for made-up values fills no field that looks like one for a secret. A selector may say nothing about that, so the field itself is read.
      const invented=kind==='type'&&!String(rest.value).includes('${')&&asksMadeUp.test(sentence);
      const plain=async(selector:string)=>{
        const fields=await page.locator(selector).evaluateAll(nodes=>nodes.map(node=>{
          const el=node as HTMLInputElement,root=el.getRootNode() as Document|ShadowRoot;
          return {type:el.type,autocomplete:el.getAttribute('autocomplete'),
            words:[...[...el.labels??[]].map(label=>label.textContent),...(el.getAttribute('aria-labelledby')??'').split(/\s+/).filter(Boolean).map(id=>root.getElementById(id)?.textContent),
              ...['aria-label','placeholder','title','name','id'].map(name=>el.getAttribute(name))]};
        }));
        if(!fields.length||!fields.every(takesInvented))throw Error(inventedField);
      };
      const absent=kind==='wait'&&['notvisible','notpresent','hidden','detached'].includes(String(rest.condition));
      const one=async(locator:ReturnType<Page['locator']>,what:string)=>{
        const count=await locator.count().catch(()=>-1);
        if(count<0)throw Error('invalid selector '+what);
        // A selector that never matched anything would always report something as gone.
        if(absent&&!count){
          if(order?foundByWords(what,sentence):!checking)return;
          // It has to name words of the sentence, inside elements that the page has.
          const words=wordsOf(what)?.toLowerCase(),at=words?sentence.toLowerCase().indexOf(words):-1;
          const around=what.replace(/:(?:has-text|text|text-is)\([^()]*\)$/,'');
          if(words&&at>=0&&!/[\p{L}\p{N}]/u.test((sentence[at-1]??' ')+(sentence[at+words.length]??' '))&&
            around&&!/[\s>+~]$/.test(around)&&await page.locator('css='+around).count().catch(()=>0))return;
          throw Error('nothing matches '+what+' now, so this proves nothing. '+(order?'Give the "ref" of the element that goes away, or a css with the words of the line':'Leave the check to the run'));
        }
        if(!count&&kind==='wait'&&order&&foundByWords(what,sentence))return;
        if(count!==1)throw Error(what+' matches '+count+' elements, not one');
      };
      /** The selector by the value of a field, for a row that the line names by that value. */
      const heldRow=async(target:ElementHandle)=>{
        const owner=await target.ownerFrame(),main=(await opened()).mainFrame(),own=(handle:ElementHandle)=>owner&&owner!==main?inFrame(handle,owner):handle;
        let refused:Error|undefined;
        for(const {handle,held,silent} of await seen?.fields()??[]){
          if(await handle.ownerFrame()!==owner)continue;
          const selector=await heldRowSelector(owner??page,await own(target),await own(handle),held,secrets(),silent);
          if(selector===null)refused??=Error(silent?'a field in this row holds a name of the line, but it may be secret, so no selector can tell the row apart':'this row is told apart only by the value "'+held+'" of its field, and no selector can find that again in a run');
          if(selector)return selector;
        }
        // "Sign in as Tom" names the account of the form, no row.
        if(refused&&!/(?<!\p{L})(?:(?:sign|log)(?:s|n?ing)?[- ]?(?:in|on)|anmelde\p{L}*|connecte\p{L}*|inici\p{L}* sesión|zalogu\p{L}*)(?!\p{L})/iu.test(sentence))throw refused;
      };
      /** A field that this run types into: what it holds then names no row. */
      const typedInto=async(css:string)=>{
        if(kind==='type')await page.locator('css='+css).first().evaluate(node=>{(node as unknown as Record<symbol,boolean>)[Symbol.for('miniperf.typed')]=true;},
          undefined,{timeout:2000}).catch(()=>{});
      };
      let found:Fields;
      // Alternatives written in the instruction: one of them must name exactly one element.
      const {locators}=value as {locators?:{by:string;value:string}[]};
      if(Array.isArray(locators)){
        for(const item of locators){
          noValueSelector(item.value);
          if(!['id','css'].includes(item.by)&&!sentence.includes(item.value))throw Error('a locator by '+item.by+' has to be written in the sentence');
        }
        const named=locators.filter(item=>item.by==='id'||item.by==='css').map(item=>item.by==='id'?'[id="'+item.value+'"]':item.value);
        const counts=await Promise.all(named.map(css=>page.locator('css='+css).count().catch(()=>0)));
        if(named.length&&!counts.includes(1))throw Error('no locator matches exactly one element');
        if(kind==='type'&&String(rest.value).includes('${secret.')){
          // A replay may take any of them, so each has to be a one-line field now.
          if(named.length!==locators.length||counts.includes(0))throw Error(secretField);
          for(const css of named)await oneLine('css='+css);
        }
        if(invented){
          if(named.length!==locators.length)throw Error('a made-up value needs a field that the page shows: name it by ref, id or css');
          for(const css of named)await plain('css='+css);
        }
        // A run takes the first match of one of them, so each goes through the same rule for rows.
        for(const item of locators){
          const first=(await locator(page as unknown as Frame,item).elementHandles().catch(()=>[]))[0];
          const row=first&&await heldRow(first);
          if(!row)continue;
          await typedInto(row.css);
          const {locators:_,...others}=rest as Fields;
          return {[kind]:{...row,...others}};
        }
        for(const css of named)await typedInto(css);
        return action;
      }
      if(ref!==undefined){
        const item=await seen?.element(Number(ref));
        if(!item)throw Error('['+String(ref)+'] is not in the current view');
        // Only a branch that does not run now may name what is hidden now.
        if(item.hidden&&!seenHidden)throw Error('['+String(ref)+'] is hidden now, so no step acts on it here');
        // What the line waits for went away after the view was read: a wait for that is over, and a run needs the selector it had.
        if(absent&&await item.handle.evaluate(node=>!node.isConnected).catch(()=>false)){
          const css=await goneSelector(page,item.handle,secrets());
          if(!css)throw Error('['+String(ref)+'] is gone and nothing tells it from others. Name it by a css with the words of the line');
          return {wait:{css,...rest,condition:rest.condition,timeout:rest.timeout??'30s',...stateWait(rest.condition,css)}};
        }
        const owner=await item.handle.ownerFrame();
        if(owner&&owner!==(page as Page).mainFrame()){
          // The frames from the page down to the one of the element, each named inside the one around it.
          const chain:string[]=[];
          for(let frame:Frame|null=owner;frame&&frame!==(page as Page).mainFrame();frame=frame.parentFrame()){
            const around=frame.parentFrame();
            if(!around||!frameAllowed(frame))throw Error('the frame of ['+String(ref)+'] is not on an origin this compile may use. Add it to origins');
            const box=await targetSelector(around,{handle:await frame.frameElement() as ElementHandle,role:'',name:'',context:''},secrets());
            if(!box||!('css' in box))throw Error('no selector finds only the frame of ['+String(ref)+']');
            chain.unshift(box.css);
          }
          looks.frame=chain;
          page=owner;
          item.handle=await inFrame(item.handle,owner);
        }
        // A role and name form only fits a click, so other kinds get a CSS selector.
        const selector=await heldRow(item.handle)??await targetSelector(page,kind==='click'?item:{...item,role:''},secrets());
        if(!selector)throw Error('no selector finds only ['+String(ref)+']');
        found=selector;
      }else if(typeof css==='string'){
        await one(page.locator('css='+css),css);
        const handle=await page.locator('css='+css).elementHandles().then(all=>all[0]);
        found=handle&&await heldRow(handle)||{css};
      }else if(kind==='click'&&(role==='button'||role==='link')&&typeof name==='string'){
        await one(page.getByRole(role,{name,exact:true}),role+' "'+name+'"');
        const handle=(await page.getByRole(role,{name,exact:true}).elementHandles())[0];
        found=handle&&await heldRow(handle)||{role,name};
      }else throw Error(String(kind)+' needs a ref or a css selector');
      if(kind==='select'){
        const list=await page.locator('css='+String(found.css)).evaluate(node=>node instanceof HTMLSelectElement
          ?{offered:[...node.options].flatMap(option=>[option.label,option.value]),several:node.multiple,some:node.selectedOptions.length>0}:undefined,undefined,{timeout:2000});
        if(!list)throw Error('select needs a list; open this one with click');
        const wanted=[rest.option].flat().map(String),missing=wanted.find(option=>!list.offered.includes(option));
        if(missing!==undefined)throw Error('the list has no option "'+missing+'"');
        if(Array.isArray(rest.option)&&!list.several)throw Error('this list keeps one option: give "option" as text');
        // Choosing one option clears the others, so the reply has to say what is selected in the end.
        if(!Array.isArray(rest.option)&&list.several&&list.some)
          throw Error('this list keeps several options and choosing one clears the others: give "option" as a list of all that are selected in the end');
      }
      // A secret belongs in a one-line field. Longer text is there to be read by others.
      if(kind==='type'&&String(rest.value).includes('${secret.'))await oneLine('css='+String(found.css));
      if(invented)await plain('css='+String(found.css));
      await typedInto(String(found.css));
      if(kind==='assertValue'){
        const readable=await page.locator('css='+String(found.css)).evaluate(node=>
          (node instanceof HTMLInputElement&&node.type!=='password')||node instanceof HTMLTextAreaElement||node instanceof HTMLSelectElement,undefined,{timeout:2000});
        if(!readable)throw Error('assertValue needs a field that is no password field; use assertText for text of the page');
      }
      // An editable area that is no field takes its text with editContent: a type step finds no field there.
      if(kind==='type'&&typeof found.css==='string'&&typeof rest.value==='string'&&
        await page.locator('css='+found.css).evaluate(node=>!(node instanceof HTMLInputElement||node instanceof HTMLTextAreaElement)&&(node as HTMLElement).isContentEditable,undefined,{timeout:2000}).catch(()=>false))
        return {editContent:{...found,...rest}};
      const state=kind==='wait'?stateWait(rest.condition,String(found.css)):undefined;
      return {[kind]:{...found,...rest,...(kind==='wait'&&{condition:rest.condition??'visible',timeout:rest.timeout??'30s'}),...state}};
    }
  };
  return {
    looks,
    async awaitControl(words:string[]){
      const page=(await session()).page;
      // A click that navigates must not be satisfied by a control of the page being left.
      await page.waitForLoadState('load',{timeout:4000}).catch(()=>{});
      // Polled from here: a context without scripts has no page timers to poll with.
      const until=Date.now()+10_000;
      while(Date.now()<until){
        currentSignal.throwIfAborted();
        const found=await page.evaluate(wanted=>{
          const shown=(el:Element)=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(el).visibility!=='hidden';};
          return Array.from(document.querySelectorAll('a,button,input,select,textarea,summary,label,[role]')).some(el=>{
            const named=['aria-label','title','placeholder'].map(name=>el.getAttribute(name)??'').join(' ');
            const own=((el as HTMLElement).innerText??'')+' '+named+' '+(el.querySelector('img')?.alt??'')+' '+((el as HTMLInputElement).value??'');
            // Whole words: "add" must not be satisfied by an "Address" field.
            return shown(el)&&wanted.some(word=>new RegExp('\\b'+word+'\\b').test(own.slice(0,300).toLowerCase()));
          });
        },words).catch(()=>false);
        if(found)return;
        await delay(250,undefined,{signal:currentSignal});
      }
    },
    forced:!!options.forced,
    forget,
    async traverse(dispatch:(path:string,step:Fields)=>Promise<void>,target?:string,range?:ReadonlySet<string>,notRun?:(path:string,step:Fields)=>Promise<void>){
      selectedPaths=range;
      untaken=notRun;
      try {await walk(plan.steps,'steps',dispatch,target);}
      catch(error){if(error===halt)return;throw error;}
      if(target)throw Error('Live compilation did not reach '+target+'. Check loop bounds and branch conditions.');
    },
    async resolveClick(instruction:string,path:string){
      const match=/^click (?:the )?(.+)$/i.exec(instruction);
      if(!match) return;
      const name=match[1].replace(/^"(.+)"$/,'$1');
      const current=await observe();
      const matches=current.all.filter(item=>item.name===name);
      if(matches.length===1) return {actions:[{click:matches[0]}]};
      if(matches.length<2) return;
      const ambiguous=()=>Error('Ambiguous live target. Supply an explicit selector or use --ask with uniquely identified controls.');
      // A provider that looks at the page tells equal targets apart itself.
      if(!options.onQuestion||matches.length>10){if(options.looking)return;throw ambiguous();}
      const choices:{id:string;role:'button'|'link';element:ElementHandle}[]=[];
      try{
      for(const role of new Set(matches.map(item=>item.role))){
        const elements=await current.page.getByRole(role,{name,exact:true}).elementHandles();
        handles.push(...elements);
        for(const element of elements){
          if(!await eligibleClick(current.page,element)) throw ambiguous();
          const id=await element.getAttribute('id');
          if(!id||!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id)||sensitive.some(s=>id.includes(s))||
            await current.page.locator('#'+id).count()!==1) throw ambiguous();
          choices.push({id,role,element});
        }
      }
      if(choices.length!==matches.length) throw ambiguous();
      }catch(error){
        if(!options.looking)throw error;
        await release();
        return;
      }
      const answer=await chooseTarget(path,choices,options.onQuestion,currentSignal);
      const selected=choices.find(c=>c.id===answer.optionId)!;
      const target={role:selected.role,name};
      choice={element:selected.element,target,id:selected.id,page:current};
      return {actions:[{click:target}],answer};
    },
    declared:()=>Object.keys(options.variables??{}),
    /** What the question at the current step is asked about: a masked copy for the provider and the original for the local check. */
    async sample(){
      if(options.sharePage===false||!options.allowGenerated)return;
      if(plan.executor==='http'){
        const seen=unsafeEvidence?undefined:controlEvidence?.response;
        return seen&&httpSample(seen,[...new Set([...sensitive,...vars.sensitive])]);
      }
      const active=await session();
      await active.settle();
      await Promise.all(tabChecks);
      checkOrigin(active.page.url());
      const clean=redactor([...sensitive,...vars.sensitive]);
      let room=24000;
      const [raw,masked]=[await active.page.evaluate(pageContent),await active.page.evaluate(pageContent,'input,textarea,select,[contenteditable],[data-runtime-ai-redact]')];
      return {seen:{body:raw.text,elements:raw.elements,complete:raw.complete},
        // A name is sent whole, because a rule has to repeat it exactly.
        shown:{body:fit(clean(masked.text),24000),elements:masked.elements.slice(0,300).map(({role,name})=>({role,name:clean(name)}))
          .filter(item=>(room-=Buffer.byteLength(JSON.stringify(item)))>=0)}};
    },
    tape:()=>taping()?tape:[],
    async evidence(done?:object[]):Promise<LiveEvidence>{
      if(options.sharePage===false||!options.allowGenerated)
        throw Error('Review page sharing and generated actions before enabling --allow-generated, without --no-share-page.');
      await forget();
      const seen=await look();
      for(const {role,name} of seen.targets){
        await settled(seen,seen.page.getByRole(role,{name,exact:true}).elementHandles().then(elements=>{
          handles.push(...elements);
          if(elements.length!==1) throw Error('Ambiguous or changed live target');
        }));
      }
      pending=seen;
      return structuredClone({...seen.packet,...(done&&{done})});
    },
    async execute(step:Fields,path:string,generated=false,suggest=false,guarded=generated){
      if(generated&&!options.allowGenerated) throw Error('Review cached generated actions before enabling --allow-generated.');
      if(generated&&base!==undefined)step=withBaseURL([step],base,config.baseURL)[0] as Fields;
      const kind=checkStepAction(step,plan.name);
      if(kind==='ai'){
        const ai=fields(step.ai,'runtime action');
        const assertion=preparedHttpAssertion(step);
        if(assertion){
          if(!assertionEvidence||unsafeEvidence||!captureLive)throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
          const receipt=compiledApiAssertion(assertion.predicate,String(ai.instruction),assertionEvidence.response,[...new Set([...sensitive,...vars.sensitive])]);
          options.onRuntimeReceipt?.({scenario:plan.name,...runtimeNode(plan.name,path,'assert','http'),...receipt,
            invocationId:receipt.observationId,actionMs:0,chargeStatus:'unbilled'});
          if(receipt.outcome!=='passed')throw Error(path+': '+receipt.reasonCode);
          captureLive(assertionEvidence);
          return;
        }
        if(!options.evaluateRuntime||ai.mode!=='runtime')throw Error('Unexpected live runtime step');
        if(plans.some(plan=>plan.controls?.length)&&([...vars.sensitive,...sensitive.filter(value=>value.length>=4)].some(Boolean)))
          throw Error('Legacy runtime cannot share secrets without isolated evidence');
        if(options.freeRuntime&&!free){
          // Admission is lazy. A branch that is never taken cannot open a remote session.
          free=await admitFreeRuntime({...bundle,plans:[{...plan,steps:runtimeSteps}]},options.freeRuntime,options.signal);
        }
        const evaluator=free??options.evaluator;
        if(!evaluator||typeof evaluator.decide!=='function')throw Error('Missing live runtime evaluator');
        const active=await session();
        await active.setHeaders(layersFor(headers.get(path)!));
        await active.settle();
        checkOrigin(active.page.url());
        const access=Array.isArray(ai.tools)&&ai.tools.length
          ?tools!.aiAccess(runtimeTools(ai.tools).names,{phase:'runtime',page:active.page,user:scope.user,run},sensitive)
          :undefined;
        const value=await runRuntimeStep(ai,resolve(ai.input),active,evaluator as Evaluator,currentSignal,access,{
          budget,predicate:preparedControl(step)?.predicate,checkSource:options.checkSource,secrets:[...vars.sensitive,...sensitive.filter(value=>value.length>=4)],onReceipt:receipt=>options.onRuntimeReceipt?.({scenario:plan.name,...runtimeNode(plan.name,path,String(ai.action),plan.executor,ai.runtimeOperation,ai.runtimeArguments),...receipt})
        });
        keep(step.sensitive,value);
        if(typeof step.save==='string')assign(scope,step.save,value);
        return;
      }
      if(kind==='assert'){
        const predicate=predicates.get(path);
        if(predicate){
          if(!predicate(scope))throw Error(path+': assertion failed');
        }else{
          const {css,text}=fields(resolve(step.assert),'assert');
          await (await session()).execute({assertText:{css,expected:text}});
        }
        return;
      }
      if(kind==='resetVariables'){resetVariables(scope,step.resetVariables);return;}
      if(kind==='request'||kind==='call'||kind==='websocket'||kind==='grpc'){
        try {
          let result:unknown,captured=false;
          if(kind==='request'){
            const spec=fields(requestValue(resolve(step.request)),'request');
            checkQueryNames(step.request,spec);
            spec.url=basedURL(spec.url,resolve(project.baseURL));
            if(options.owned)ownedOrigin(String(spec.url));
            const context=spec.cookieTransfer?(await session()).page.context():undefined;
            const response=await liveRequest(spec,layersFor(headers.get(path)!.slice(0,-1)),context,captureLive);
            for(const [key,value] of Object.entries(response.extracted)) assign(scope,key,value);
            result=response;
            if(taping())keepEntry(tapeEntry(path,'http',secretsNow(),{method:String(spec.method??'GET'),url:spec.url,headers:spec.headers as Record<string,unknown>,
              body:spec.json??spec.body??spec.form},response,base));
          }else if(kind==='websocket'||kind==='grpc'){
            const response=await protocolRequest(kind,fields(resolve(step[kind]),kind),{root,
              headers:mergeRequestHeaders(...headers.get(path)!.slice(0,-1).map(resolve)),layers:layersFor(headers.get(path)!.slice(0,-1)),signal:currentSignal,cookies,onSensitive:mark,
              ...captureLive&&!unsafeEvidence&&{onEvidence:data=>{captured=true;for(const value of data.secrets)mark(value);captureLive!(data);}}});
            if(captureLive&&!captured)unsafeEvidence=true;
            for(const [key,value] of Object.entries(response.extracted)) assign(scope,key,value);
            result=response;
            if(taping()){
              const spec=fields(resolve(step[kind]),kind);
              keepEntry(tapeEntry(path,kind,secretsNow(),{method:kind,url:spec.url,body:spec.send??spec.message},response,base));
            }
          }else{
            result=await tools!.call(step.call as string,fields(resolve(step.with??{}),'tool arguments'),
              {page:browser?.page,getPage:async()=>(await session()).page,user:scope.user,run});
            const data=captureLive&&!unsafeEvidence?toolEvidence(fields(resolve(step.with??{}),'tool arguments'),result):undefined;
            if(data){for(const value of data.secrets)mark(value);captureLive!(data);}
            if(taping())keepEntry(tapeEntry(path,'plugin',secretsNow(),{method:'CALL',url:step.call,body:step.with},
              {body:typeof result==='string'||result&&typeof result==='object'?result:undefined}));
          }
          keep(step.sensitive,result);
          if(typeof step.save==='string') assign(scope,step.save,result);
        }catch(error){
          if(interruption(error)==='uncertain')throw error;
          currentSignal.throwIfAborted();
          throw Error(path+': '+vars.redact(error instanceof Error?error.message:'Live action failed'));
        }
        return;
      }
      if(kind!=='browser')throw unsupported();
      // The rest of a line that holds a script is not run either: it may depend on what the script does.
      if(generated&&options.holdScripts&&(held.has(path)||runsScript(step)&&!ownScript(step))){held.add(path);return;}
      const active=await session();
      const {id,label,hooks,headers:_,save,sensitive:marked,directives,instructions,...action}=step;
      await active.setHeaders(layersFor(headers.get(path)!));
      if(options.suggestions&&suggest&&action.click){
        const draft=await pageSuggestion(active.page,action.click,plan.name,path,sensitive,maps).catch(()=>{throw Error(path+" failed to inspect page for suggestions");});
        if(draft)options.suggestions.push(draft);
        currentSignal.throwIfAborted();
      }
      // A source "go" names an allowed origin. Generated ones are already in the instruction.
      // A step that the caller saved names none: its origin has to be one that the caller gave.
      if(!generated){
        const base=typeof config.baseURL==='string'?config.baseURL:undefined;
        for(const named of [action.go,action.openWindow])if(typeof named==='string'){
          if(options.owned)ownedOrigin(String(resolve(named)),active.page.url()||base);
          else allowOrigin(String(resolve(named)),base);
        }
      }
      const dispatch=async()=>{
        if(choice){
          const {page:before,target,id,element}=choice;
          const current=await observe();
          const match=current.page.getByRole(target.role,{name:target.name,exact:true}).and(current.page.locator('#'+id));
          if(current.page!==before.page||bare(current.url)!==bare(before.url)||!isDeepStrictEqual(current.all,before.all)||
             !isDeepStrictEqual(action.click,{...target,elementId:id})||
             !await match.evaluate((node,original)=>node===original,element,{timeout:1500}).catch(()=>false)||
             !await eligibleClick(current.page,element)) throw Error('Invalid or changed live target. Review the current page.');
          choice=undefined;
          checkDispatch();
          try {await active.clickObserved(element);}
          finally {await release();}
          return;
        }
        // Rule 6: the provider's view must still hold before the first action of its reply.
        if(pending&&generated){
          const before=pending;
          const current=await look();
          if(current.page!==before.page||bare(current.url)!==bare(before.url)||!isDeepStrictEqual(current.all,before.all)||
             !isDeepStrictEqual(current.packet,before.packet)) throw Error('Invalid or changed live target. Review the current page.');
          pending=undefined;
          const click=action.click;
          if(click&&typeof click==='object'&&'role' in click){
            const index=before.targets.findIndex(t=>isDeepStrictEqual(click,t));
            if(index<0) throw Error('Invalid or changed live target. Review the current page.');
            const {role,name}=before.targets[index];
            const target=handles[index];
            const same=await current.page.getByRole(role,{name,exact:true})
              .evaluate((node,original)=>node===original,target,{timeout:1500}).catch(()=>false);
            if(!same) throw Error('Invalid or changed live target. Review the current page.');
            checkDispatch();
            try {await active.clickObserved(target);}
            finally {await release();}
            if(typeof save==='string') assign(scope,save,undefined);
            return;
          }
          await release();
        }else if(pending) await forget();
        checkDispatch();
        const access=scriptAccess(action);
        if((access||generated&&runsScript(action))&&!ownScript(action)&&(!options.trustTools||generated&&options.holdScripts!==false)) throw unsupported();
        const resolved=access?action:fields(resolve(action),'live browser action');
        const files=uploadFiles(action);
        if(files)(action.action==='upload'?resolved:fields(resolved.upload,'upload')).files=files.map(file=>localFile(root,file));
        const result=await active.execute(resolved,scope);
        // Whoever compiles lines on a page of its own hears at once that the thing to remember is not there.
        const absent=options.owned&&typeof save==='string'&&(result===null||result===undefined)?absentRead(resolved):undefined;
        if(absent!==undefined)throw Error(absent);
        keep(marked,result);
        // What a step read from a cookie, from storage or with a script may be a token that the page shows. It is hidden from now on.
        if(['storeCookie','storeStorage','storeEval','scriptEval','assertEval'].some(kind=>action.action===kind||Object.hasOwn(action,kind)))
          for(const read of [result,...(access?.write??[]).map(name=>scope[name])])
            if(typeof read==='string'&&!/^(?:true|false|null|undefined)$/.test(read))mark(read,false);
        if(typeof save==='string') assign(scope,save,result);
      };
      const checked=guarded||!!options.owned;
      if(checked)checkOrigin(active.page.url());
      await dispatch();
      await clean(false);
      if(checked){await active.settle();await Promise.all(tabChecks);checkOrigin(active.page.url());}
      if(taping()){
        const before=tape.findLast(entry=>entry.protocol==='browser')?.page?.after,after=await snapshot();
        const entry=tapeEntry(path,'browser',secretsNow(),{method:String(action.action??Object.keys(action)[0]??''),url:typeof action.go==='string'?resolve(action.go):'',body:action},undefined,base);
        keepEntry({...entry,page:{...(before&&{before}),...(after&&{after}),...(action.action==='screenshot'||Object.hasOwn(action,'screenshot'))&&{screenshot:true}}});
      }
    },
    async finish(){await clean(true);},
    async close(){
      await release();
      await Promise.all([browser?.close(),tools?.close(),free?.close().catch(()=>process.emitWarning(
        'Free runtime session closure was not confirmed. It will expire automatically.'))]);
    }
  };
}
