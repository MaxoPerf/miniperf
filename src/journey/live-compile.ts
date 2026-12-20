import {formMasks} from './form-masks.js';
import {controlNode,childSlots,controlInstruction,preparedControl,preparedHttpAssertion} from './control.js';
import {runtimeTools} from './runtime-tools.js';
import {actionSequence} from './twin.js';
import {providerHint} from './provider-defaults.js';
import {scriptAccess} from './script-vars.js';
import {reviewMaps} from './flows.js';
import {runtimeNode,checkRuntimeStep,runRuntimeStep,runControlStep,type Evaluator,type LiveReceipt} from './runtime-step.js';
import {admitFreeRuntime,type FreeRuntimeOptions} from './free-runtime.js';
import {decisionsPerRun} from './decision-budget.js';
import {controlReceiptIdentity,controlTerminal} from './control-receipt.js';
import {checkLoop,createLoop,withLoopScope} from './loops.js';
import {condition} from './conditions.js';
import {interruption} from './outcomes.js';
import {pageSuggestion,type PageSuggestion} from './page-suggestions.js';
import {chooseTarget,type QuestionHandler} from './questions.js';
import type {BrowserContext,ElementHandle} from 'playwright-core';
import {eligibleClick,visibleClickTargets,RuntimeFailure,type RuntimeOptions} from './runtime.js';
import {checkQueryNames,checkedRequest,type HttpRuntimeEvidence} from './http.js';
import {compiledApiAssertion,evaluateApiControl,type ApiRuntimeProvider} from './api-runtime.js';
import {createTools} from './tools.js';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import {launchBrowser} from './browser.js';
import {protocolRequest} from './protocols.js';
import {headerLayers,mergeRequestHeaders} from './header-rules.js';
import {browserConfiguration,checkStepAction,fields,list,only,type Fields,type Project} from './project.js';
import {assign,createVariables,interpolate,resetNames,resetVariables} from './variables.js';

type Target={role:'button'|'link';name:string};
export type LiveEvidence={targets:Target[];textChecks?:number};
type Settings={
  evaluateRuntime?:boolean;evaluator?:Partial<Evaluator> & {decideControl?:(instruction:string,evidence:unknown,signal:AbortSignal)=>Promise<unknown>};freeRuntime?:FreeRuntimeOptions;
  onRuntimeReceipt?:(receipt:LiveReceipt)=>void;checkSource:()=>void;
  suggestions?:PageSuggestion[];
  onQuestion?:QuestionHandler;signal:AbortSignal;trustTools?:boolean;allowGenerated?:boolean;sharePage?:boolean;
  tunnel?:Record<string,string>;profile?:string;env?:Record<string,string>;secrets?:Record<string,string>;
};

// The browser is intentionally opt-in. Never infer a control-flow path or replay
// an interrupted action in order to recover a missing target.
export function liveDriver(bundle:Project,options:Settings){
  const {plans,project,root}=bundle;
  const budget={remaining:decisionsPerRun};
  const runtimeSteps:Fields[]=[];
  let free:Awaited<ReturnType<typeof admitFreeRuntime>>;
  if(plans.length!==1||plans[0].browsers.length!==1)
    throw Error('Live compilation requires one scenario and one browser. Select --scenario and --browsers.');
  const plan=plans[0];
  const maps=options.suggestions?reviewMaps(root,project.pages,plan.flowPins,plan.scenario.flowSnapshot!==undefined):[];
  const config=browserConfiguration(project,plan.scenario).options;
  if(!options.trustTools&&['executablePath','wsEndpoint','cdp'].some(key=>key in config))
    throw Error('Review the live browser connection before enabling --trust-tools');
  const unsupported=()=>Error('Live compilation does not support hooks, browser scripts, file actions or frame switches.');
  if(project.hooks||plan.scenario.hooks||['recording','trace','video','har'].some(key=>key in config)) throw unsupported();
  const predicates=new Map<string,ReturnType<typeof condition>>();
  const headers=new Map<string,unknown[]>();
  const rules=[project,plan.scenario].map(owner=>Object.entries(fields(owner.headerRules??{},'headerRules')));
  const layersFor=(plain:unknown[])=>headerLayers(plain.map(value=>resolve(value)),rules.map(value=>resolve(value)));
  function preflight(steps:unknown[],path:string,inherited:unknown[],bounded=false){
    for(const [index,value] of steps.entries()){
      const step=fields(value,'live step');
      const key=path+'['+index+']';
      if(step.hooks!==undefined)throw unsupported();
      const layers=[...inherited,step.headers];
      const kind=checkStepAction(step,plan.name);
      const control=controlNode(step,key,plan.executor);
      if(control){
        if(plan.executor!=='http'&&!['chrome','chromium','edge','msedge'].includes(plan.browsers[0].toLowerCase()))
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
          if(!options.evaluateRuntime)throw Error('Live compilation requires --evaluate-runtime to share masked runtime evidence and execute runtime steps.');
          checkRuntimeStep(ai,options.trustTools);
          if(options.freeRuntime){
            if(Array.isArray(ai.tools)&&ai.tools.length)throw Error('Free runtime does not accept tool calls. Select a tool-capable runtime provider.');
          }else{
            if(typeof options.evaluator?.decide!=='function')throw Error('Runtime AI requires an explicit --provider or --runtime-provider.'+providerHint);
            if(options.evaluator.supportsVision===false)throw Error('Runtime AI requires a visual provider');
          }
          runtimeSteps.push(step);
        }else if(ai.allow!==undefined||plan.executor==='http'&&ai.action==='request'){
          // HTTP requests. Compilation validates them and no page is observed.
        }else if(Array.isArray(ai.action)||ai.action==='click'){
          const sequence=actionSequence(ai,ai.mode??step.mode,key)!;
          if(sequence[0]==='scriptEval')
            throw Error('Compile a JavaScript block without --live. Live compilation never runs generated code that has not been reviewed.');
          if(!sequence.every((kind,i)=>kind==='assertText'||(i===0&&kind==='click')))
            throw Error('Live compilation accepts an optional initial click followed by text checks. Compile other sequences without --live.');
        }else if(ai.compiled===undefined&&ai.action!==undefined&&ai.action!=='act'&&ai.action!=='assert')throw unsupported();
      }
      if(['scriptEval','storeEval','assertEval'].some(k=>step.action===k||Object.hasOwn(step,k))) {
        if(!scriptAccess(step)) throw unsupported();
        if(!options.trustTools) throw Error('Review live browser scripts before enabling --trust-tools');
      }
      if(['upload','download','screenshot','switchFrame','repeat','if','for-each','steps','do','then','else'].some(k=>step.action===k||Object.hasOwn(step,k))) throw unsupported();
      headers.set(key,layers);
    }
  }
  preflight(plan.steps,'steps',[project.headers,plan.scenario.headers]);
  const run={id:randomUUID()};
  const cookies=new Map<string,string>();
  const vars=createVariables(project,root,{tunnel:options.tunnel,profile:options.profile,env:options.env,secrets:options.secrets,run});
  const tools=options.trustTools?createTools(project,root,options.signal,options.tunnel):undefined;
  const scope=vars.user(1,plan.scenario)(1);
  const resolve=(v:unknown)=>interpolate(v,scope);
  // Keep marked values out of page observations, evidence and error text.
  function mark(value:unknown,explicit=true){
    vars.mark(value,explicit);
    sensitive.push(...vars.marksIn(value).filter(item=>!sensitive.includes(item)));
  }
  function keep(marked:unknown,value:unknown){if(marked===true)mark(value);}
  const sensitive=[...Object.values(options.tunnel??{}),...Object.values(options.env??{}),...Object.values(options.secrets??{}),...formMasks(plans)].filter(Boolean);
  let browser:Awaited<ReturnType<typeof launchBrowser>>|undefined;
  async function session(){
    return browser??=await launchBrowser(plan.browsers[0],config,options.signal);
  }
  let unsafeEvidence=false;
  let selectedPaths:ReadonlySet<string>|undefined;
  let currentSignal=options.signal;
  let assertionEvidence:HttpRuntimeEvidence|undefined;
  let captureLive:((data:HttpRuntimeEvidence)=>void)|undefined;
  async function liveRequest(spec:Fields,layers:ReturnType<typeof layersFor>,browserContext?:BrowserContext,
    onEvidence?:(data:HttpRuntimeEvidence)=>void){
    let captured=false;
    const capture=plan.executor==='http'&&!unsafeEvidence?(data:HttpRuntimeEvidence)=>{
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
      if(control){
        await dispatch(key,step);
        if(!preparedControl(step)?.predicate){
          if(!options.evaluateRuntime)throw Error('Live compilation requires --evaluate-runtime for AI controls');
          if(!options.evaluator?.decideControl||options.freeRuntime)throw Error('Live controls require a decision provider');
          if(plan.executor!=='http'&&options.evaluator.supportsVision===false)throw Error('Live controls require a visual provider');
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
            if(plan.executor==='http'){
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
            const origin=evidence?.origin??knownOrigin??(refresh?new URL(String(refresh.url)).origin:undefined);
            if(plan.executor==='http'&&(!origin||!refresh))throw Error('HTTP control evidence unavailable');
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
              if(plan.executor==='http'){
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
            const selected=slots.find(item=>item.key===slot);
            skipped.delete(slot);
            if(selected)await walk(selected.steps,key+'.'+slot,dispatch,target,knownOrigin,occurrence);
          }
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
        evidence=undefined;await walk(list(step[branch]??[],branch),key+'.'+branch,dispatch,target,knownOrigin,occurrence);
      }else if(kind==='loop'){
        const body=step.steps!==undefined?'steps':'do';
        let pass=0;
        evidence=undefined;
        await createLoop(plan,currentSignal,session)(step,scope,rows=>walk(rows,key+'.'+body,dispatch,target,knownOrigin,[...occurrence,++pass]));
      }else{
        assertionEvidence=kind==='ai'?evidence:undefined;
        evidence=undefined;
        const previous=captureLive;
        captureLive=(kind==='request'||kind==='ai')&&plan.executor==='http'?capture:undefined;
        try {await dispatch(key,step);} finally {captureLive=previous;assertionEvidence=undefined;}
      }
      if(key===target)throw halt;
    }
  }
  async function observe(){
    const active=await session();
    await active.settle();
    const page=active.page;
    const tree=await page.locator('body').ariaSnapshot({timeout:5000}).catch(()=>{throw Error('Live page snapshot unavailable');});
    if(tree.length>524288) throw Error('Live page snapshot exceeds the observation limit');
    const all:Target[]=[];
    for(const match of tree.matchAll(/^\s*- (button|link) ("(?:[^"\\]|\\.)*")/gm)){
      let name:string;
      try{name=JSON.parse(match[2]);}catch{continue;}
      if(!name||name.length>120||/[\x00-\x1f]|\$\{|https?:|@|bearer |password|token[:=]/i.test(name)||
         sensitive.some(s=>name.includes(s))) continue;
      all.push({role:match[1] as Target['role'],name});
      if(all.length>200) throw Error('Too many live targets. Use an explicit browser action.');
    }
    const targets=all.filter(t=>all.filter(u=>isDeepStrictEqual(t,u)).length===1);
    return {all,targets,page,url:page.url()};
  }
  let pending:Awaited<ReturnType<typeof observe>>|undefined;
  let choice:{element:ElementHandle;target:Target;id:string;page:Awaited<ReturnType<typeof observe>>} | undefined;
  const handles:ElementHandle[]=[];
  function checkDispatch(){
    currentSignal.throwIfAborted();
    options.checkSource();
  }
  async function release(){
    await Promise.allSettled(handles.splice(0).map(h=>h.dispose()));
  }
  return {
    async traverse(dispatch:(path:string,step:Fields)=>Promise<void>,target?:string,range?:ReadonlySet<string>){
      selectedPaths=range;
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
      if(!options.onQuestion||matches.length>10) throw ambiguous();
      const choices=[];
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
      const answer=await chooseTarget(path,choices,options.onQuestion,currentSignal);
      const selected=choices.find(c=>c.id===answer.optionId)!;
      const target={role:selected.role,name};
      choice={element:selected.element,target,id:selected.id,page:current};
      return {actions:[{click:target}],answer};
    },
    async evidence(instruction:string,intent?:unknown,textChecks=0):Promise<LiveEvidence|undefined>{
      if(intent==='assert'){
        if(!options.allowGenerated)throw Error('Review generated checks before enabling --allow-generated.');
        return;
      }
      if(!/^(?:click|choose|select|tap|press|activate)\s/i.test(instruction))
        throw Error('A live provider needs an explicit click instruction. Use an assertion or a native step for other actions.');
      if(!options.sharePage||!options.allowGenerated)
        throw Error('Review page sharing and generated actions before enabling --share-page and --allow-generated.');
      pending=await observe();
      const visible=await visibleClickTargets(pending.page);
      pending.targets=pending.targets.filter(t=>visible.some(v=>isDeepStrictEqual(t,v)));
      if(!pending.targets.length) throw Error('No unique live target. Supply an explicit browser action.');
      const {page,targets}=pending;
      for(const {role,name} of targets){
        const elements=await page.getByRole(role,{name,exact:true}).elementHandles();
        if(elements.length!==1) throw Error('Ambiguous or changed live target');
        handles.push(elements[0]);
      }
      return {targets:structuredClone(targets),...(textChecks?{textChecks}:{})};
    },
    async execute(step:Fields,path:string,generated=false,suggest=false){
      if(generated&&!options.allowGenerated) throw Error('Review cached generated actions before enabling --allow-generated.');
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
          let result:unknown;
          if(kind==='request'){
            const spec=fields(resolve(step.request),'request');
            checkQueryNames(step.request,spec);
            const context=spec.cookieTransfer?(await session()).page.context():undefined;
            const response=await liveRequest(spec,layersFor(headers.get(path)!.slice(0,-1)),context,captureLive);
            for(const [key,value] of Object.entries(response.extracted)) assign(scope,key,value);
            result=response;
          }else if(kind==='websocket'||kind==='grpc'){
            const response=await protocolRequest(kind,fields(resolve(step[kind]),kind),{root,
              headers:mergeRequestHeaders(...headers.get(path)!.slice(0,-1).map(resolve)),signal:currentSignal,cookies,onSensitive:mark});
            for(const [key,value] of Object.entries(response.extracted)) assign(scope,key,value);
            result=response;
          }else{
            result=await tools!.call(step.call as string,fields(resolve(step.with??{}),'tool arguments'),
              {page:browser?.page,getPage:async()=>(await session()).page,user:scope.user,run});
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
      const active=await session();
      const {id,label,hooks,headers:_,save,sensitive:marked,directives,instructions,...action}=step;
      await active.setHeaders(layersFor(headers.get(path)!));
      if(options.suggestions&&suggest&&action.click){
        const draft=await pageSuggestion(active.page,action.click,plan.name,path,sensitive,maps).catch(()=>{throw Error(path+" failed to inspect page for suggestions");});
        if(draft)options.suggestions.push(draft);
        currentSignal.throwIfAborted();
      }
      if(choice){
        const {page:before,target,id,element}=choice;
        const current=await observe();
        const match=current.page.getByRole(target.role,{name:target.name,exact:true}).and(current.page.locator('#'+id));
        if(current.page!==before.page||current.url!==before.url||!isDeepStrictEqual(current.all,before.all)||
           !isDeepStrictEqual(action.click,{...target,elementId:id})||
           !await match.evaluate((node,original)=>node===original,element,{timeout:1500}).catch(()=>false)||
           !await eligibleClick(current.page,element)) throw Error('Invalid or changed live target. Review the current page.');
        choice=undefined;
        checkDispatch();
        try {await active.clickObserved(element);}
        finally {await release();}
        return;
      }
      if(pending){
        const current=await observe();
        if(current.page!==pending.page||current.url!==pending.url||!isDeepStrictEqual(current.all,pending.all)||
           !pending.targets.some(t=>isDeepStrictEqual(action.click,t))) throw Error('Invalid or changed live target. Review the current page.');
        const index=pending.targets.findIndex(t=>isDeepStrictEqual(action.click,t));
        const {role,name}=pending.targets[index];
        const visible=await visibleClickTargets(current.page);
        if(!visible.some(t=>isDeepStrictEqual(action.click,t))) throw Error('Unavailable or changed live target');
        const target=handles[index];
        const same=await current.page.getByRole(role,{name,exact:true})
          .evaluate((node,original)=>node===original,target,{timeout:1500}).catch(()=>false);
        if(!same) throw Error('Invalid or changed live target. Review the current page.');
        pending=undefined;
        checkDispatch();
        try {await active.clickObserved(target);}
        finally {await release();}
        if(typeof save==='string') assign(scope,save,undefined);
        return;
      }
      checkDispatch();
      const access=scriptAccess(action);
      if(access&&(!options.trustTools||generated)) throw unsupported();
      const result=await active.execute(access?action:fields(resolve(action),'live browser action'),scope);
      keep(marked,result);
      if(typeof save==='string') assign(scope,save,result);
    },
    async close(){
      await release();
      await Promise.all([browser?.close(),tools?.close(),free?.close().catch(()=>process.emitWarning(
        'Free runtime session closure was not confirmed. It will expire automatically.'))]);
    }
  };
}
