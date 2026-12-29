import {randomUUID} from 'node:crypto';
import {lstat} from 'node:fs/promises';
import {outputExists,publish,startURL} from './starter.js';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {convertHarToSteps} from '../converters/record-har.js';
import {convertOpenapiExampleToSteps} from '../converters/record-openapi.js';
import {convertSessionToSteps,literal,literalSelector,recorded,target} from '../converters/record-session.js';
import {parseArgs} from '../cli-options.js';
import type {Frame,Page} from 'playwright-core';
import {stringify} from 'yaml';
import {z} from 'zod';
import {launchBrowser,downloadName,journeyWindows} from './browser.js';
import {miniperf} from '../command.js';

const help = `miniperf record --from session FILE --output FILE
  Import saved recorded events ({url, events[]}, optional intent per event) as the steps a live recording saves.
miniperf record --from openapi FILE --example NAME --output FILE
  Import the one OpenAPI 3.x operation that has an example called NAME as a request step with its intent.
miniperf record --from har FILE --output FILE
  Import a HAR 1.2 capture as request steps. Writes OUTPUT's recordedResponses block and
  a sibling NAME.recordedResponses.json manifest. Credentials and cookies are never kept.
miniperf record URL --output FILE [--browser NAME] [--executable PATH]
  Record clicks, right clicks, typing, Enter, keys and shortcuts the page takes, selections, sliders, drag and drop,
  pointer drags, file picks, confirm and prompt answers, new tabs and downloads in
  open shadow roots and same-origin frames. Closed shadow roots prevent saving.
  Interactions in cross-origin frames prevent saving unless --frame-origin ORIGIN
  names the one child origin you trust. It is saved as browser.frameOrigin.
  Answer confirm and prompt dialogs in the browser. A picked file is saved as a
  secret reference: store its path before replay. A pointer drag keeps its two
  ends, or every point of a curved stroke on a canvas or SVG. Editable content is
  saved as plain lines. Formatted text there, and a native drag cancelled over a
  drop target, cannot be recorded. The terminal says so as soon as one happens.
  Add those steps by hand.
  Keep credentials out of the URL. Ordinary field values are saved in the project.
  Use --private to replace all typed values with named secret references.
  Private frame inputs pin the origin and require a journey-project 1.18.0 reader.
  Press Enter or Ctrl+C in the terminal, or close the tab, to save.`;

// Runs in the page, so it must stay self-contained. Playwright locators pierce open
// shadow roots: check uniqueness the same way and scope each root with its host.
function describe(element:Element):{testId:string}|{css:string}|null {
  function count(scope:Document|Element,css:string) {
    const roots:(Document|Element|ShadowRoot)[]=[scope];
    if ('shadowRoot' in scope && scope.shadowRoot) roots.push(scope.shadowRoot);
    let total=0;
    for (let i=0;i<roots.length;i++) {
      total+=roots[i].querySelectorAll(css).length;
      for (const node of Array.from(roots[i].querySelectorAll('*'))) if (node.shadowRoot) roots.push(node.shadowRoot);
    }
    return total;
  }
  const parts:string[]=[];
  for (let target=element;;) {
    // An owner belongs to the parent realm, where instanceof does not match.
    const root=target.getRootNode() as Node&{host?:Element;mode?:string};
    if (root.host && root.mode!=='open') return null;
    const testId=target===element ? element.getAttribute('data-testid') : null;
    if (testId && count(element.ownerDocument,'[data-testid='+CSS.escape(testId)+']')===1) return {testId};
    const scope=root.host ?? target.ownerDocument;
    const chain:string[]=[];
    for (let node:Element|null=target;node;node=node.parentElement) {
      const tag=node.localName;
      const name=node.getAttribute('name');
      const preferred=node.id?'#'+CSS.escape(node.id):name?tag+'[name='+CSS.escape(name)+']':null;
      if (preferred && count(scope,preferred)===1) {
        chain.unshift(preferred);
        break;
      }
      const siblings=Array.from(node.parentNode?.children??[]).filter(s=>s.localName===tag);
      chain.unshift(siblings.length>1?tag+':nth-of-type('+(siblings.indexOf(node)+1)+')':tag);
      if (count(scope,chain.join(' > '))===1) break;
    }
    parts.unshift(chain.join(' > '));
    if (!root.host) return {css:parts.join(' >> ')};
    target=root.host;
  }
}

function install({binding,privateValues,frameOrigin}:{binding:string;privateValues:boolean;frameOrigin?:string},
  select:typeof describe) {
  type Bindings=Record<string,(event:unknown)=>Promise<void>>;
  // WebKit keeps the window of an opened tab from its blank page, so this can run twice on it.
  const installed=window as unknown as Record<string,boolean>;
  if (installed[binding+'_installed']) return;
  installed[binding+'_installed']=true;
  const documentId=crypto.getRandomValues(new Uint32Array(4)).join('-');
  // A closed root hides the real target. Remember its host so the event is refused.
  const closed=new WeakSet<Element>();
  const attach=Element.prototype.attachShadow;
  Element.prototype.attachShadow=function(init) {
    const root=attach.call(this,init);
    if (root.mode==='closed') closed.add(this);
    return root;
  };
  const send=(value:unknown)=>(window as unknown as Bindings)[binding](value);
  // A key the page may take, until its keydown has been handled.
  let held:{event:KeyboardEvent;target:ReturnType<typeof describe>;key:string}|undefined;
  // Later input can run before the timer, so every step settles the held key first to keep the order.
  function settle() {
    if (!held) return;
    const {event,target,key}=held;
    if (event.eventPhase && !event.defaultPrevented) return;
    held=undefined;
    if (event.defaultPrevented) void emit({kind:'press',target,key});
  }
  function emit(event:{kind:string;target:ReturnType<typeof describe>}&Record<string,unknown>) {
    settle();
    if (!event.target) return send('shadow');
    // Capture owners synchronously, before a click can remove or navigate a frame.
    // An inaccessible ancestor gets no payload.
    const path=[];
    let current:Window=window;
    while(current!==current.top) {
      const owner=current.frameElement;
      // Only the explicitly bound origin may send input. The recorder resolves its owners.
      if (!owner) return send(window.origin===frameOrigin ? {documentId,event} : 'frame');
      const selected=select(owner);
      if (!selected) return send('shadow');
      path.unshift(selected);
      current=current.parent;
    }
    return (current as unknown as Bindings)[binding]({path,documentId,event});
  }
  // Text of an editable element made only of text, div lines and line breaks.
  const lines=(node:Node):string=>Array.from(node.childNodes,child=>
    child.nodeType===3 ? child.textContent??'' :
    child.nodeName==='BR' ? (child.nextSibling?'\n':'') :
    (child.previousSibling?'\n':'')+lines(child)).join('');
  const textField=(element:Element)=>element instanceof HTMLElement && element.isContentEditable || element.matches(
    'textarea,input:not([type=button],[type=submit],[type=reset],[type=image],[type=color],[type=checkbox],[type=radio])');
  // The source of a native drag, and whether that drag was recorded as dropped.
  let dragged:{element:Element;source:ReturnType<typeof describe>;x:number;y:number;left:number;top:number}|undefined, dropped=false;
  // The last element a native drag moved over, named before a list reorders under it.
  let over:{element:Element;target:ReturnType<typeof describe>;left:number;top:number;event:DragEvent}|undefined;
  // Sortable lists, sliders and canvases drag with pointer events and never fire drop.
  let press:{x:number;y:number;element:Element;selection:string;selects:boolean;moved:boolean;
    source:ReturnType<typeof describe>;left:number;top:number;points:[number,number][];
    surface?:{element:Element;target:ReturnType<typeof describe>;left:number;top:number}}|undefined;
  // The click that ends a recorded pointer drag is produced again by replaying the drag.
  let draggedClick=false;
  const offset=(x:number,y:number,box:{left:number;top:number})=>({x:Math.round(x-box.left),y:Math.round(y-box.top)});
  const selection=()=>{const s=getSelection();return s?.toString() ? s.anchorOffset+':'+s.focusOffset+':'+s.toString() : '';};
  function pointer(event:Event) {
    const element=event.composedPath()[0];
    if (!event.isTrusted || !(event instanceof PointerEvent) || !event.isPrimary || !(element instanceof Element)) return;
    // A library that captures the pointer is dragging, whatever got selected.
    if (event.type==='gotpointercapture') {if (press) press.selects=false;return;}
    if (event.type==='pointerdown') {
      dragged=undefined;
      draggedClick=false;
      // Dragging a scrollbar only scrolls, and replay scrolls to each target itself.
      const scrollbar=element.clientWidth>0 && (event.offsetX>=element.clientWidth || event.offsetY>=element.clientHeight);
      if (event.button!==0 || scrollbar) {press=undefined;return;}
      const box=element.getBoundingClientRect();
      // Name the source now: a sortable list reorders while the pointer moves.
      press={x:event.clientX,y:event.clientY,element,selection:selection(),
        selects:['auto','text'].includes(getComputedStyle(element).cursor),moved:false,
        source:select(element),left:box.left,top:box.top,points:[]};
      const surface=element.closest('canvas,svg');
      if (surface) {
        const {left,top}=surface.getBoundingClientRect();
        press.surface={element:surface,target:select(surface),left,top};
      }
      return;
    }
    if (!press) return;
    press.moved||=Math.hypot(event.clientX-press.x,event.clientY-press.y)>5;
    if (event.type==='pointermove') {
      if (press.moved && press.points.length<2000) press.points.push([event.clientX,event.clientY]);
      return;
    }
    // Selecting text changes nothing. A browser drag cancels the pointer and reports drop or dragend.
    const now=selection();
    if (event.type==='pointerup' && press.moved && !textField(press.element) &&
      !(press.selects && now && now!==press.selection)) release(event.clientX,event.clientY,press);
    press=undefined;
  }
  function release(x:number,y:number,from:NonNullable<typeof press>) {
    const dx=x-from.x, dy=y-from.y, length=Math.hypot(dx,dy)||1;
    // A straight replay would silently change a curved drawing, so keep every point of it.
    const surface=from.surface;
    if (surface && from.points.some(([px,py])=>Math.abs(dy*(px-from.x)-dx*(py-from.y))/length>8)) {
      if (from.points.length>=2000) {void send('stroke');return;}
      draggedClick=true;
      void emit({kind:'drag',source:surface.target,target:surface.target,
        points:[[from.x,from.y],...from.points,[x,y]]
          .filter(([px,py],i,all)=>i===0 || px!==all[i-1][0] || py!==all[i-1][1])
          .map(([px,py])=>offset(px,py,surface))});
      if (!surface.target) void send('shadow');
      return;
    }
    const root=from.element.getRootNode() as Document|ShadowRoot;
    const box=from.element.getBoundingClientRect();
    // An element that follows the pointer is not where it was dropped.
    const follows=Math.abs(box.left-from.left)>1 || Math.abs(box.top-from.top)>1;
    const target=root.elementsFromPoint(x,y).find(hit=>!follows || !from.element.contains(hit));
    if (!target) {void send('drop');return;}
    draggedClick=true;
    void emit({kind:'drag',source:from.source,target:select(target),
      sourcePosition:offset(from.x,from.y,from),targetPosition:offset(x,y,target.getBoundingClientRect())});
    if (!from.source) void send('shadow');
  }
  for (const kind of ['confirm','prompt'] as const) {
    const ask=window[kind] as (...args:unknown[])=>unknown;
    Object.assign(window,{[kind]:(...args:unknown[])=>{
      const answer=ask.apply(window,args);
      const accepted=kind==='confirm' ? answer===true : typeof answer==='string';
      const text=typeof answer==='string' ? answer : undefined;
      const hidden=privateValues || /password|passcode|token|secret|api.?key|\bpin\b|one.time|otp/i.test(String(args[0]));
      void emit({kind:'dialog',target:{css:'html'},mode:accepted?'accept':'dismiss',
        ...(text===undefined?{}:hidden?{secret:'PRIVATE_INPUT'}:{value:text})});
      return answer;
    }});
  }
  // An input that is not on the page reports nothing the recorder can name.
  const openPicker=HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click=function() {
    // Its change event never reaches the window, so listen on the input itself.
    if (this.type==='file' && !this.isConnected) this.addEventListener('change',event=>{
      if (event.isTrusted) void emit({kind:'upload',target:{css:'html'},count:this.files?.length??0,chooser:true});
    },{once:true});
    openPicker.call(this);
  };
  // A page that closes its own window does so again on replay.
  const close=window.close;
  window.close=()=>{void send('closing');close.call(window);};
  function sensitive(element:Element) {
    const hints=['type','name','id','autocomplete','placeholder','aria-label','data-testid'].map(attr=>element.getAttribute(attr)).join(' ');
    return privateValues || /password|passwd|passcode|pwd|token|secret|api.?key|credit|card|cc-|cvv|cvc|pin\b|one.time|otp|ssn|authorization/i.test(hints);
  }
  // Enter in an input always counts, because it can submit the form. Otherwise a named key, such as an arrow
  // or Escape, or a Control, Alt or Meta shortcut counts only when the page takes it: else its effect is recorded.
  function shortcut(event:KeyboardEvent,element:Element,editable:boolean) {
    const enter=event.key==='Enter', input=element instanceof HTMLInputElement;
    if (['Control','Alt','Shift','Meta','AltGraph'].includes(event.key) || event.getModifierState('AltGraph')) return;
    if (event.key.length===1 && !event.ctrlKey && !event.altKey && !event.metaKey) return;
    while (editable && element.parentElement?.isContentEditable) element=element.parentElement;
    const key=[event.ctrlKey&&'Control',event.altKey&&'Alt',event.shiftKey&&'Shift',event.metaKey&&'Meta',event.key===' '?'Space':event.key]
      .filter(Boolean).join('+');
    const target=select(element);
    // Escape closes a modal dialog or an open popover by browser default, with nothing for the page to take.
    const closes=event.key==='Escape' && (element.getRootNode() as Document|ShadowRoot).querySelector('dialog:modal,:popover-open');
    if (enter && input || closes) return void emit({kind:'press',target,key});
    settle();
    held={event,target,key};
    setTimeout(settle);
  }
  function capture(event:Event) {
    const origin=event.composedPath()[0];
    if (!event.isTrusted || !(origin instanceof Element)) return;
    let element=origin;
    if (closed.has(element)) {
      if (event.type!=='change') void send('shadow');
      return;
    }
    // Saving without these would silently replay a different journey.
    let editable=!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
      element instanceof HTMLElement && element.isContentEditable;
    if (event instanceof KeyboardEvent && !event.isComposing) shortcut(event,element,editable);
    if (event.type==='dragstart') {
      // Dragged text and files from outside the page have no element to replay from.
      const box=element.getBoundingClientRect(), {clientX:x=0,clientY:y=0}=event as DragEvent;
      dragged=element.matches('[draggable=true],a[href],img') ?
        {element,source:select(element),x,y,left:box.left,top:box.top} : undefined;
      over=undefined;
      dropped=false;
      return;
    }
    if (event.type==='dragenter' || event.type==='dragover') {
      // The source itself can move under the pointer. That is not where it is heading.
      if (!dragged || dragged.element.contains(element)) return;
      if (over?.element!==element) {
        const {left,top}=element.getBoundingClientRect();
        over={element,target:select(element),left,top,event:event as DragEvent};
      } else over.event=event as DragEvent;
      return;
    }
    if (event.type==='drop') {
      if (!dragged) {void send('drop');return;}
      dropped=true;
      void emit({kind:'drag',source:dragged.source,target:select(element)});
      if (!dragged.source) void send('shadow');
      dragged=undefined;
      return;
    }
    // A custom list can reorder while dragging and never take a drop.
    if (event.type==='dragend') {
      if (!dropped && element.closest('[draggable=true]')) {
        // Replay repeats a drag nothing accepted. One cancelled over a drop target would drop on replay.
        if (dragged?.source && over && !over.event.defaultPrevented) {
          void emit({kind:'drag',source:dragged.source,target:over.target,
            sourcePosition:offset(dragged.x,dragged.y,dragged),targetPosition:offset(over.event.clientX,over.event.clientY,over)});
          if (!over.target) void send('shadow');
        } else void send('drop');
      }
      dragged=undefined;
      dropped=false;
      return;
    }
    if ((event.type==='input' || event.type==='change') && element instanceof HTMLInputElement && element.type==='file') {
      // Browsers hide local paths, so only the number of files is known.
      if (event.type==='change') void emit({kind:'upload',target:select(element),count:element.files?.length??0});
      return;
    }
    // Replay fills plain text, so markup or a newline would be lost.
    if (editable && event.type==='input') {
      while (element.parentElement?.isContentEditable) element=element.parentElement;
      // Plain lines are the only structure fill reproduces.
      if (Array.from(element.querySelectorAll('*')).some(node=>node.localName!=='br' &&
        (node.localName!=='div' || node.attributes.length>0))) {void send('editable');return;}
      const hidden=sensitive(element);
      void emit({kind:'editContent',target:select(element),
        ...(hidden?{secret:'PRIVATE_INPUT'}:{value:lines(element)})});
      return;
    }
    if (event.type==='click' || event.type==='dblclick' || event.type==='contextmenu') {
      if (event.type==='click' && draggedClick) {draggedClick=false;return;}
      const clickable='button,a,[role=button],[role=link],input,textarea,select,label';
      element=event.composedPath().find((node):node is Element=>node instanceof Element && node.matches(clickable))??element;
      // A label with a control is recorded as the click it forwards to that control.
      if (element instanceof HTMLLabelElement ? element.control :
        element.matches('textarea,select,option,input:not([type=button],[type=submit],[type=checkbox],[type=radio],[type=reset],[type=image])')) return;
      void emit({kind:event.type==='click'?'click':event.type==='dblclick'?'doubleClick':'contextClick',target:select(element)});
    } else if (element instanceof HTMLSelectElement) {
      // change does not leave a shadow root, input does.
      if(event.type===(element.getRootNode() instanceof ShadowRoot?'input':'change'))
        void emit({kind:'select',target:select(element),...(element.multiple ?
          {values:Array.from(element.selectedOptions,option=>option.value)} : {value:element.value})});
    } else if (event.type==='input' && (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
      if (element.matches('input[type=checkbox],input[type=radio]')) return;
      // Do not transport sensitive values across the browser binding.
      void emit({kind:'type',target:select(element),...(sensitive(element)?{secret:element.type==='password'?'PASSWORD':'PRIVATE_INPUT'}:{value:element.value})});
    }
  }
  for(const name of ['click','dblclick','contextmenu','dragstart','drop','dragenter','dragover','dragend','keydown','input','change']) window.addEventListener(name,capture,true);
  for(const name of ['pointerdown','pointermove','pointerup','pointercancel','gotpointercapture']) window.addEventListener(name,pointer,true);
}

const text=z.string().min(1).max(2048);
const outgoing=z.strictObject({path:z.array(target).max(64),documentId:text,event:recorded});
const bound=z.strictObject({documentId:text,event:recorded});
const unsupportedFrame='Recording requires same-origin frames. Retry without interacting with the unsupported frame, or trust one child origin with --frame-origin.';
const refused=new Map(Object.entries({
  shadow:'Recording cannot follow closed shadow roots. Retry without interacting inside them.',
  drop:'drags that are cancelled or not dropped on an element',stroke:'curved strokes of more than 2000 pointer moves',
  editable:'formatted text in editable content'
}).map(([key,value])=>[key,key==='shadow' ? value :
  'Recording cannot save '+value+' yet. Retry without them and add those steps by hand.']));

function childOrigin(value:string) {
  if (!/^https?:/.test(value) || URL.parse(value)?.origin!==value)
    throw Error('Use a bare HTTP(S) origin such as https://pay.example.com for --frame-origin');
  return value;
}
export async function recordPage(page:Page,url:string,privateValues=false,browser='chrome',trusted?:string) {
  const start=startURL(url);
  if (trusted!==undefined) childOrigin(trusted);
  const binding='__record_'+randomUUID().replaceAll('-','');
  const steps:Record<string,unknown>[]=[{go:literal(start)}];
  const secrets:string[]=[];
  let previous='', stopped=false, failure:string|undefined, bytes=0;
  let activeDocument='', insideFrame=false, frameOrigin:string|undefined;
  const typedOrigins=new Set<string>(), downloads=new Set<string>();
  let queue=Promise.resolve();
  const context=page.context();
  // Tabs in the order replay numbers them, and the one replay is on.
  const tabs:Page[]=[page], selfClosed=new Set<Page>(), seen=new Set<Page>([page]);
  let current:Page|undefined=page;
  // Say so at once, so the user can stop before recording the rest for nothing.
  function fail(message:string) {
    if (failure) return;
    failure=message;
    console.error('This recording will not be saved. '+message);
  }
  const enqueue=(work:()=>void|Promise<void>)=>queue=queue.then(work).catch(()=>{
    fail('Could not read a recorded frame. Keep it open and on the same page while interacting.');
  });
  function append(step:Record<string,unknown>,replace=false) {
    if (!replace && steps.length>=10000) {fail('Recording exceeds 10000 steps');return;}
    bytes+=Buffer.byteLength(JSON.stringify(step))-(replace?Buffer.byteLength(JSON.stringify(steps[steps.length-1])):0);
    if (bytes>8*1024*1024) {fail('Recording exceeds 8 MiB');return;}
    if (replace) steps[steps.length-1]=step;
    else steps.push(step);
  }
  // Owners of a cross-origin frame are only readable from outside the page.
  async function owners(frame:Frame) {
    const path:z.infer<typeof target>[]=[];
    for (let child=frame,parent=child.parentFrame();parent;child=parent,parent=child.parentFrame()) {
      // Replay accepts only the start origin and the bound origin above the input.
      const seen=await parent.evaluate(()=>window.origin);
      if (seen!==trusted && seen!==new URL(start).origin) return;
      const owner=await child.frameElement();
      try {
        const selected=await owner.evaluate(describe);
        if (!selected) return;
        path.unshift(target.parse(selected));
      } finally {await owner.dispose();}
    }
    return path;
  }
  function secretName(kind:string) {
    const name=kind+'_'+(secrets.length+1);
    secrets.push(name);
    return name;
  }
  async function moveTo(tab:Page) {
    if (tab===current) return;
    // Replay numbers only journey windows.
    append({switchWindow:(await journeyWindows(tabs)).indexOf(tab)});
    current=tab;
    activeDocument='';
    insideFrame=false;
    previous='';
  }
  async function receive(tab:Page,frame:Frame,payload:unknown) {
    if (stopped || failure) return;
    if (payload==='closing') {selfClosed.add(tab);return;}
    if(payload===null) return; // Acknowledge the final event barrier.
    if (typeof payload==='string' && refused.has(payload)) {fail(refused.get(payload)!);return;}
    const cross=frame!==tab.mainFrame();
    let parsed:z.infer<typeof outgoing>;
    if (cross) {
      const input=bound.safeParse(payload);
      if (!input.success || !trusted || URL.parse(frame.url())?.origin!==trusted) {fail(unsupportedFrame);return;}
      const path=await owners(frame);
      if (!path) {fail(unsupportedFrame);return;}
      parsed={path,...input.data};
      frameOrigin??=trusted;
      if (frameOrigin!==trusted) {fail('Private frame inputs require one HTTP(S) origin per recording.');return;}
    } else {
      if (payload==='frame') {fail(unsupportedFrame);return;}
      const input=outgoing.safeParse(payload);
      if (!input.success) {fail('Unsupported or oversized recording event');return;}
      parsed=input.data;
    }
    const {path,documentId,event}=parsed;
    if (!seen.has(tab)) {
      seen.add(tab);
      // Nothing on the page opened this tab, so no recorded step will.
      if (!await tab.opener()) {
        append({openWindow:literal(tab.url())});
        current=tab;
        activeDocument='';
        insideFrame=false;
        previous='';
      }
    }
    if (event.kind==='dialog') {
      // The answer must be armed before the action that raises the prompt.
      const prompt=event.secret ? '${secret.'+secretName(event.secret)+'}' :
        event.value===undefined ? undefined : literal(event.value);
      const trigger=steps.pop()!;
      append({dialog:{mode:event.mode,...(prompt===undefined?{}:{prompt})}});
      steps.push(trigger);
      return;
    }
    await moveTo(tab);
    if (event.kind==='upload' && event.chooser) {
      // Like a download, the click that opened the picker becomes the step that answers it.
      const trigger=steps[steps.length-1].click as Record<string,string>|undefined;
      if (!trigger) {fail('Only a file picker opened by a click can be recorded.');return;}
      previous='';
      append({upload:{...trigger,chooser:true,
        files:Array.from({length:event.count},()=>'${secret.'+secretName('UPLOAD_FILE')+'}')}},true);
      return;
    }
    if (event.kind==='doubleClick') {
      // The two clicks before it are already steps. One doubleClick replays both and dblclick.
      // If the first click moved the target they stay as two clicks.
      const click=JSON.stringify({click:literalSelector(event.target)});
      if (documentId===activeDocument && steps.slice(-2).every(step=>JSON.stringify(step)===click)) {
        steps.pop();
        append({doubleClick:literalSelector(event.target)},true);
        previous='';
      }
      return;
    }
    if (documentId!==activeDocument) {
      if (insideFrame) append({switchFrame:'default'});
      for (const owner of path) append({switchFrame:literalSelector(owner)});
      activeDocument=documentId;
      insideFrame=path.length>0;
      previous='';
    }
    const eventOrigin=cross ? trusted : URL.parse(frame.url())?.origin;
    const typed=event.kind==='type' || event.kind==='editContent';
    if (insideFrame && typed) typedOrigins.add(eventOrigin??'');
    const selector=literalSelector(event.target);
    // Each extra pick in a list reports the whole selection, so only the last one is kept.
    const key=typed||'values' in event?JSON.stringify([selector,'secret' in event ? event.secret : null]):'';
    const replace=key!=='' && previous===key;
    previous=key;
    const fields:Record<string,string>={...selector};
    let step:unknown=fields;
    if (event.kind==='upload') {
      const files=Array.from({length:event.count},()=>'${secret.'+secretName('UPLOAD_FILE')+'}');
      step={...selector,files};
    } else if (event.kind==='drag') step={source:literalSelector(event.source),target:selector,
      ...(event.sourcePosition?{sourcePosition:event.sourcePosition,targetPosition:event.targetPosition}:{}),
      ...(event.points?{points:event.points}:{})};
    else if ('values' in event) step={...selector,value:event.values.map(literal)};
    else if ('secret' in event && event.secret) {
      if (replace) return;
      if (insideFrame) {
        if (!eventOrigin || !/^https?:/.test(eventOrigin) || (frameOrigin && frameOrigin!==eventOrigin)) {
          fail('Private frame inputs require one HTTP(S) origin per recording.');
          return;
        }
        frameOrigin=eventOrigin;
      }
      fields.value='${secret.'+secretName(event.secret)+'}';
    } else if ('value' in event && event.value!==undefined) fields.value=literal(event.value);
    else if (event.kind==='press') fields.key=event.key;
    append({[event.kind]:step},replace);
  }
  await context.exposeBinding(binding,({page:tab,frame},payload:unknown)=>enqueue(()=>receive(tab,frame,payload)));
  function watch(tab:Page) {
    // The click that started a download is replaced, so replay waits for and saves the file.
    // ponytail: attributed to the latest click. A slow response after a second click fails on replay.
    tab.on('download',download=>{enqueue(()=>{
      if (stopped || failure) return;
      const fields=steps[steps.length-1].click as Record<string,string>|undefined;
      if (!fields) {fail('Only downloads started by a click can be recorded.');return;}
      let file=download.suggestedFilename().replace(/[^a-z0-9_.-]/gi,'_').replace(/^\.+/,'').slice(-100);
      if (!downloadName(file)) file='download';
      for (let n=2,stem=file;downloads.has(file.toLowerCase());n++) file=n+'-'+stem;
      downloads.add(file.toLowerCase());
      previous='';
      append({download:{...fields,file}},true);
    });});
    // The launched session answers prompts from journey steps. While recording, the person does.
    tab.removeAllListeners('dialog');
    // An alert has one answer. A confirm or prompt stays open for the person to answer,
    // and the page reports what they chose.
    tab.on('dialog',dialog=>{
      if (dialog.type()==='confirm' || dialog.type()==='prompt') return;
      void dialog.accept().catch(()=>{});
    });
    tab.on('close',()=>{if (tab!==page) enqueue(async()=>{
      if (stopped || failure || !tabs.includes(tab) || (await journeyWindows(context.pages())).length===0) return;
      const index=(await journeyWindows(tabs)).indexOf(tab);
      if (index>=0 && !selfClosed.has(tab)) append({closeWindow:index});
      tabs.splice(tabs.indexOf(tab),1);
      if (current===tab) {
        current=selfClosed.has(tab) ? undefined : tabs[0];
        activeDocument='';
        insideFrame=false;
      }
      previous='';
    });});
  }
  watch(page);
  context.on('page',other=>{if (other!==page) {tabs.push(other);watch(other);}});
  await context.addInitScript({content:'('+install+')('+JSON.stringify({binding,privateValues,frameOrigin:trusted})+','+describe+')'});
  try {await page.goto(start,{waitUntil:'domcontentloaded'});}
  catch {throw Error('Could not open recording URL');}
  return {
    async save(output:string) {
      // fill() may resolve while the page's final input binding is still queued.
      // Send a marker over the same channel before closing the event stream.
      if(!stopped&&!page.isClosed()) {
        let timer:ReturnType<typeof setTimeout>|undefined;
        try {
          const barrier=(name:string)=>(window as unknown as Record<string,(event:null)=>Promise<void>>)[name](null);
          const framed=(await journeyWindows(context.pages())).flatMap(tab=>tab.frames().filter(f=>
            f!==page.mainFrame() && (f===tab.mainFrame() || URL.parse(f.url())?.origin===trusted)));
          await Promise.race([
            Promise.all([page.evaluate(barrier,binding),...framed.map(f=>f.evaluate(barrier,binding).catch(()=>{}))])
              .then(()=>queue),
            new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error()),3000);})
          ]);
        } catch {
          if(!page.isClosed()) throw Error('Could not finish recording. Wait for navigation to complete and save again.');
        } finally {clearTimeout(timer);}
      }
      await queue;
      if (frameOrigin && [...typedOrigins].some(origin=>origin!==frameOrigin))
        failure??='Private frame inputs require one HTTP(S) origin per recording.';
      stopped=true;
      if (failure) throw Error(failure);
      const selection=frameOrigin ? {name:browser,frameOrigin} : browser;
      const project={version:1,scenarios:{recorded:{browser:selection,steps}}};
      await publish(output,stringify(project,{lineWidth:0}));
      return {steps:steps.length,secrets};
    }
  };
}

/** The checked command line. Undefined asks for the help, and `from` is an import. */
export function parseRecordOptions(args:string[]) {
  const {values,positionals}=parseArgs({args,allowPositionals:true,options:{
    output:{type:'string',short:'o'},browser:{type:'string'},executable:{type:'string'},
    help:{type:'boolean',short:'h'},private:{type:'boolean'},'frame-origin':{type:'string'},from:{type:'string'},example:{type:'string'}
  }});
  if (values.help) return;
  if (values.from!==undefined) return {from:values.from,positionals,output:values.output,example:values.example};
  if (positionals.length!==1 || !values.output) throw Error(help);
  const url=startURL(positionals[0]);
  const trusted=values['frame-origin']===undefined ? undefined : childOrigin(values['frame-origin']);
  return {url,trusted,output:resolve(values.output),browser:values.browser,executable:values.executable,private:values.private};
}

export async function recordCommand(args:string[]):Promise<number> {
  const options=parseRecordOptions(args);
  if (!options) {console.log(help);return 0;}
  if (options.from!==undefined) return importCommand(options.from,options.positionals,options.output,options.example);
  const {url,trusted,output}=options;
  const existing=await lstat(output).catch(error=>{if(error.code!=='ENOENT') throw error;});
  if (existing) throw outputExists();
  const controller=new AbortController();
  let session:Awaited<ReturnType<typeof launchBrowser>>|undefined;
  let stop!:()=>void;
  const completion=new Promise<void>(resolve=>{stop=resolve;});
  const interrupt=()=>session ? stop() : controller.abort();
  process.on('SIGINT',interrupt);
  process.on('SIGTERM',interrupt);
  try {
    session=await launchBrowser(options.browser??'chrome',{
      headless:false,executablePath:options.executable
    },controller.signal);
    session.page.on('close',stop);
    console.error(options.private?'All typed values become secret references.':'Ordinary typed values will be saved. Use --private to hide all input.');
    const recording=await recordPage(session.page,url,options.private,options.browser,trusted);
    if (process.stdin.isTTY) process.stdin.once('data',stop);
    console.error('Recording. Press Enter or Ctrl+C here, or close the tab to save.');
    await completion;
    const {steps,secrets}=await recording.save(output);
    console.error('Saved '+steps+(steps===1?' step':' steps')+' to '+output);
    if (secrets.length) console.error('Store secrets for replay: '+secrets.map(name=>miniperf+' secret set '+name).join(' && '));
    return 0;
  } finally {
    session?.page.off('close',stop);
    if (process.stdin.isTTY) {
      process.stdin.off('data',stop);
      process.stdin.pause();
    }
    try {await session?.close();}
    finally {
      process.off('SIGINT',interrupt);
      process.off('SIGTERM',interrupt);
    }
  }
}

const importers=['har','session','openapi'];
async function importCommand(kind:string,positionals:string[],output?:string,example?:string) {
  if (!importers.includes(kind)) throw Error('Unknown --from '+kind+'. Use one of: '+importers.join(', '));
  if (positionals.length!==1 || !output) throw Error(help);
  const target=resolve(output);
  if (await lstat(target).catch(error=>{if(error.code!=='ENOENT') throw error;})) throw outputExists();
  if (kind==='openapi' && !example) throw Error('--from openapi needs --example NAME');
  if (kind!=='openapi' && example) throw Error('--example only applies to --from openapi');
  const source=await readFile(resolve(positionals[0]),'utf8');
  if (kind!=='har') {
    const {steps}=kind==='session' ? convertSessionToSteps(source) : convertOpenapiExampleToSteps(source,example!);
    await publish(target,stringify({version:1,scenarios:{recorded:{steps}}},{lineWidth:0}));
    console.error('Saved '+steps.length+(steps.length===1?' step':' steps')+' to '+target);
    return 0;
  }
  const {steps,manifest,recordedResponses}=convertHarToSteps(source);
  const sidecar=target.replace(/\.ya?ml$/,'')+'.recordedResponses.json';
  if (await lstat(sidecar).catch(error=>{if(error.code!=='ENOENT') throw error;})) throw outputExists();
  await publish(sidecar,JSON.stringify(manifest,null,2));
  await publish(target,stringify({version:1,scenarios:{recorded:{steps,recordedResponses}}},{lineWidth:0}));
  console.error('Saved '+steps.length+(steps.length===1?' step':' steps')+' to '+target);
  return 0;
}
