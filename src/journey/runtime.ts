import {captureFailed} from './baseline-diff.js';
import {evaluatePage,type PageNode} from './predicate.js';
import {ancestorTest,readPage} from './page-look.js';
import {validControlLabels} from './control.js';
import {isolatedControlPage} from './browser-control-playwright.js';
import {PNG} from 'pngjs';
import {aiJson} from './ai-json.js';
import {decisionClock,decisionsPerStep,type DecisionClock} from './decision-budget.js';
import {evidenceKey,sampledOutReceipt,type RuntimeGate} from './runtime-sampling.js';
import {AssertionError} from 'node:assert';
import {createHash, randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import type {Page} from 'playwright-core';
import {z} from 'zod';

export const mask = 'input,textarea,select,[contenteditable],iframe,frame,object,embed,[data-runtime-ai-redact],[aria-hidden=true]';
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

import {decisionReplySchema as controlDecision} from '../schemas/decision-reply.js';
export {controlDecision};

type Decide = (instruction:string,evidence:unknown,signal:AbortSignal)=>Promise<unknown>;
export interface RuntimeOptions {
  predicate?:import('./predicate.js').Predicate;
  confirmControl?:(observationId:string,value:boolean|string,signal:AbortSignal)=>Promise<void>;
  labels?:string[];
  acquire?:()=>()=>void;
  requiredOrigin?:string;
  checkSource?:()=>void;
  budget?: {remaining:number};
  /** Sampled load runs: which VU iteration this is, and the shared sample/reuse gate. Same receipts as the protocol bridge. */
  sample?:{gate:RuntimeGate;vu:number;iteration:number;
    /** An assertion nobody evaluated. Never reported as a pass, so it has no pass/fail receipt. */
    onSkipped?:(receipt:{invocationId:string;outcome:'skipped';reasonCode:'RUNTIME_AI_SAMPLED_OUT';decisions:0;aiMs:0})=>void};
  invocationId?: string;
  clock?:DecisionClock;
  // Values to black out of the screenshot and element names, beyond the form fields.
  secrets?:readonly string[];
  onReceipt?:(receipt:{invocationId:string; outcome:'passed'|'assertion_failed'|'operational_failure';
    deduplicated?:true;
    reasonCode:string; decisions:number; aiMs:number; actionMs:number; observationId?:string; value?:boolean|string;
    // Browser steps only. The parts do not overlap: inference, tool calls, browser driver
    // work, action dispatch and waiting for the application.
    toolMs?:number; driverMs?:number; appMs?:number;
    // Only when the provider reports usage; never emitted as 0.
    heal?:import('./heal.js').HealEvent; tokens?:number; cost?:number})=>void;
}

export class RuntimeFailure extends Error {
  constructor(reason:string,options?:ErrorOptions) { super('RUNTIME_AI_'+reason,options); }
}

// Node identities stay in the page handle. Never send element HTML, URLs, form
// values, browser handles or page code to the provider.
export function snapshot({maskSelector,maxBytes,secrets}:{maskSelector:string;maxBytes?:number;secrets:readonly string[]}) {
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
  const hidden=new Set<Element>();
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
  // The picture shows only the window, so only what is in it is painted over and counts.
  if (masks.filter(({box})=>box.width>0&&box.height>0&&box.right>0&&box.bottom>0&&box.left<innerWidth&&box.top<innerHeight).length>128||hidden.size>128) throw Error('Too many masks');
  // Use only positional selectors. Page-authored names and secret values must
  // never enter a stylesheet. Screenshot styles also apply inside shadow roots.
  const secretPaintSelectors=Array.from(hidden,element=>{
    if(getComputedStyle(element).display==='contents'||
        (element instanceof HTMLElement||element instanceof SVGElement)&&
        element.style.getPropertyPriority('opacity')==='important')throw Error('Unsupported redaction geometry');
    const parts:string[]=[];
    for(let node:Element|null=element;node;node=node.parentElement){
      if(parts.length>=64)throw Error('Unsupported redaction geometry');
      let index=1;
      for(let prev=node.previousElementSibling;prev;prev=prev.previousElementSibling)index++;
      parts.unshift(node===document.documentElement?':root':':nth-child('+index+')');
    }
    return parts.join('>');
  });
  // A page stylesheet can outrank the capture stylesheet. Verify that every
  // sensitive text parent actually loses its paint under the capture rule.
  if(secretPaintSelectors.length){
    const sheet=new CSSStyleSheet();
    sheet.replaceSync([...secretPaintSelectors,maskSelector].join(',')+
      '{transition:none!important;opacity:0!important;outline:none!important}');
    const roots=new Set(Array.from(hidden,el=>el.getRootNode() as Document|ShadowRoot));
    try{
      for(const root of roots)root.adoptedStyleSheets.unshift(sheet);
      for(const el of hidden)if(getComputedStyle(el).opacity!=='0')throw Error('Unsupported redaction style');
    }finally{
      for(const root of roots){
        const index=root.adoptedStyleSheets.indexOf(sheet);
        if(index!==-1)root.adoptedStyleSheets.splice(index,1);
      }
    }
  }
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
    // The box as it is on the page: whole pixels would make two fields that touch overlap, and neither could be chosen.
    if(masks.some(({node:other,box})=>other!==node && box.width && box.height &&
      box.right>rect.left && box.left<rect.right && box.bottom>rect.top && box.top<rect.bottom)) continue;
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
      name:(holds(name||'')?'[REDACTED]':name||'').replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,128).replace(/[\uD800-\uDBFF]$/u,''),bounds:[x,y,w,h],clickable,editable};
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
    secretPaintSelectors,masks:masks.map(({box})=>[box.x,box.y,box.width,box.height])}};
}

// What a compiled condition reads: the visible text and the named elements of the whole page.
// It stays on this machine. Never add it to what a model gets, except with `hidden`: the marked parts are then left out.
export function pageContent(hidden:string|void) {
  const roles:Record<string,string>={A:'link',BUTTON:'button',IMG:'img',LI:'listitem',ARTICLE:'article',MAIN:'region',
    INPUT:'textbox',TEXTAREA:'textbox',SELECT:'combobox',H1:'heading',H2:'heading',H3:'heading',H4:'heading',H5:'heading',H6:'heading'};
  // The composed tree: a slotted element belongs to the marked element around its slot.
  const left=(el:Element)=>{
    for(let node:Element|null=typeof hidden==='string'?el:null;node;node=node.assignedSlot??node.parentElement??(node.getRootNode() as ShadowRoot).host??null)
      if(node.matches(hidden as string))return true;
    return false;
  };
  const shown=(el:Element)=>el.checkVisibility({opacityProperty:true,visibilityProperty:true})&&!el.closest('[inert]')&&!left(el);
  // Compared without spaces, invisible characters and case, because a name can differ from the text on the screen in all three.
  const secrets=new Set<string>();
  // Unit by unit: a whole word is lowered differently, such as one that ends in a Greek sigma.
  const plainOf=(text:string)=>{
    let plain='';
    const at:number[]=[];
    for(let i=0;i<text.length;i++)if(!/[\s\p{Cc}\p{Cf}]/u.test(text[i]))
      for(const unit of text[i].toLowerCase().replace('ς','σ')){plain+=unit;at.push(i);}
    return {plain,at};
  };
  const secret=(text:string|null|undefined,least=1)=>{
    const {plain}=plainOf(text??'');
    if(plain.length>=least)secrets.add(plain);
  };
  const keep=(el:HTMLElement)=>{
    secret(el.innerText);secret(el.textContent);
    // One line of a marked block can stand alone elsewhere.
    if(el.matches('[data-runtime-ai-redact],[contenteditable]')){
      const parts=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
      while(parts.nextNode())secret(parts.currentNode.nodeValue,3);
    }
    if(el.matches('select'))for(const option of (el as HTMLSelectElement).selectedOptions)secret(option.text,3);
    // The value of a short field, such as a quantity, would hide half of the page.
    if(el.matches('textarea,input:not([type=button i],[type=submit i],[type=reset i],[type=checkbox i],[type=radio i],[type=hidden i])'))
      secret((el as HTMLInputElement).value,3);
    if(el.matches('[data-runtime-ai-redact]'))for(const name of ['aria-label','alt','title'])secret(el.getAttribute(name));
    for(const slot of [...el.matches('slot')?[el as Element]:[],...el.querySelectorAll('slot')] as HTMLSlotElement[])
      for(const node of slot.assignedNodes({flatten:true})){secret((node as HTMLElement).innerText);secret(node.textContent);}
  };
  const texts=[document.body?.innerText??''],elements:{role:string;name:string}[]=[],away:{role:string;name:string}[]=[];
  // Text in a frame belongs to another document. Without it, "not found" is no answer.
  let complete=true;
  const roots:(Document|ShadowRoot)[]=[document];
  for(const root of roots)for(const el of root.querySelectorAll<HTMLElement>('*')){
    if(typeof hidden==='string'&&el.matches(hidden))keep(el);
    // The content of a marked element stays out with it.
    if(el.shadowRoot&&!left(el)){
      roots.push(el.shadowRoot);
      for(const child of el.shadowRoot.children)if(shown(child))texts.push((child as HTMLElement).innerText??'');
    }
    if(el.matches('iframe,frame')){
      const {width,height}=el.getBoundingClientRect();
      if(width>1&&height>1&&shown(el))complete=false;
    }
    const role=el.getAttribute('role')?.trim().split(/\s/)[0].slice(0,64)||roles[el.tagName];
    if(!role)continue;
    const name=el.getAttribute('aria-label')||(el.matches('input,textarea,select')?el.getAttribute('placeholder')||el.getAttribute('name')
      :el.getAttribute('alt')||el.innerText);
    if(!shown(el)||el.closest('[aria-hidden=true]')){
      // A hidden element is there, and a rule may say so. A checkbox or a button input is named as the page view names it.
      const kind=el.matches('input')?(el.getAttribute('type')??'').toLowerCase():'';
      const named=el.getAttribute('role')?role:{checkbox:'checkbox',radio:'radio',button:'button',submit:'button',reset:'button'}[kind as 'checkbox']??role;
      if(away.length<2000&&!left(el))away.push({role:named,name:(name||(el.matches('input,textarea,select')?'':el.textContent)||'').replace(/\s+/g,' ')});
      continue;
    }
    elements.push({role,name:name||''});
  }
  // A marked part can stand inside a visible element, so its text also leaves the names around it.
  const masked=(text:string)=>{
    if(!secrets.size)return text;
    const {plain,at}=plainOf(text),cuts:[number,number][]=[];
    // Also inside longer words: the text of the screen has no space between two inline elements.
    for(const part of secrets)for(let i=plain.indexOf(part);i>=0;i=plain.indexOf(part,i+1))cuts.push([at[i],at[i+part.length-1]+1]);
    let out='',end=0;
    for(const [from,to] of cuts.sort((a,b)=>a[0]-b[0])){
      if(from>=end)out+=text.slice(end,from)+'[redacted]';
      end=Math.max(end,to);
    }
    return out+text.slice(end);
  };
  const text=masked(texts.join('\n').replace(/\s+/g,' '));
  for(const element of [...elements,...away])element.name=masked(element.name.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim()).slice(0,128);
  return {text:text.slice(0,65536),elements:elements.slice(0,10000),hidden:away,complete:complete&&text.length<=65536&&elements.length<=10000};
}

/**
 * The elements as the page view of the compile names them and the state of each, in one function that stands alone in the page
 * (the isolated world of a control takes no handle and no closure). Field values are read here only: a password is never read.
 */
const pageNodes=new Function('input',`
  const ancestorTest=${ancestorTest};
  const readPage=${readPage};
  const {rows,elements}=readPage({secrets:input.secrets,dom:false,within:ancestorTest()});
  return rows.map((row,at)=>{
    const el=elements[at],field=el.matches('input,textarea,select')&&el.type!=='password';
    return {role:row.role,name:row.name.slice(0,128),shown:true,text:(el.matches('input,textarea,select')?'':el.innerText??'').replace(/\\s+/g,' ').trim().slice(0,512),
      ...row.state.includes('disabled')&&{disabled:true},
      ...(row.state.includes('checked')||row.state.includes('unchecked'))&&{checked:row.state.includes('checked')},
      ...field&&{value:String(el.value??'').slice(0,512)}};
  });
`) as (input:{secrets:string[]})=>PageNode[];

/**
 * What a compiled condition reads: `pageContent`, the elements with the state of each (shown ones as the page view names them,
 * hidden ones beside them), the address and the title. It stays on this machine. Never add it to what a model gets.
 */
export async function pageFacts(page:Page,clean:(text:string)=>string=text=>text){
  const handle=await page.evaluateHandle(pageContent);
  const content=await handle.evaluate(value=>value).finally(()=>handle.dispose());
  const seen=await page.evaluateHandle(pageNodes,{secrets:[]});
  const shown=await seen.evaluate(value=>value).finally(()=>seen.dispose());
  const nodes=([...shown,...content.hidden.map(item=>({...item,shown:false}))] as PageNode[]).slice(0,10000)
    .map(node=>({...node,name:clean(node.name),...node.text!==undefined&&{text:clean(node.text)},...node.value!==undefined&&{value:clean(node.value)}}));
  const {hidden:_,...rest}=content;
  return {...rest,nodes,url:clean(page.url()),title:clean(await page.title())};
}

export function sameTargets(a:ReturnType<typeof snapshot>,b:ReturnType<typeof snapshot>){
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

export async function capture(page:Page,url:string,deadline:number,signal:AbortSignal,secrets:readonly string[]) {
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
    const paintMask=[mask,...metadata.secretPaintSelectors].join(',');
    const style=paintMask+'{transition:none!important;opacity:0!important;outline:none!important}'+
      (metadata.masks.length||metadata.secretPaintSelectors.length?'html{will-change:opacity!important}':'');
    const shot=()=>page.screenshot({mask:[page.locator(mask)],maskColor:'#000',scale:'css',style,timeout:Math.max(1,deadline-Date.now())});
    const png=await shot().catch((error:unknown)=>{
      // Retry only a failed Chrome capture, within the original decision deadline.
      if(!captureFailed(error)||signal.aborted||Date.now()>=deadline||page.url()!==url) throw error;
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

// Keep the worker's bounded failure vocabulary across the broker and receipt boundary.
// Never copy provider diagnostics or any other untrusted text into a result.
const controlFailures=new Set([
  'NOT_AUTHORIZED','PROVIDER_UNAVAILABLE','TIMEOUT','CANCELLED','BUDGET_EXCEEDED',
  'PROVIDER_REFUSED','TARGET_CHANGED','TARGET_UNCERTAIN','EVIDENCE_UNAVAILABLE',
  'DECISION_INVALID','DECISION_UNCERTAIN','ATTEMPTS_EXHAUSTED'
].map(reason=>'RUNTIME_AI_'+reason));

export function controlFailure(code:unknown):RuntimeFailure|undefined {
  if(typeof code==='string'&&controlFailures.has(code))
    return new RuntimeFailure(code.slice('RUNTIME_AI_'.length));
}

export function decisionFailure(error:unknown):RuntimeFailure {
  if(error instanceof RuntimeFailure&&(controlFailures.has(error.message)||error.message==='RUNTIME_AI_RECEIPT_UNCONFIRMED'))
    return error;
  const code=error instanceof Error&&'code' in error?error.code:undefined;
  switch(code){
    case 'invalid_response':return new RuntimeFailure('DECISION_INVALID');
    case 'refused':return new RuntimeFailure('PROVIDER_REFUSED');
    case 'unauthorized':return new RuntimeFailure('NOT_AUTHORIZED');
    case 'timeout':return new RuntimeFailure('TIMEOUT');
    case 'cancelled':return new RuntimeFailure('CANCELLED');
    default:return new RuntimeFailure('PROVIDER_UNAVAILABLE');
  }
}

async function inference(decide: Decide, instruction:string, evidence:unknown, signal:AbortSignal,control:boolean){
  signal.throwIfAborted();
  let interrupt!:()=>void;
  const stopped=new Promise<never>((_,reject)=>{interrupt=()=>reject(signal.reason)});
  signal.addEventListener('abort',interrupt,{once:true});
  try {
    return await Promise.race([decide(instruction,evidence,signal),stopped]);
  } catch (error) {
    if(control)throw decisionFailure(error);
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

export function validateRuntimeOperation(ai:Record<string,unknown>){
  const operation=ai.runtimeOperation;
  const mode=ai.action;
  // Generated metadata can narrow an existing grant, never widen it.
  const args=ai.runtimeArguments;
  if(operation!==undefined && !((['click','go','press','wait'].includes(String(operation))&&mode==='act') || (operation==='assertText'&&mode==='assert') || (operation==='type'&&mode==='type')))
    throw new RuntimeFailure('INVALID_STEP');
  let local:Record<string,string>|undefined;
  if(operation==='go'||operation==='press'||operation==='wait'||(operation==='type'&&args!==undefined)){
    if(!args||typeof args!=='object'||Array.isArray(args))throw new RuntimeFailure('INVALID_STEP');
    const values=args as Record<string,unknown>, key=operation==='go'?'url':operation==='press'?'key':operation==='type'?'css':'timeout';
    if(Object.keys(values).length!==1||typeof values[key]!=='string')throw new RuntimeFailure('INVALID_STEP');
    const value=values[key] as string;
    if(operation==='go'){
      const url=URL.parse(value);
      if(!url||!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new RuntimeFailure('INVALID_STEP');
    }else if(operation==='type'){
      if(!/^#[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(value))throw new RuntimeFailure('INVALID_STEP');
    }else if(operation==='press'){
      if(!/^[A-Za-z0-9+_-]{1,128}$/.test(value))throw new RuntimeFailure('INVALID_STEP');
    }else {
      const match=/^([1-9][0-9]{0,4})(ms|s)$/.exec(value);
      if(!match||Number(match[1])*(match[2]==='s'?1000:1)>20000)throw new RuntimeFailure('INVALID_STEP');
    }
    local={[key]:value};
  }else if(args!==undefined)throw new RuntimeFailure('INVALID_STEP');
  return local;
}

/** Deduplicate explicit invocation IDs on this Page, including indeterminate writes. */
export async function evaluateRuntime(ai:Record<string,unknown>,page:Page,decide:Decide,signal:AbortSignal,options:RuntimeOptions={}):Promise<unknown>{
  const {instruction,input}=ai;
  const mode=ai.action;
  const operation=ai.runtimeOperation;
  const local=validateRuntimeOperation(ai);
  if(typeof instruction!=='string'|| !instruction.trim() || instruction.length>2000 ||
      (mode!=='act'&&mode!=='assert'&&mode!=='type'&&mode!=='read'&&mode!=='decide') || (mode==='type'&&typeof input!=='string'))
    throw new RuntimeFailure('INVALID_STEP');
  const id=options.invocationId;
  if(id===undefined) return execute(randomUUID(),mode,instruction,input,page,decide,signal,options,operation,local);
  if(!/^[a-zA-Z0-9_-]{1,128}$/.test(id))throw new RuntimeFailure('INVALID_STEP');
  const fingerprint=createHash('sha256').update(JSON.stringify([mode,instruction,input,operation,local])).digest('hex');
  let ledger=invocations.get(page);
  if(!ledger)invocations.set(page,ledger=new Map());
  const previous=ledger.get(id);
  if(previous){
    if(previous.fingerprint!==fingerprint)throw new RuntimeFailure('NOT_AUTHORIZED');
    return previous.result;
  }
  const result=execute(id,mode,instruction,input,page,decide,signal,options,operation,local);
  ledger.set(id,{fingerprint,result});
  return result;
}

async function execute(invocationId:string,mode:string,instruction:string,input:unknown,page:Page,decide:Decide,stop:AbortSignal,options:RuntimeOptions,operation:unknown,local:Record<string,string>|undefined){
  function checkSource(){
    try {options.checkSource?.();}
    // A driver's own page guard names a moved target itself. Any other refusal means the source changed.
    catch(error){throw new RuntimeFailure(error instanceof Error&&error.message==='RUNTIME_AI_TARGET_CHANGED'?'TARGET_CHANGED':'SOURCE_CHANGED');}
  }
  const clock=options.clock??decisionClock();
  const signal=AbortSignal.any([stop,clock.start(20000)]);
  // Hooks move the deadline, so read it where it is used.
  const deadline=()=>Date.now()+clock.remaining();
  const offBefore=clock.offMs;
  const began=performance.now();
  let aiMs=0,actionMs=0,appMs=0,decisions=0,dispatched=false;
  let controlObservationId:string|undefined,controlValue:boolean|string|undefined;
  let isolated:Awaited<ReturnType<typeof isolatedControlPage>>|undefined;
  let outcome:'passed'|'assertion_failed'|'operational_failure'='operational_failure',skipped=false;
  let deduplicated:true|undefined;
  let reasonCode='RUNTIME_AI_EVIDENCE_UNAVAILABLE';
  try {
    signal.throwIfAborted();
    const url=page.url(),parsed=URL.parse(url);
    if(!parsed || (options.requiredOrigin&&parsed.origin!==options.requiredOrigin) || !['https:','http:'].includes(parsed.protocol)||parsed.username || parsed.password)
      throw new RuntimeFailure('NOT_AUTHORIZED');
    if(operation==='go'&&new URL(local!.url).origin!==parsed.origin)throw new RuntimeFailure('NOT_AUTHORIZED');
    let labels:string[]|undefined;
    if(mode==='decide'){
      const reviewed=aiJson({instruction,...(options.labels!==undefined&&{labels:options.labels})},new Set(options.secrets),65536);
      labels=JSON.parse(reviewed).labels;
      if(labels!==undefined&&!validControlLabels(labels))throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
      try {isolated=await isolatedControlPage(page);page=isolated.page;}
      catch {throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');}
      signal.throwIfAborted();
    }
    if(mode==='decide'&&options.predicate){
      // One read of the page answers a compiled condition. It needs no picture, so animations cannot stop it.
      const observationId=controlObservationId=randomUUID();
      checkSource();
      let value:boolean|string;
      try {
        value=evaluatePage(options.predicate,options.predicate.version===2?await pageFacts(page):await page.evaluateHandle(pageContent).then(async handle=>{
          try {return await handle.evaluate(content=>content);}finally {await handle.dispose();}}),observationId,labels);
      } catch {throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');}
      signal.throwIfAborted();checkSource();
      if(page.url()!==url)throw new RuntimeFailure('TARGET_CHANGED');
      if(options.confirmControl){
        await options.confirmControl(observationId,value,signal);
        signal.throwIfAborted();checkSource();
      }
      outcome='passed';reasonCode='decided';controlValue=value;return value;
    }
    // A page can change in the middle of a picture. A check sent nothing, so it takes another one.
    const still=async()=>{
      for(let left=mode==='assert'?3:0;;left--)
        try{return await capture(page,url,deadline(),signal,options.secrets??[]);}
        catch(error){
          if(!left||page.url()!==url||!(error instanceof RuntimeFailure)||error.message!=='RUNTIME_AI_TARGET_CHANGED')throw error;
          await delay(200,undefined,{signal});
        }
    };
    while(decisions<decisionsPerStep) {
      signal.throwIfAborted();
      const before=await still();
      try {
        signal.throwIfAborted();
        const sample=mode==='assert'?options.sample:undefined;
        const key=sample&&evidenceKey(instruction,before.png,JSON.stringify(before.metadata.elements));
        const sampled=!sample||sample.gate.sampled(sample.vu,sample.iteration);
        if(sample&&key!==undefined&&!sampled){
          // As in the bridge, only compile_majority reuses a verdict for a sampled-out iteration.
          let known=sample.gate.majority?sample.gate.known(key)??await sample.gate.wait(key,clock.remaining(),signal):undefined;
          if(!known){
            // Never a pass: an assertion nobody evaluated is reported as skipped.
            skipped=true;reasonCode='RUNTIME_AI_SAMPLED_OUT';return;
          }
          deduplicated=true;outcome=known.outcome;reasonCode=known.reasonCode;
          if(known.outcome==='assertion_failed')throw new AssertionError({message:reasonCode});
          return;
        }
        const observationId=randomUUID();
        if(mode==='decide')controlObservationId=observationId;
        const {viewport,elements}=before.metadata;
        const evidence={schemaVersion:2,observationId,mode,viewport,elements,pngBase64:before.png.toString('base64'),...(labels&&{labels})};
        checkSource();
        if(options.budget){
          if(!Number.isSafeInteger(options.budget.remaining)||options.budget.remaining<1)
            throw new RuntimeFailure('BUDGET_EXCEEDED');
          options.budget.remaining--;
        }
        decisions++;
        const started=performance.now(),off=clock.offMs;
        const response=await inference(decide,instruction,structuredClone(evidence),signal,mode==='decide')
          .finally(()=>{aiMs+=performance.now()-started-(clock.offMs-off)});
        signal.throwIfAborted();
        checkSource();
        if(mode==='decide'){
          const parsed=controlDecision.safeParse(response);
          if(!parsed.success)throw new RuntimeFailure('DECISION_INVALID');
          if(parsed.data.observationId!==observationId)throw new RuntimeFailure('TARGET_CHANGED');
          const value=parsed.data.value;
          if(labels ? typeof value!=='string'||!labels.includes(value) : typeof value!=='boolean')throw new RuntimeFailure('DECISION_INVALID');
          const fresh=await capture(page,url,deadline(),signal,options.secrets??[]);
          try {
            if(!isDeepStrictEqual(fresh.metadata,before.metadata)||!fresh.png.equals(before.png)||!await before.handle.evaluate(sameTargets,fresh.handle))throw new RuntimeFailure('TARGET_CHANGED');
            signal.throwIfAborted(); checkSource();
            if(options.confirmControl){
              await options.confirmControl(observationId,value,signal);
              signal.throwIfAborted();checkSource();
              const confirmed=await capture(page,url,deadline(),signal,options.secrets??[]);
              try {
                if(!isDeepStrictEqual(confirmed.metadata,before.metadata)||!confirmed.png.equals(before.png)||!await before.handle.evaluate(sameTargets,confirmed.handle))
                  throw new RuntimeFailure('TARGET_CHANGED');
              } finally {await confirmed.handle.dispose().catch(()=>{});}
            }
            signal.throwIfAborted();checkSource();
            outcome='passed'; reasonCode='decided'; controlValue=value; return value;
          } finally {await fresh.handle.dispose().catch(()=>{});}
        }
        const decoded=decision.safeParse(response);
        if(!decoded.success)throw new RuntimeFailure('PROVIDER_UNAVAILABLE');
        const result=decoded.data;
        if(result.observationId!==observationId)throw new RuntimeFailure('TARGET_CHANGED');
        if(operation!==undefined && result.kind==='action' && result.op==='scroll')throw new RuntimeFailure('NOT_AUTHORIZED');
        if(result.kind==='wait'){
          const waiting=performance.now();
          // Loading takes as long as it takes. Ask again when the page changed, or after two seconds.
          do await delay(Math.max(100,result.ms),undefined,{signal});
          while(performance.now()-waiting<2000&&page.url()===url&&await page.evaluate(snapshot,{maskSelector:mask,maxBytes:elementBytes,secrets:options.secrets??[]})
            .then(now=>isDeepStrictEqual(now.metadata,before.metadata),()=>false));
          appMs+=performance.now()-waiting;
          continue;
        }
        // A check may scroll to find its evidence. It may do nothing else to the page.
        if((result.kind==='assertion') !== (mode==='assert') && !(result.kind==='action' && result.op==='scroll'))throw new RuntimeFailure('PROVIDER_UNAVAILABLE');
        if(result.kind==='assertion' && result.outcome==='uncertain')throw new RuntimeFailure('ASSERTION_UNCERTAIN');
        if(result.kind==='action' && result.op==='uncertain')throw new RuntimeFailure('TARGET_UNCERTAIN');
        const fresh=await still();
        try {
          if(!isDeepStrictEqual(fresh.metadata,before.metadata) || !fresh.png.equals(before.png) ||
            !await before.handle.evaluate(sameTargets,fresh.handle)){
            // A check did nothing to the page, so it can look again. The old verdict is never used.
            if(mode==='assert'&&decisions<decisionsPerStep)continue;
            throw new RuntimeFailure('TARGET_CHANGED');
          }
          signal.throwIfAborted();
          checkSource();
          // A stale assertion is an operational failure, regardless of verdict.
          if(result.kind==='assertion'){
            if(result.outcome==='fail'){
              outcome='assertion_failed';
              reasonCode='RUNTIME_AI_ASSERTION_FALSE';
              if(sample)sample.gate.settle(key!,{outcome,reasonCode},sampled);
              throw new AssertionError({message:reasonCode});
            }
            outcome='passed';
            reasonCode='assertion_passed';
            if(sample)sample.gate.settle(key!,{outcome,reasonCode},sampled);
            return;
          }
          if(result.op==='scroll'){
            const release=options.acquire?.();
            try{
              await page.evaluate(top=>scrollBy({top,behavior:'instant'}),Math.min(result.distancePx,viewport.height)*(result.direction==='down'?1:-1));
            }finally{release?.()}
            continue;
          }
          if(operation==='go'){
            const release=options.acquire?.(), start=performance.now();
            try {
              dispatched=true;
              await page.goto(local!.url,{timeout:Math.min(20000,Math.max(1,clock.remaining()))});
              if(new URL(page.url()).origin!==parsed.origin)throw new RuntimeFailure('ACTION_UNCERTAIN');
              signal.throwIfAborted(); outcome='passed'; reasonCode='navigated'; return;
            } finally {actionMs+=performance.now()-start;release?.();}
          }
          const index=elements.findIndex(el=>el.ref===result.targetRef);
          if(index<0 || (mode==='act'&&operation!=='wait'&&operation!=='press'&&!elements[index].clickable) || (operation==='press'&&!elements[index].clickable&&!elements[index].editable) || (mode==='type'&&!elements[index].editable))
            throw new RuntimeFailure('TARGET_CHANGED');
          const target=await before.handle.evaluateHandle((s,i)=>s.targets[i],index);
          try {
            if(page.url()!==url || !await target.evaluate((el,css)=>el.isConnected&&(!css||el.matches(css)),local?.css))throw new RuntimeFailure('TARGET_CHANGED');
            signal.throwIfAborted();
            checkSource();
            const release=options.acquire?.();
            const start=performance.now();
            // Each wait gets what is left of the budget, not a fresh copy of it.
            const timeout=()=>Math.min(options.acquire?2000:20000,Math.max(1,clock.remaining()));
            let value:unknown;
            try {
              if(mode==='read'){
                value=await target.evaluate(el=>el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
                  ? el.value : el instanceof HTMLSelectElement ? el.selectedOptions[0]?.text??'' : el.innerText.trim());
                reasonCode='read';
              }else{
                // Nothing is sent until the target can take input; a failure here was not delivered.
                if(mode==='type')for(const state of ['visible','enabled','editable'] as const)await target.waitForElementState(state,{timeout:timeout()});
                // A wait only needs its target visible, so a disabled target is still valid.
                else if(operation!=='wait'){await target.waitForElementState('enabled',{timeout:timeout()});await target.hover({timeout:timeout(),trial:true});}
                dispatched=true;
                if(mode==='type')await target.fill(input as string,{timeout:timeout()});
                else if(operation==='press')await target.press(local!.key,{timeout:timeout()});
                else if(operation==='wait'){
                  dispatched=false;
                  const match=/^([1-9][0-9]{0,4})(ms|s)$/.exec(local!.timeout)!;
                  await target.waitForElementState('visible',{timeout:Math.min(timeout(),Number(match[1])*(match[2]==='s'?1000:1))});
                }else await target.click({timeout:timeout()});
                if(new URL(page.url()).origin!==parsed.origin)throw new RuntimeFailure('ACTION_UNCERTAIN');
                reasonCode=mode==='type'?'typed':operation==='press'?'pressed':operation==='wait'?'waited':'clicked';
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
    await isolated?.dispose().catch(()=>{});
    clock.stop();
    const driverMs=Math.max(0,performance.now()-began-aiMs-actionMs-appMs-(clock.offMs-offBefore));
    if(skipped)options.sample?.onSkipped?.({invocationId,...sampledOutReceipt});
    else options.onReceipt?.({invocationId,outcome,reasonCode,decisions,...(controlObservationId?{observationId:controlObservationId}:{}),...(controlValue!==undefined?{value:controlValue}:{}),...(deduplicated&&{deduplicated}),aiMs:Math.round(aiMs),actionMs:Math.round(actionMs),
      driverMs:Math.round(driverMs),appMs:Math.round(appMs)});
  }
}
