import type {Frame,FrameLocator,Page} from 'playwright-core';
import {pageImage} from './page-look.js';

/** Ways to find one element of a page. Plain data: it crosses a network unchanged. */
export type Locator={css:string}|{role:string;name:string}|{text:string};
/**
 * The frames from the top page down to a frame: one CSS selector for each, found inside the one around it.
 * Nothing (an absent field) is the top page. A locator is always meant inside the frame of its element.
 */
export type FramePath=string[];
export interface SnapshotElement {
  /** `role: 'text'` is visible text outside controls (a paragraph, a table cell, a message). It has locators like any element. */
  idx:number;role:string;visible:boolean;text:string;
  element:{tag:string;attributes:Record<string,string>;accessibleName:string;textContent:string;locators:Locator[];
    /** The labels of a list's options, for a `select`. */
    options?:string[]};
  frame?:FramePath;
}
export interface PageSnapshot {
  url:string;title:string;truncated:boolean;elements:SnapshotElement[];
  /** Every frame of the page, at any depth. An element is read from a frame whose origin the compile may use. */
  frames?:{url:string;name:string;frame?:FramePath}[];
  /** Only when it was asked for: what the window shows, as PNG or JPEG in base64. The page covers its fields and every secret first. */
  screenshot?:string;
}
export type StepOutcome={ok:true;value?:unknown}|{ok:false;error:string};
/** What the compiler needs of a page. Every message is JSON, so the page can be a remote browser or the Chrome of a customer. */
export interface PageSession {
  snapshot(options?:{screenshot?:boolean}):Promise<PageSnapshot>;
  execute(step:Record<string,unknown>,options:{timeoutMs:number}):Promise<StepOutcome>;
  /** How many elements each locator finds, inside `frame` (the top page when absent). */
  count(locators:Locator[],frame?:FramePath):Promise<number[]>;
  findText(text:string):Promise<Locator[]>;
  /** For a page behind a slow or lossy way, such as the Chrome of a customer: how long one read may take, and how much longer than its own time a step may. */
  limits?:{callMs?:number;stepExtraMs?:number};
}

const MAX_ELEMENTS=500;
/** Attribute values never leave the page for fields: they could hold what a person typed. */
const HIDDEN_ATTRIBUTES=new Set(['value']);

const find=(base:Page|FrameLocator,locator:Locator)=>'css' in locator?base.locator('css='+locator.css)
  :'role' in locator?base.getByRole(locator.role as Parameters<Page['getByRole']>[0],{name:locator.name,exact:true})
  :base.getByText(locator.text,{exact:true});
const inFrame=(page:Page,frame?:FramePath)=>(frame??[]).reduce((around:Page|FrameLocator,css)=>around.frameLocator('css='+css),page);

/** Runs in one frame of the page, so it stands alone. Controls first, then the visible text around them. */
function readFrame({max,hidden}:{max:number;hidden:string[]}){
  const norm=(text:string|null|undefined)=>(text??'').replace(/\s+/g,' ').trim();
  const quote=(text:string)=>'"'+text.replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';
  const roleOf=(node:Element)=>node.getAttribute('role')||({A:'link',BUTTON:'button',SELECT:'combobox',TEXTAREA:'textbox',H1:'heading',H2:'heading',H3:'heading',SUMMARY:'button',
    INPUT:{checkbox:'checkbox',radio:'radio',submit:'button',button:'button'}[(node as HTMLInputElement).type]??'textbox',IFRAME:'frame',FRAME:'frame'} as Record<string,string>)[node.tagName]||'generic';
  const shown=(node:Element)=>{const box=node.getBoundingClientRect(),style=getComputedStyle(node);return box.width>0&&box.height>0&&style.visibility!=='hidden'&&style.display!=='none';};
  const path=(node:Element)=>{
    const parts:string[]=[];
    for(let at:Element|null=node;at&&at!==document.documentElement;at=at.parentElement){
      if(at.id&&document.querySelectorAll('#'+CSS.escape(at.id)).length===1){parts.unshift('#'+CSS.escape(at.id));break;}
      let index=1;
      for(let before=at.previousElementSibling;before;before=before.previousElementSibling)if(before.localName===at.localName)index++;
      parts.unshift(at.localName+':nth-of-type('+index+')');
    }
    return parts.join(' > ');
  };
  /** The ways to find one element, in the order that a live compile tries them: id and name, the role and name of a button or link, then the rest. */
  const locatorsOf=(node:Element,role:string,name:string,text:string)=>{
    const tag=node.localName,first:unknown[]=[],later:unknown[]=[];
    if(node.id)first.push({css:'#'+CSS.escape(node.id)});
    for(const attribute of ['name','aria-label','placeholder','for','title','href']){
      const value=node.getAttribute(attribute);
      if(value&&value.length<=80&&!(attribute==='href'&&/[?#]/.test(value)))(attribute==='name'?first:later).push({css:tag+'['+attribute+'='+quote(value)+']'});
    }
    later.push({css:text&&text.length<=60?tag+':text-is('+quote(text)+')':tag});
    return [...first,...(role==='button'||role==='link')&&name?[{role,name}]:[],...later,{css:path(node)}];
  };
  // The words of the first label of a field, without the field or the options inside it.
  const labelText=(node:Element)=>{
    const label=(node as HTMLInputElement).labels?.[0]?.cloneNode(true) as Element|undefined;
    label?.querySelectorAll('select,input,textarea').forEach(inner=>inner.remove());
    return norm(label?.textContent);
  };
  const labelledBy=(node:Element)=>norm((node.getAttribute('aria-labelledby')??'').split(/\s+/).filter(Boolean).map(id=>document.getElementById(id)?.textContent??'').join(' '));
  const nodes=[...document.querySelectorAll('a[href],button,input,select,textarea,summary,[role],[onclick],h1,h2,h3,iframe,frame')];
  const rows=nodes.slice(0,max).map(node=>{
    const textContent=norm(node.textContent).slice(0,200);
    const accessibleName=norm(labelledBy(node)||node.getAttribute('aria-label')||labelText(node)||textContent||node.getAttribute('placeholder')||(/^i?frame$/i.test(node.tagName)?node.getAttribute('title')||node.getAttribute('name')||node.id:'')).slice(0,200);
    const attributes:Record<string,string>={};
    for(const a of node.attributes)if(!hidden.includes(a.name))attributes[a.name]=a.value.slice(0,200);
    const role=roleOf(node);
    const options=node instanceof HTMLSelectElement?[...node.options].slice(0,100).map(option=>norm(option.label).slice(0,60)):undefined;
    return {role,visible:shown(node),text:textContent,element:{tag:node.tagName.toLowerCase(),attributes,accessibleName,textContent,
      locators:locatorsOf(node,role,accessibleName,textContent).slice(0,10),...(options&&{options})}};
  });
  // Visible text that no control holds. What a person typed (fields, editable text) never leaves.
  const skip='script,style,noscript,template,textarea,input,select,button,a,summary,[contenteditable]:not([contenteditable=false i]),label,[data-runtime-ai-redact],h1,h2,h3,[role]';
  const texts:typeof rows=[];
  for(const node of document.body?.querySelectorAll('*')??[]){
    if(texts.length+rows.length>=max)break;
    if(node.closest(skip)||!shown(node))continue;
    if(norm([...node.childNodes].filter(child=>child.nodeType===3).map(child=>child.nodeValue).join(' ')).length<2)continue;
    const text=norm(node.textContent).slice(0,200);
    texts.push({role:'text',visible:true,text,element:{tag:node.localName,attributes:{},accessibleName:text,textContent:text,locators:locatorsOf(node,'text','',norm(node.textContent)).slice(0,10)}});
  }
  return {rows:[...rows,...texts],truncated:nodes.length>max||texts.length+rows.length>=max};
}
/** A selector that names a frame element inside the document around it. */
function nameFrame(node:Element){
  const same=(css:string)=>document.querySelectorAll(css).length===1;
  if(node.id&&same('#'+CSS.escape(node.id)))return '#'+CSS.escape(node.id);
  const name=node.getAttribute('name'),byName=name?node.localName+'[name="'+name.replace(/["\\]/g,'\\$&')+'"]':'';
  if(byName&&same(byName))return byName;
  const parts:string[]=[];
  for(let at:Element|null=node;at&&at!==document.documentElement;at=at.parentElement){
    let index=1;
    for(let before=at.previousElementSibling;before;before=before.previousElementSibling)if(before.localName===at.localName)index++;
    parts.unshift(at.localName+':nth-of-type('+index+')');
  }
  return parts.join(' > ');
}

/** A page session over an open Playwright page. `run` executes one compiled browser step. */
export function playwrightPageSession(page:Page,run:(step:Record<string,unknown>)=>Promise<unknown>):PageSession {
  async function pathOf(frame:Frame):Promise<FramePath|undefined>{
    const path:string[]=[];
    for(let at=frame;at!==page.mainFrame();){
      const owner=await at.frameElement().catch(()=>undefined),around=at.parentFrame();
      if(!owner||!around)return;
      path.unshift(await owner.evaluate(nameFrame));
      await owner.dispose();
      at=around;
    }
    return path;
  }
  return {
    async snapshot(options){
      const elements:SnapshotElement[]=[],frames:NonNullable<PageSnapshot['frames']>=[];
      let truncated=false;
      for(const frame of page.frames()){
        const path=frame===page.mainFrame()?[]:await pathOf(frame);
        if(!path)continue;
        if(path.length)frames.push({url:frame.url(),name:frame.name(),frame:path});
        const found=await frame.evaluate(readFrame,{max:MAX_ELEMENTS,hidden:[...HIDDEN_ATTRIBUTES]}).catch(()=>undefined);
        if(!found)continue;
        truncated||=found.truncated;
        for(const row of found.rows)elements.push({idx:elements.length,...(row as Omit<SnapshotElement,'idx'>),...(path.length&&{frame:path})});
      }
      return {url:page.url(),title:await page.title(),truncated:truncated||elements.length>MAX_ELEMENTS,elements:elements.slice(0,MAX_ELEMENTS),frames:frames.slice(0,50),
        ...(options?.screenshot&&{screenshot:(await pageImage(page,[],{signal:AbortSignal.timeout(SESSION_LIMITS.callMs)})).png.toString('base64')})};
    },
    async execute(step,{timeoutMs}){
      let timer:NodeJS.Timeout|undefined;
      try{
        const value=await Promise.race([run(step),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('step timed out after '+timeoutMs+' ms')),timeoutMs);})]);
        return value===undefined?{ok:true}:{ok:true,value};
      }catch(error){return {ok:false,error:(error as Error).message};}
      finally{clearTimeout(timer);}
    },
    count:(locators,frame)=>Promise.all(locators.map(locator=>find(inFrame(page,frame),locator).count().catch(()=>0))),
    async findText(text){
      const total=await find(page,{text}).count().catch(()=>0);
      return total?[{text}]:[];
    },
  };
}

/** What the compiler accepts of a page that answers by messages. Everything that comes back is untrusted. */
export const SESSION_LIMITS={elements:500,text:200,options:100,option:60,answerBytes:2*1024*1024,callMs:10_000};
const SHORT=2048;

export class SessionError extends Error{}
const bad=(what:string,why:string)=>new SessionError('The page gave a wrong answer to '+what+': '+why);
const clip=(value:unknown,what:string,max=SESSION_LIMITS.text)=>{
  if(typeof value!=='string')throw bad(what,'a text was expected');
  return value.length>max?value.slice(0,max):value;
};
const plain=(value:unknown,what:string):Record<string,unknown>=>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw bad(what,'an object was expected');
  return value as Record<string,unknown>;
};
function locatorOf(value:unknown,what:string):Locator{
  const item=plain(value,what);
  if(typeof item.css==='string')return {css:clip(item.css,what,SHORT)};
  if(typeof item.role==='string')return {role:clip(item.role,what),name:clip(item.name,what)};
  if(typeof item.text==='string')return {text:clip(item.text,what)};
  throw bad(what,'a locator was expected');
}
/** A list of at most eight CSS selectors, or nothing. */
function framePath(value:unknown,what:string):FramePath|undefined{
  if(value===undefined)return;
  if(!Array.isArray(value)||!value.length||value.length>8)throw bad(what,'a frame is a list of one to eight selectors');
  return value.map(css=>clip(css,what,SHORT));
}
function snapshotOf(raw:unknown):PageSnapshot{
  const snap=plain(raw,'snapshot');
  if(!Array.isArray(snap.elements))throw bad('snapshot','elements are missing');
  const elements=snap.elements.slice(0,SESSION_LIMITS.elements).map((row,at):SnapshotElement=>{
    const item=plain(row,'snapshot'),inner=plain(item.element,'snapshot');
    if(typeof item.visible!=='boolean')throw bad('snapshot','visible is not true or false');
    const attributes:Record<string,string>={};
    for(const [name,value] of Object.entries(plain(inner.attributes,'snapshot'))){
      // A field value never goes on, whatever the page says.
      if(typeof value==='string'&&!HIDDEN_ATTRIBUTES.has(name))attributes[clip(name,'snapshot')]=clip(value,'snapshot');
    }
    if(!Array.isArray(inner.locators))throw bad('snapshot','locators are missing');
    if(inner.options!==undefined&&!Array.isArray(inner.options))throw bad('snapshot','options are not a list');
    const frame=framePath(item.frame,'snapshot');
    return {idx:Number.isInteger(item.idx)?item.idx as number:at,role:clip(item.role,'snapshot'),visible:item.visible,text:clip(item.text,'snapshot'),
      element:{tag:clip(inner.tag,'snapshot'),attributes,accessibleName:clip(inner.accessibleName,'snapshot'),textContent:clip(inner.textContent,'snapshot'),
        locators:inner.locators.slice(0,10).map(locator=>locatorOf(locator,'snapshot')),
        ...(inner.options&&{options:inner.options.slice(0,SESSION_LIMITS.options).map(option=>clip(option,'snapshot',SESSION_LIMITS.option))})},
      ...(frame&&{frame})};
  });
  const frames=Array.isArray(snap.frames)?snap.frames.slice(0,50).map(frame=>{
    const row=plain(frame,'snapshot'),path=framePath(row.frame,'snapshot');
    return {url:clip(row.url,'snapshot',SHORT),name:clip(row.name,'snapshot'),...(path&&{frame:path})};
  }):undefined;
  if(snap.screenshot!==undefined&&(typeof snap.screenshot!=='string'||!/^(?:iVBORw0KGgo|\/9j\/)[A-Za-z0-9+/]+={0,2}$/.test(snap.screenshot)))throw bad('snapshot','the screenshot is not a PNG or JPEG in base64');
  return {url:clip(snap.url,'snapshot',SHORT),title:clip(snap.title,'snapshot'),truncated:snap.truncated===true||snap.elements.length>SESSION_LIMITS.elements,elements,
    ...(frames&&{frames}),...(typeof snap.screenshot==='string'&&{screenshot:snap.screenshot})};
}

/**
 * The same page session, with the limits of the compiler: each call ends within `callMs` (a step within its own timeout),
 * an answer is at most 2 MB, has the shape of its type, and its texts are cut. A lost page, a late answer and a wrong
 * shape end the call with a clear error. A late answer that comes after the end is dropped.
 */
export function checkedSession(session:PageSession,signal?:AbortSignal):PageSession{
  const {callMs=SESSION_LIMITS.callMs,stepExtraMs=1000}=session.limits??{};
  async function call<T>(what:string,ms:number,work:()=>Promise<unknown>,check:(raw:unknown)=>T):Promise<T>{
    signal?.throwIfAborted();
    let timer:NodeJS.Timeout|undefined,stop:(()=>void)|undefined;
    const ending=new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(new SessionError('The page did not answer '+what+' within '+ms+' ms')),ms);
      if(signal){stop=()=>reject(signal.reason);signal.addEventListener('abort',stop,{once:true});}
    });
    ending.catch(()=>{});
    let raw:unknown;
    try{raw=await Promise.race([Promise.resolve().then(work),ending]);}
    catch(error){
      if(error instanceof SessionError||signal?.aborted)throw error;
      throw new SessionError('The page is not available for '+what+': '+((error as Error)?.message??String(error)).slice(0,300));
    }finally{clearTimeout(timer);if(stop)signal!.removeEventListener('abort',stop);}
    let size:number;
    try{size=JSON.stringify(raw)?.length??0;}catch{throw bad(what,'the answer is not JSON');}
    if(size>SESSION_LIMITS.answerBytes)throw bad(what,'the answer is larger than '+SESSION_LIMITS.answerBytes+' bytes');
    return check(raw);
  }
  return {
    snapshot:options=>call('the snapshot',callMs,()=>session.snapshot(options),snapshotOf),
    execute:(step,{timeoutMs})=>call('a step',Math.max(timeoutMs,1)+stepExtraMs,()=>session.execute(step,{timeoutMs}),raw=>{
      const out=plain(raw,'a step');
      if(out.ok===true)return out.value===undefined?{ok:true}:{ok:true,value:out.value};
      if(out.ok===false&&typeof out.error==='string')return {ok:false,error:out.error.slice(0,1000)};
      throw bad('a step','ok is not true or false');
    }),
    count:(locators,frame)=>call('a count',callMs,()=>session.count(locators,frame),raw=>{
      if(!Array.isArray(raw)||raw.length!==locators.length||raw.some(n=>!Number.isInteger(n)||n<0||n>1e6))throw bad('a count','one whole number for each locator was expected');
      return raw as number[];
    }),
    findText:text=>call('a search',callMs,()=>session.findText(text),raw=>{
      if(!Array.isArray(raw))throw bad('a search','a list was expected');
      return raw.slice(0,20).map(locator=>locatorOf(locator,'a search'));
    }),
  };
}
