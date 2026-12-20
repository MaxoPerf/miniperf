import {PNG} from 'pngjs';
import {decisionClock,decisionsPerStep,type DecisionClock} from './decision-budget.js';
import {AssertionError} from 'node:assert';
import {createHash, randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import type {Page} from 'playwright-core';
import {z} from 'zod';

const mask = 'input,textarea,select,[contenteditable],iframe,frame,object,embed,[data-runtime-ai-redact],[aria-hidden=true]';
// MaxoPerf refuses a decision whose serialized elements exceed this many UTF-8 bytes.
const elementBytes = 10240;
const envelope = {schemaVersion:z.literal(2),observationId:z.string().min(1).max(64)};
export const decision = z.union([
  z.strictObject({...envelope,kind:z.literal('assertion'),outcome:z.enum(['pass','fail','uncertain'])}),
  z.strictObject({...envelope,kind:z.literal('action'),op:z.literal('click'),targetRef:z.string().regex(/^e-[1-9][0-9]?$/)}),
  z.strictObject({...envelope,kind:z.literal('action'),op:z.literal('uncertain')}),
  z.strictObject({...envelope,kind:z.literal('action'),op:z.literal('scroll'),direction:z.enum(['up','down']),distancePx:z.number().int().positive().max(2048)}),
  z.strictObject({...envelope,kind:z.literal('wait'),ms:z.number().int().min(1).max(3000)}),
]);

type Decide = (instruction:string,evidence:unknown,signal:AbortSignal)=>Promise<unknown>;
export interface RuntimeOptions {
  acquire?:()=>()=>void;
  requiredOrigin?:string;
  checkSource?:()=>void;
  budget?: {remaining:number};
  invocationId?: string;
  clock?:DecisionClock;
  // Values to black out of the screenshot and element names, beyond the form fields.
  secrets?:readonly string[];
  onReceipt?:(receipt:{invocationId:string; outcome:'passed'|'assertion_failed'|'operational_failure';
    reasonCode:string; decisions:number; aiMs:number; actionMs:number;
    // Browser steps only. The parts do not overlap: inference, tool calls, browser driver
    // work, action dispatch and waiting for the application.
    toolMs?:number; driverMs?:number; appMs?:number;
    // Only when the provider reports usage; never emitted as 0.
    heal?:import('./heal.js').HealEvent; tokens?:number; cost?:number})=>void;
}

export class RuntimeFailure extends Error {
  constructor(reason:string) { super('RUNTIME_AI_'+reason); }
}

// Node identities stay in the page handle. Never send element HTML, URLs, form
// values, browser handles or page code to the provider.
function snapshot({maskSelector,maxBytes,secrets}:{maskSelector:string;maxBytes?:number;secrets:readonly string[]}) {
  const width=innerWidth, height=innerHeight;
  const view=visualViewport;
  if (!view || view.scale!==1 || view.offsetLeft || view.offsetTop || width>2048 || height>2048)
    throw Error('Unsupported viewport');
  const roles:Record<string,string>={A:'link',BUTTON:'button',IMG:'img',LI:'listitem',ARTICLE:'article',MAIN:'region',
    INPUT:'textbox',TEXTAREA:'textbox',SELECT:'combobox'};
  const masks=Array.from(document.querySelectorAll(maskSelector),node=>({node,box:node.getBoundingClientRect()}));
  // Black out the text that holds a sensitive value, even when markup splits it.
  const squash=(text:string)=>text.replace(/\s+/g,' ');
  const values=secrets.map(squash).filter(value=>value.trim());
  const holds=(text:string)=>values.some(value=>squash(text).includes(value));
  const count=(node:Node)=>{
    const text=squash(node.textContent??'');
    return values.reduce((sum,value)=>sum+text.split(value).length-1,0);
  };
  const hidden=new Set<Node>();
  function cover(node:Element|ShadowRoot) {
    const total=count(node);
    if(!total)return;
    const element=node instanceof Element?node:node.host;
    const children=Array.from(node.children);
    const own=total-children.reduce((sum,child)=>sum+count(child),0);
    if(own>0){
      const direct=Array.from(node.childNodes).filter(child=>child.nodeType===3&&count(child));
      for(const part of direct.reduce((sum,child)=>sum+count(child),0)>=own?direct:[element]){
        const range=document.createRange();
        range.selectNodeContents(part);
        const box=range.getBoundingClientRect();
        if(box.width&&box.height)masks.push({node:element,box});
      }
      hidden.add(element);
    }
    children.forEach(cover);
  }
  if(values.length){
    const roots:(Element|ShadowRoot)[]=[document.documentElement];
    for(const root of roots){
      cover(root);
      for(const element of root.querySelectorAll('*'))if(element.shadowRoot)roots.push(element.shadowRoot);
    }
  }
  if (masks.length>128) throw Error('Too many masks');
  const targets:HTMLElement[]=[];
  const destinations:string[]=[];
  const elements=[];
  const candidates=document.querySelectorAll<HTMLElement>('a[href],button,img,h1,h2,h3,h4,h5,h6,li,article,main,[role],input,textarea,select,p,span,td,th,dt,dd,label,output');
  for(const node of candidates){
    const field=node.matches('input,textarea,select');
    if(node.matches('input[type=password],input[type=file],input[type=hidden]') ||
      node.parentElement?.closest(maskSelector) || node.querySelector(maskSelector) ||
      node.matches('[aria-hidden=true],[data-runtime-ai-redact],[contenteditable]') ||
      node.closest('[inert]') || hidden.has(node)) continue;
    const rect=node.getBoundingClientRect();
    const x=Math.floor(Math.max(0,rect.left)),y=Math.floor(Math.max(0,rect.top));
    const w=Math.ceil(Math.min(width,rect.right))-x,h=Math.ceil(Math.min(height,rect.bottom))-y;
    if(w<=0 || h<=0 || !node.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
    const hit=document.elementFromPoint(x+w/2,y+h/2);
    if(!hit || !node.contains(hit)) continue;
    if(masks.some(({node:other,box})=>other!==node && box.width && box.height &&
      box.right>x && box.left<x+w && box.bottom>y && box.top<y+h)) continue;
    const editable=node.matches('textarea,input:not([type]),input[type=text],input[type=email],input[type=search],input[type=tel],input[type=url],input[type=number]') &&
      !node.matches(':disabled,[readonly],[aria-disabled=true]');
    const link=node.closest('a[href]');
    const button=node.closest('button');
    const form=button?.form ?? node.closest('form');
    const allowed=(url:string)=>{
      try {
        const destination=new URL(url,document.baseURI);
        return ['http:','https:'].includes(destination.protocol) && destination.origin===location.origin &&
          !destination.username && !destination.password;
      } catch{return false}
    };
    const clickable=!!node.closest('button,a[href],[role=button],[role=link]') &&
      !node.closest(':disabled,[aria-disabled=true],[download]') &&
      (!link || (allowed(link.getAttribute('href')!) && ['','_self'].includes(link.getAttribute('target')??''))) &&
      (!form || (allowed(form.action) && !['dialog'].includes(form.method) &&
        ['','_self'].includes(button?.formTarget||form.target))) &&
      (!button?.formAction || allowed(button.formAction)) &&
      (!document.querySelector('base[target]') || (!form && !link));
    const role=node.getAttribute('role') || roles[node.tagName] || (/^H[1-6]$/.test(node.tagName)?'heading':'text');
    const name=node.getAttribute('aria-label') || (field ? node.getAttribute('placeholder') || node.getAttribute('name')
      : node.getAttribute('alt') || node.innerText);
    const element={ref:'e-'+(targets.length+1),role:Object.values(roles).includes(role)||['heading','text'].includes(role)?role:'generic',
      name:Array.from((holds(name||'')?'[REDACTED]':name||'').replace(/[\p{Cc}\p{Cf}]/gu,' ')).slice(0,128).join(''),bounds:[x,y,w,h],clickable,editable};
    // Targets and destinations stay aligned with the elements that are sent.
    if(maxBytes && new TextEncoder().encode(JSON.stringify([...elements,element])).length>maxBytes) break;
    targets.push(node);
    // A same-origin destination can change without altering a pixel or node.
    // Keep the resolved destinations in the browser alongside node identities.
    destinations.push(clickable ? JSON.stringify([
      link && new URL(link.getAttribute('href')!,document.baseURI).href,
      form?.action,form?.method,button?.formAction,button?.formMethod,button?.type,
    ]) : '');
    elements.push(element);
    if(targets.length===96)break;
  }
  return {targets,destinations,metadata:{viewport:{width,height},elements,epoch:[performance.timeOrigin,scrollX,scrollY,devicePixelRatio],
    masks:masks.map(({box})=>[box.x,box.y,box.width,box.height])}};
}

function sameTargets(a:ReturnType<typeof snapshot>,b:ReturnType<typeof snapshot>){
  return a.targets.length===b.targets.length &&
    a.targets.every((el,i)=>el===b.targets[i] && a.destinations[i]===b.destinations[i]);
}

// Reuse the runtime visibility, masking and destination policy for the
// compiler without creating a screenshot or serializing other page fields.
export async function eligibleClick(page:Page,element:import('playwright-core').ElementHandle){
  const handle=await page.evaluateHandle(snapshot,{maskSelector:mask,secrets:[]});
  try {
    return await handle.evaluate(({metadata,targets},node)=>metadata.elements.some((item,index)=>
      targets[index]===node&&item.clickable&&(item.role==='button'||item.role==='link')),element);
  } finally {await handle.dispose();}
}

export async function visibleClickTargets(page:Page){
  const handle=await page.evaluateHandle(snapshot,{maskSelector:mask,secrets:[]});
  try {
    return await handle.evaluate(({metadata})=>metadata.elements
      .filter(el=>el.clickable&&(el.role==='button'||el.role==='link'))
      .map(({role,name})=>({role,name})));
  } finally {await handle.dispose();}
}

async function capture(page:Page,url:string,deadline:number,signal:AbortSignal,secrets:readonly string[]) {
  if(page.url()!==url) throw new RuntimeFailure('TARGET_CHANGED');
  const evidence={maskSelector:mask,maxBytes:elementBytes,secrets};
  const handle=await page.evaluateHandle(snapshot,evidence);
  try {
    const metadata=await handle.evaluate(s=>s.metadata);
    // Glyph antialiasing and focus outlines can spill outside a rectangular
    // mask. Suppress the underlying paint only during capture. Keep the opaque
    // masks and the exact comparison of all pixels and target identities.
    // Request a fresh composited layer during masked capture so Chromium
    // doesn't reuse tiles containing a shadow beyond the redacted box.
    const style=mask+'{transition:none!important;opacity:0!important;outline:none!important}'+
      (metadata.masks.length?'html{will-change:opacity!important}':'');
    const shot=()=>page.screenshot({mask:[page.locator(mask)],maskColor:'#000',scale:'css',style,timeout:Math.max(1,deadline-Date.now())});
    const png=await shot().catch((error:unknown)=>{
      // Retry only a failed Chrome capture, within the original decision deadline.
      if(!(error instanceof Error)||!error.message.includes('Protocol error (Page.captureScreenshot): Unable to capture screenshot')||
          signal.aborted||Date.now()>=deadline||page.url()!==url) throw error;
      return shot();
    });
    if(png.length>2*1024*1024 || png.readUInt32BE(16)!==metadata.viewport.width || png.readUInt32BE(20)!==metadata.viewport.height)
      throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
    const verify=await page.evaluateHandle(snapshot,evidence);
    try {
      if(page.url()!==url || !isDeepStrictEqual(metadata,await verify.evaluate(s=>s.metadata)) ||
          !await handle.evaluate(sameTargets,verify))
        throw new RuntimeFailure('TARGET_CHANGED');
    } finally { await verify.dispose(); }
    if(!metadata.masks.length) return {handle,metadata,png};
    // Chromium sometimes leaves a subpixel fringe one pixel outside the
    // compositor mask. Cover that fringe in the actual evidence before use.
    const image=PNG.sync.read(png);
    const black=Buffer.from([0,0,0,255]);
    for(const [x,y,w,h] of metadata.masks){
      if(w<=0||h<=0)continue;
      const left=Math.max(0,Math.floor(x)-1),right=Math.min(image.width,Math.ceil(x+w)+1);
      if(right<=left)continue;
      const bottom=Math.min(image.height,Math.ceil(y+h)+1);
      for(let row=Math.max(0,Math.floor(y)-1);row<bottom;row++)
        image.data.fill(black,4*(row*image.width+left),4*(row*image.width+right));
    }
    const masked=PNG.sync.write(image);
    if(masked.length>2*1024*1024)throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
    return {handle,metadata,png:masked};
  } catch(error) {
    await handle.dispose().catch(()=>{});
    throw error;
  }
}

async function inference(decide: Decide, instruction:string, evidence:unknown, signal:AbortSignal){
  signal.throwIfAborted();
  let interrupt!:()=>void;
  const stopped=new Promise<never>((_,reject)=>{interrupt=()=>reject(signal.reason)});
  signal.addEventListener('abort',interrupt,{once:true});
  try {
    return await Promise.race([decide(instruction,evidence,signal),stopped]);
  } catch (error) {
    if(error instanceof RuntimeFailure)throw error;
    const code=error instanceof Error && 'code' in error ? error.code : undefined;
    if(code==='free_exhausted')throw new RuntimeFailure('FREE_ALLOWANCE_EXHAUSTED');
    if(code==='timeout')throw new RuntimeFailure('TIMEOUT');
    if(code==='cancelled')throw new RuntimeFailure('CANCELLED');
    if(code==='refused')throw new RuntimeFailure('PROVIDER_REFUSED');
    throw new RuntimeFailure('PROVIDER_UNAVAILABLE');
  }
  finally {signal.removeEventListener('abort',interrupt)}
}

const invocations=new WeakMap<Page,Map<string,{fingerprint:string,result:Promise<unknown>}>>();

/** Deduplicate explicit invocation IDs on this Page, including indeterminate writes. */
/**
 * Heal rungs 3-4: ask the provider which visible element replaces a locator that no longer resolves.
 * The provider sees the same masked evidence as a runtime act step and answers with a targetRef.
 * Returns undefined when it is uncertain or the budget is spent. The provider reports no calibrated
 * confidence, so a definite pick carries 1; the caller still owns the heal policy.
 */
export async function locateTarget(page:Page,instruction:string,mode:'act'|'type',decide:Decide,signal:AbortSignal,
  options:Pick<RuntimeOptions,'budget'|'clock'|'secrets'>&{decisions:number}):Promise<{element:import('playwright-core').ElementHandle;role:string;name:string}|undefined>{
  const clock=options.clock??decisionClock();
  const stop=AbortSignal.any([signal,clock.start(20000)]);
  try{
    for(let used=0;used<options.decisions;used++){
      stop.throwIfAborted();
      if(options.budget){
        if(!Number.isSafeInteger(options.budget.remaining)||options.budget.remaining<1)throw new RuntimeFailure('BUDGET_EXCEEDED');
        options.budget.remaining--;
      }
      const url=page.url();
      const before=await capture(page,url,Date.now()+Math.max(1,clock.remaining()),stop,options.secrets??[]);
      try{
        const observationId=randomUUID();
        const {viewport,elements}=before.metadata;
        const response=await inference(decide,instruction,{schemaVersion:2,observationId,mode,viewport,elements,pngBase64:before.png.toString('base64')},stop);
        const decoded=decision.safeParse(response);
        if(!decoded.success||decoded.data.observationId!==observationId)throw new RuntimeFailure('PROVIDER_UNAVAILABLE');
        const result=decoded.data;
        if(result.kind==='assertion')throw new RuntimeFailure('PROVIDER_UNAVAILABLE');
        if(result.kind==='wait'){await delay(result.ms,undefined,{signal:stop});continue;}
        if(result.op==='uncertain')return undefined;
        if(result.op==='scroll'){
          if(result.distancePx>viewport.height)throw new RuntimeFailure('TARGET_CHANGED');
          await page.evaluate(top=>scrollBy({top,behavior:'instant'}),result.distancePx*(result.direction==='down'?1:-1));
          continue;
        }
        const index=elements.findIndex(el=>el.ref===result.targetRef);
        if(index<0||(mode==='act'&&!elements[index].clickable)||(mode==='type'&&!elements[index].editable))
          throw new RuntimeFailure('TARGET_CHANGED');
        const target=await before.handle.evaluateHandle((s,i)=>s.targets[i],index);
        const element=target.asElement();
        if(!element){await target.dispose();throw new RuntimeFailure('TARGET_CHANGED');}
        return {element,role:elements[index].role,name:elements[index].name};
      }finally{await before.handle.dispose().catch(()=>{});}
    }
    return undefined;
  }finally{clock.stop();}
}

export async function evaluateRuntime(ai:Record<string,unknown>,page:Page,decide:Decide,signal:AbortSignal,options:RuntimeOptions={}):Promise<unknown>{
  const {instruction,input}=ai;
  const mode=ai.action;
  if(typeof instruction!=='string'|| !instruction.trim() || instruction.length>2000 ||
      (mode!=='act'&&mode!=='assert'&&mode!=='type'&&mode!=='read') || (mode==='type'&&typeof input!=='string'))
    throw new RuntimeFailure('INVALID_STEP');
  const id=options.invocationId;
  if(id===undefined) return execute(randomUUID(),mode,instruction,input,page,decide,signal,options);
  if(!/^[a-zA-Z0-9_-]{1,128}$/.test(id))throw new RuntimeFailure('INVALID_STEP');
  const fingerprint=createHash('sha256').update(JSON.stringify([mode,instruction,input])).digest('hex');
  let ledger=invocations.get(page);
  if(!ledger)invocations.set(page,ledger=new Map());
  const previous=ledger.get(id);
  if(previous){
    if(previous.fingerprint!==fingerprint)throw new RuntimeFailure('NOT_AUTHORIZED');
    return previous.result;
  }
  const result=execute(id,mode,instruction,input,page,decide,signal,options);
  ledger.set(id,{fingerprint,result});
  return result;
}

async function execute(invocationId:string,mode:string,instruction:string,input:unknown,page:Page,decide:Decide,stop:AbortSignal,options:RuntimeOptions){
  function checkSource(){
    try {options.checkSource?.();}
    catch {throw new RuntimeFailure('SOURCE_CHANGED');}
  }
  const clock=options.clock??decisionClock();
  const signal=AbortSignal.any([stop,clock.start(20000)]);
  // Hooks move the deadline, so read it where it is used.
  const deadline=()=>Date.now()+clock.remaining();
  const offBefore=clock.offMs;
  const began=performance.now();
  let aiMs=0,actionMs=0,appMs=0,decisions=0,dispatched=false;
  let outcome:'passed'|'assertion_failed'|'operational_failure'='operational_failure';
  let reasonCode='RUNTIME_AI_EVIDENCE_UNAVAILABLE';
  try {
    signal.throwIfAborted();
    const url=page.url(),parsed=URL.parse(url);
    if(!parsed || (options.requiredOrigin&&parsed.origin!==options.requiredOrigin) || !['https:','http:'].includes(parsed.protocol)||parsed.username || parsed.password)
      throw new RuntimeFailure('NOT_AUTHORIZED');
    while(decisions<decisionsPerStep) {
      signal.throwIfAborted();
      const before=await capture(page,url,deadline(),signal,options.secrets??[]);
      try {
        signal.throwIfAborted();
        const observationId=randomUUID();
        const {viewport,elements}=before.metadata;
        const evidence={schemaVersion:2,observationId,mode,viewport,elements,pngBase64:before.png.toString('base64')};
        checkSource();
        if(options.budget){
          if(!Number.isSafeInteger(options.budget.remaining)||options.budget.remaining<1)
            throw new RuntimeFailure('BUDGET_EXCEEDED');
          options.budget.remaining--;
        }
        decisions++;
        const started=performance.now(),off=clock.offMs;
        const response=await inference(decide,instruction,structuredClone(evidence),signal)
          .finally(()=>{aiMs+=performance.now()-started-(clock.offMs-off)});
        signal.throwIfAborted();
        checkSource();
        const decoded=decision.safeParse(response);
        if(!decoded.success)throw new RuntimeFailure('PROVIDER_UNAVAILABLE');
        const result=decoded.data;
        if(result.observationId!==observationId)throw new RuntimeFailure('TARGET_CHANGED');
        if(result.kind==='wait'){
          const waiting=performance.now();
          await delay(result.ms,undefined,{signal}).finally(()=>{appMs+=performance.now()-waiting});
          continue;
        }
        if((result.kind==='assertion') !== (mode==='assert'))throw new RuntimeFailure('PROVIDER_UNAVAILABLE');
        if(result.kind==='assertion' && result.outcome==='uncertain')throw new RuntimeFailure('ASSERTION_UNCERTAIN');
        if(result.kind==='action' && result.op==='uncertain')throw new RuntimeFailure('TARGET_UNCERTAIN');
        const fresh=await capture(page,url,deadline(),signal,options.secrets??[]);
        try {
          if(!isDeepStrictEqual(fresh.metadata,before.metadata) || !fresh.png.equals(before.png) ||
            !await before.handle.evaluate(sameTargets,fresh.handle))
            throw new RuntimeFailure('TARGET_CHANGED');
          signal.throwIfAborted();
          checkSource();
          // A stale assertion is an operational failure, regardless of verdict.
          if(result.kind==='assertion'){
            if(result.outcome==='fail'){
              outcome='assertion_failed';
              reasonCode='RUNTIME_AI_ASSERTION_FALSE';
              throw new AssertionError({message:reasonCode});
            }
            outcome='passed';
            reasonCode='assertion_passed';
            return;
          }
          if(result.op==='scroll'){
            if(result.distancePx>viewport.height)throw new RuntimeFailure('TARGET_CHANGED');
            const release=options.acquire?.();
            try{
              await page.evaluate(top=>scrollBy({top,behavior:'instant'}),result.distancePx*(result.direction==='down'?1:-1));
            }finally{release?.()}
            continue;
          }
          const index=elements.findIndex(el=>el.ref===result.targetRef);
          if(index<0 || (mode==='act'&&!elements[index].clickable) || (mode==='type'&&!elements[index].editable))
            throw new RuntimeFailure('TARGET_CHANGED');
          const target=await before.handle.evaluateHandle((s,i)=>s.targets[i],index);
          try {
            if(page.url()!==url || !await target.evaluate(el=>el.isConnected))throw new RuntimeFailure('TARGET_CHANGED');
            signal.throwIfAborted();
            checkSource();
            const release=options.acquire?.();
            const start=performance.now();
            const timeout=Math.min(options.acquire?2000:20000,Math.max(1,clock.remaining()));
            let value:unknown;
            try {
              if(mode==='read'){
                value=await target.evaluate(el=>el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
                  ? el.value : el instanceof HTMLSelectElement ? el.selectedOptions[0]?.text??'' : el.innerText.trim());
                reasonCode='read';
              }else{
                dispatched=true;
                if(mode==='type')await target.fill(input as string,{timeout});
                else await target.click({timeout});
                if(new URL(page.url()).origin!==parsed.origin)throw new RuntimeFailure('ACTION_UNCERTAIN');
                reasonCode=mode==='type'?'typed':'clicked';
              }
            }finally{
              actionMs+=performance.now()-start;
              release?.();
            }
            // The fence must close successfully before the action can be reported as passed.
            signal.throwIfAborted();
            outcome='passed';
            return value;
          }finally{await target.dispose().catch(()=>{})}
        }finally{await fresh.handle.dispose().catch(()=>{})}
      }finally{await before.handle.dispose().catch(()=>{})}
    }
    throw new RuntimeFailure('DECISION_LIMIT');
  }catch(error){
    if(outcome==='assertion_failed')throw error;
    const failure=dispatched?new RuntimeFailure('ACTION_UNCERTAIN'):stop.aborted?new RuntimeFailure('CANCELLED')
      :clock.failure?new RuntimeFailure('HOOK_FAILED'):signal.aborted||clock.remaining()<=0?new RuntimeFailure('TIMEOUT'):error instanceof RuntimeFailure?error:new RuntimeFailure('EVIDENCE_UNAVAILABLE');
    reasonCode=failure.message;
    throw failure;
  }finally{
    clock.stop();
    const driverMs=Math.max(0,performance.now()-began-aiMs-actionMs-appMs-(clock.offMs-offBefore));
    options.onReceipt?.({invocationId,outcome,reasonCode,decisions,aiMs:Math.round(aiMs),actionMs:Math.round(actionMs),
      driverMs:Math.round(driverMs),appMs:Math.round(appMs)});
  }
}
