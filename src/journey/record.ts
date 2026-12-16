import {randomUUID} from 'node:crypto';
import {lstat} from 'node:fs/promises';
import {outputExists,publish,startURL} from './starter.js';
import {resolve} from 'node:path';
import {parseArgs} from '../cli-options.js';
import type {Frame,Page} from 'playwright-core';
import {stringify} from 'yaml';
import {z} from 'zod';
import {launchBrowser,downloadName} from './browser.js';

const help = `miniperf record URL --output FILE [--browser NAME] [--executable PATH]
  Record clicks, right clicks, typing, Enter, selections, sliders, drag and drop and
  downloads in the tab, open shadow roots and same-origin frames. Closed shadow roots prevent saving.
  Interactions in cross-origin frames prevent saving unless --frame-origin ORIGIN
  names the one child origin you trust. It is saved as browser.frameOrigin.
  Pointer drags, drags that are not dropped, file picks, multiple selects, Enter or
  formatted text in editable content, confirm and prompt dialogs and new tabs or
  windows cannot be recorded yet, so they prevent saving. The terminal says so as
  soon as one happens. Add those steps by hand.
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
  function emit(event:{kind:string;target:ReturnType<typeof describe>}&Record<string,unknown>) {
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
  const textField=(element:Element)=>element instanceof HTMLElement && element.isContentEditable || element.matches(
    'textarea,input:not([type=button],[type=submit],[type=reset],[type=image],[type=color],[type=checkbox],[type=radio])');
  // The source of a native drag, and whether that drag was recorded as dropped.
  let dragged:{source:ReturnType<typeof describe>}|undefined, dropped=false;
  // Sortable lists, sliders and canvases drag with pointer events and never fire drop.
  let press:{x:number;y:number;element:Element;selection:string;selects:boolean;moved:boolean}|undefined;
  const selection=()=>{const s=getSelection();return s?.toString() ? s.anchorOffset+':'+s.focusOffset+':'+s.toString() : '';};
  function pointer(event:Event) {
    const element=event.composedPath()[0];
    if (!event.isTrusted || !(event instanceof PointerEvent) || !event.isPrimary || !(element instanceof Element)) return;
    // A library that captures the pointer is dragging, whatever got selected.
    if (event.type==='gotpointercapture') {if (press) press.selects=false;return;}
    if (event.type==='pointerdown') {
      dragged=undefined;
      // Dragging a scrollbar only scrolls, and replay scrolls to each target itself.
      const scrollbar=element.clientWidth>0 && (event.offsetX>=element.clientWidth || event.offsetY>=element.clientHeight);
      press=event.button!==0 || scrollbar ? undefined : {x:event.clientX,y:event.clientY,element,selection:selection(),
        selects:['auto','text'].includes(getComputedStyle(element).cursor),moved:false};
      return;
    }
    if (!press) return;
    press.moved||=Math.hypot(event.clientX-press.x,event.clientY-press.y)>5;
    if (event.type==='pointermove') return;
    // Selecting text changes nothing. A browser drag cancels the pointer and reports drop or dragend.
    const now=selection();
    if (event.type==='pointerup' && press.moved && !textField(press.element) &&
      !(press.selects && now && now!==press.selection)) void send('drop');
    press=undefined;
  }
  function sensitive(element:Element) {
    const hints=['type','name','id','autocomplete','placeholder','aria-label','data-testid'].map(attr=>element.getAttribute(attr)).join(' ');
    return privateValues || /password|passwd|passcode|pwd|token|secret|api.?key|credit|card|cc-|cvv|cvc|pin\b|one.time|otp|ssn|authorization/i.test(hints);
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
    if (event.type==='dragstart') {
      // Dragged text and files from outside the page have no element to replay from.
      dragged=element.matches('[draggable=true],a[href],img') ? {source:select(element)} : undefined;
      dropped=false;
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
      if (!dropped && element.closest('[draggable=true]')) void send('drop');
      dragged=undefined;
      dropped=false;
      return;
    }
    if (event.type==='input' || event.type==='change') {
      if (element.matches('input[type=file]')) {void send('file');return;}
      if (element instanceof HTMLSelectElement && element.multiple) {void send('multiple');return;}
    }
    // Replay fills plain text, so markup or a newline would be lost.
    if (editable && (event.type==='input' || event instanceof KeyboardEvent && event.key==='Enter')) {
      while (element.parentElement?.isContentEditable) element=element.parentElement;
      if (event.type!=='input' || element.childElementCount) {void send('editable');return;}
      const hidden=sensitive(element);
      void emit({kind:'editContent',target:select(element),
        ...(hidden?{secret:'PRIVATE_INPUT'}:{value:element.textContent??''})});
      return;
    }
    if (event.type==='click' || event.type==='dblclick' || event.type==='contextmenu') {
      const clickable='button,a,[role=button],[role=link],input,textarea,select,label';
      element=event.composedPath().find((node):node is Element=>node instanceof Element && node.matches(clickable))??element;
      // A label with a control is recorded as the click it forwards to that control.
      if (element instanceof HTMLLabelElement ? element.control :
        element.matches('textarea,select,option,input:not([type=button],[type=submit],[type=checkbox],[type=radio],[type=reset],[type=image])')) return;
      void emit({kind:event.type==='click'?'click':event.type==='dblclick'?'doubleClick':'contextClick',target:select(element)});
    } else if (event instanceof KeyboardEvent) {
      if (event.key==='Enter' && element instanceof HTMLInputElement && !event.isComposing)
        void emit({kind:'press',target:select(element)});
    } else if (element instanceof HTMLSelectElement) {
      // change does not leave a shadow root, input does.
      if(event.type===(element.getRootNode() instanceof ShadowRoot?'input':'change'))
        void emit({kind:'select',target:select(element),value:element.value});
    } else if (event.type==='input' && (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
      if (element.matches('input[type=checkbox],input[type=radio]')) return;
      // Do not transport sensitive values across the browser binding.
      void emit({kind:'type',target:select(element),...(sensitive(element)?{secret:element.type==='password'?'PASSWORD':'PRIVATE_INPUT'}:{value:element.value})});
    }
  }
  for(const name of ['click','dblclick','contextmenu','dragstart','drop','dragend','keydown','input','change']) window.addEventListener(name,capture,true);
  for(const name of ['pointerdown','pointermove','pointerup','pointercancel','gotpointercapture']) window.addEventListener(name,pointer,true);
}

const text=z.string().min(1).max(2048);
const target=z.union([z.strictObject({css:text}),z.strictObject({testId:text})]);
const value=z.string().max(65536);
const recorded=z.union([
  z.strictObject({kind:z.enum(['click','doubleClick','contextClick','press']),target}),
  z.strictObject({kind:z.literal('drag'),source:target,target}),
  z.strictObject({kind:z.enum(['type','editContent','select']),target,value}),
  z.strictObject({kind:z.enum(['type','editContent']),target,secret:z.enum(['PASSWORD','PRIVATE_INPUT'])})
]);
const outgoing=z.strictObject({path:z.array(target).max(64),documentId:text,event:recorded});
const bound=z.strictObject({documentId:text,event:recorded});
const unsupportedFrame='Recording requires same-origin frames. Retry without interacting with the unsupported frame, or trust one child origin with --frame-origin.';
const refused=new Map(Object.entries({
  shadow:'Recording cannot follow closed shadow roots. Retry without interacting inside them.',
  drop:'drag and drop or pointer drags',file:'file picks',
  multiple:'multiple selects',editable:'Enter or formatted text in editable content',
  dialog:'confirm or prompt dialogs',page:'new tabs or windows'
}).map(([key,value])=>[key,key==='shadow' ? value :
  'Recording cannot save '+value+' yet. Retry without them and add those steps by hand.']));

function childOrigin(value:string) {
  if (!/^https?:/.test(value) || URL.parse(value)?.origin!==value)
    throw Error('Use a bare HTTP(S) origin such as https://pay.example.com for --frame-origin');
  return value;
}
// Treat page-controlled dollar expressions as literal text on replay.
const literal=(s:string)=>s.replaceAll('${',()=> '$${');

function literalSelector(selector:z.infer<typeof target>):Record<string,string> {
  return 'css' in selector ? {css:literal(selector.css)} : {testId:literal(selector.testId)};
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
  async function receive(frame:Frame,payload:unknown) {
    if (stopped || failure) return;
    if(payload===null) return; // Acknowledge the final event barrier.
    if (typeof payload==='string' && refused.has(payload)) {fail(refused.get(payload)!);return;}
    const cross=frame!==page.mainFrame();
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
    const key=typed?JSON.stringify([selector,'secret' in event ? event.secret : null]):'';
    const replace=key!=='' && previous===key;
    previous=key;
    const fields:Record<string,string>={...selector};
    if ('secret' in event) {
      if (replace) return;
      if (insideFrame) {
        if (!eventOrigin || !/^https?:/.test(eventOrigin) || (frameOrigin && frameOrigin!==eventOrigin)) {
          fail('Private frame inputs require one HTTP(S) origin per recording.');
          return;
        }
        frameOrigin=eventOrigin;
      }
      const secret=event.secret+'_'+(secrets.length+1);
      secrets.push(secret);
      fields.value='${secret.'+secret+'}';
    } else if ('value' in event) fields.value=literal(event.value);
    else if (event.kind==='press') fields.key='Enter';
    append({[event.kind]:event.kind==='drag' ? {source:literalSelector(event.source),target:selector} : fields},replace);
  }
  await page.exposeBinding(binding,({frame},payload:unknown)=>enqueue(()=>receive(frame,payload)));
  // The click that started a download is replaced, so replay waits for and saves the file.
  // ponytail: attributed to the latest click. A slow response after a second click fails on replay.
  page.on('download',download=>{enqueue(()=>{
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
  function refuse(kind:string) {if (!stopped) fail(refused.get(kind)!);}
  page.on('filechooser',()=>refuse('file'));
  // An alert has one answer and replay gives the same one. A confirm or prompt has a choice.
  page.on('dialog',dialog=>{
    const choice=dialog.type()==='confirm' || dialog.type()==='prompt';
    if (choice) refuse('dialog');
    void (choice ? dialog.dismiss() : dialog.accept()).catch(()=>{});
  });
  page.context().on('page',other=>{if (other!==page) refuse('page');});
  // A new tab is reported only after its first response. Its navigation is visible sooner.
  page.context().on('request',request=>{
    if (!request.isNavigationRequest()) return;
    try {if (request.frame().page()!==page) refuse('page');}
    catch {refuse('page');}
  });
  await page.addInitScript({content:'('+install+')('+JSON.stringify({binding,privateValues,frameOrigin:trusted})+','+describe+')'});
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
          const framed=page.frames().filter(f=>f!==page.mainFrame() && URL.parse(f.url())?.origin===trusted);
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

export async function recordCommand(args:string[]):Promise<number> {
  const {values,positionals}=parseArgs({args,allowPositionals:true,options:{
    output:{type:'string',short:'o'},browser:{type:'string'},executable:{type:'string'},
    help:{type:'boolean',short:'h'},private:{type:'boolean'},'frame-origin':{type:'string'}
  }});
  if (values.help) {console.log(help);return 0;}
  if (positionals.length!==1 || !values.output) throw Error(help);
  const url=startURL(positionals[0]);
  const trusted=values['frame-origin']===undefined ? undefined : childOrigin(values['frame-origin']);
  const output=resolve(values.output);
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
    session=await launchBrowser(values.browser??'chrome',{
      headless:false,executablePath:values.executable
    },controller.signal);
    session.page.on('close',stop);
    console.error(values.private?'All typed values become secret references.':'Ordinary typed values will be saved. Use --private to hide all input.');
    const recording=await recordPage(session.page,url,values.private,values.browser,trusted);
    if (process.stdin.isTTY) process.stdin.once('data',stop);
    console.error('Recording. Press Enter or Ctrl+C here, or close the tab to save.');
    await completion;
    const {steps,secrets}=await recording.save(output);
    console.error('Saved '+steps+(steps===1?' step':' steps')+' to '+output);
    if (secrets.length) console.error('Store secrets for replay: '+secrets.map(name=>'miniperf secret set '+name).join(' && '));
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
