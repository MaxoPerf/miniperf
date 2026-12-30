import '../installers/playwright-platform.js';
import {failureOf,networkReason,noteFailure,type Detail} from './failures.js';
import {leftPage,pageScript,runsScript,scriptAccess,scriptThrew,UnknownScriptVariable} from './script-vars.js';
import {watchPageRequests} from './pending.js';
import {rememberTexts,shownTexts} from './page-look.js';
import {saysMessage} from './check-lines.js';
import type {TraceSession} from './trace.js';
import {composeHeaders,type HeaderLayer} from './header-rules.js';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {chmod, constants, copyFile, lstat, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join, parse, resolve, sep} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {validateHeaderName, validateHeaderValue} from 'node:http';
import {chromium, devices, errors, firefox, webkit, type Browser, type ElementHandle, type BrowserContext, type Dialog, type Frame, type Locator, type Page} from 'playwright-core';
import {optionsSchema,browserActions} from './declarations.js';
import {resolvedDuration} from './variables.js';
import {reasonPhrase} from '../error-identity.js';
import {isObject} from '../plan.js';
import {resolveWithFallback,type HealEvent,type HealPolicy,type Rung} from './heal.js';
import {installDeterminism,recordedAnswer,type DeterministicRun} from './deterministic-replay.js';
import {BrowserSessionManager,SessionError,type BrowserSessionProvider} from './session-provider.js';
import {providerPart,sessionProviderNames} from './builtin-providers.js';
import {downloadsDisabled} from '../native-tools.js';
import {ensurePlaywrightBrowser,type PlaywrightProgram} from '../installers/runtimes.js';

type Spec = Record<string, unknown>;
const actions = new Set<string>(browserActions);

export function isBrowserStep(step: Spec): boolean {
  return typeof step.action === 'string' ? actions.has(step.action) : Object.keys(step).some(k => actions.has(k));
}

/** How a compiled action may escalate when its pinned locators no longer resolve. */
export interface HealOptions extends HealPolicy {
  onHeal?:(event:HealEvent)=>void;
  narrow?:Rung<Locator|ElementHandle>;
  full?:Rung<Locator|ElementHandle>;
  /** Set in a trusted run: what `type` gives a file input. `false`: its text is not written in the step, so a page could have chosen the file. */
  typedFile?:string|string[]|false;
}

class BrowserInputError extends Error {}
/** What a read found nothing of, in words, or undefined for a step that always finds something. */
export function absentRead(step:Record<string,unknown>):string|undefined{
  const kind=['storeCookie','storeUrl','storeStorage','storeAttribute'].find(name=>step.action===name||Object.hasOwn(step,name));
  if(kind===undefined)return;
  const body=step.action===kind?step:step[kind],spec=isObject(body)?body:{};
  if(kind==='storeCookie')return 'Cookie "'+(spec.cookie??spec.value??body)+'" was not found';
  if(kind==='storeStorage')return spec.area+'Storage key "'+spec.key+'" was not found';
  if(kind==='storeAttribute')return 'Attribute "'+spec.attribute+'" was not found on the element';
  return spec.queryParam===undefined?undefined:'Query parameter "'+spec.queryParam+'" is not in the URL';
}
function requireInput(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new BrowserInputError(detail);
}
function string(value: unknown): string {
  if (isObject(value) && value.kind === 'literal') value = value.text;
  requireInput(typeof value === 'string', 'expected a resolved string value');
  return value;
}
function ms(value: unknown): number {
  const result = resolvedDuration(value,'browser');
  requireInput(result > 0 && result <= 2_147_483_647, 'duration outside supported range');
  return result;
}

const keys = ['css','xpath','role','label','placeholder','testId','id','name','linktext','text'];
export function locator(frame: Frame, target: unknown): Locator {
  if (typeof target === 'string') return frame.locator(target);
  requireInput(isObject(target), 'missing selector');
  const selectors = target.by ? [string(target.by)] : keys.filter(key =>
    target[key] !== undefined && !(key === 'name' && target.role !== undefined));
  requireInput(selectors.length === 1, 'expected exactly one selector');
  const key = selectors[0];
  const s = string(target.by ? target.value : target[key]);
  requireInput(s.length > 0, 'empty selector');
  switch (key) {
    case 'css': return frame.locator('css=' + s);
    case 'xpath': return frame.locator('xpath=' + s);
    case 'role': {
      const byRole=frame.getByRole(s as Parameters<Frame['getByRole']>[0], {
        ...(target.name === undefined ? {} : {name:string(target.name)}), exact:true
      });
      if(target.elementId===undefined) return byRole;
      const id=string(target.elementId);
      requireInput(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id),'invalid element ID');
      return byRole.and(frame.locator('#'+id));
    }
    case 'label': return frame.getByLabel(s,{exact:true});
    case 'placeholder': return frame.getByPlaceholder(s,{exact:true});
    case 'testId': return frame.getByTestId(s);
    case 'text': return frame.getByText(s,{exact:true});
    case 'linktext': return frame.getByRole('link',{name:s,exact:true});
    case 'id': case 'name': return frame.locator('[' + key + '=' + JSON.stringify(s) + ']');
    default: throw new BrowserInputError('unsupported selector');
  }
}

function alternatives(frame:Frame,target:unknown[]) {
  requireInput(target.length > 0, 'empty locator fallback list');
  return target.flatMap(s=>{
    const words=isObject(s)&&(s.by==='linktext'?s.value:s.linktext);
    if(typeof words!=='string'||!words.trim()) return [locator(frame,s)];
    // Link text is what people see: a style may write it in capitals, and a label for screen readers may say something else.
    const seen=words.trim().split(/\s+/).map(word=>word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s+');
    return [locator(frame,s),frame.locator('a').filter({hasText:new RegExp('^\\s*'+seen+'\\s*$','i')})];
  });
}

/** The target did not get ready in time and nothing was sent to the page: the message says why, and that a second try is safe. */
const missed=(action:string,limit:number,reason:string)=>Object.assign(new DOMException('Browser '+action+': timed out after '+limit+'ms waiting for the target ('+reason+'). The '+
  action+' was not sent; safe to run again. Raise browser.timeout or fix the target.','TimeoutError'),{safeMessage:true,targetState:reason});

async function pick(frame: Frame, target: unknown, timeout: number, action:string, wait?:string): Promise<Locator> {
  if (!Array.isArray(target)) return locator(frame,target);
  const choices = alternatives(frame,target);
  const any = choices.reduce((first,other) => first.or(other));
  // Filter before first(): a hidden DOM sibling must not mask a visible alternative.
  if (wait==='visible'||wait==='notvisible') return any.filter({visible:true}).first();
  if (wait!==undefined) return any.first();
  // A slow browser can spend the whole wait on a match that is present. Gate it (ready() names why)
  // instead of reporting a generic timeout; only an array with no match at all is not found.
  let late=false;
  try {await any.first().waitFor({state:'attached',timeout});}
  catch(error) {if(!(timedOut(error))) throw error; late=true;}
  for (const choice of choices) if (await choice.count()) return choice.first();
  if(late) throw missed(action,timeout,'not found');
  throw new BrowserInputError('selector detached before action');
}

/** By name, not by class: a page that the caller opened comes from the Playwright of the caller, whose classes are not ours. */
const timedOut=(error:unknown):error is Error=>error instanceof Error&&!(error instanceof DOMException)&&error.name==='TimeoutError';

function remaining(deadline:number) {
  const ms=deadline-Date.now();
  if(ms<=0) throw new errors.TimeoutError('locator deadline exceeded');
  return ms;
}

// isEditable throws on non-controls and accepts input types that fill cannot populate.
function canFill(node:Element) {
  const control=node instanceof HTMLLabelElement ? node.control : node;
  if(control instanceof HTMLInputElement)
    return !['button','checkbox','file','hidden','image','radio','range','reset','submit'].includes(control.type);
  return control instanceof HTMLTextAreaElement || (control instanceof HTMLElement && control.isContentEditable);
}

const ask=<T,A>(el:Locator|ElementHandle,question:(node:Node,arg:A)=>T,arg:A,timeout:number)=>
  'count' in el ? el.evaluate(question,arg as never,{timeout}) as Promise<T> : el.evaluate(question,arg as never) as Promise<T>;
const isFile=(node:Node)=>node instanceof HTMLInputElement&&node.type==='file';
/** What an element holds: buttons, options and outputs have a value too. */
const valueOf=(node:Node)=>{
  const control=node instanceof HTMLLabelElement&&node.control||node;
  if(!('value' in control)) throw Error('The element has no value');
  return String(control.value);
};
/** Keys go to the end of a field that nobody is in yet, where a click behind its text puts them. */
function caretToEnd(node:Node) {
  if(!(node instanceof HTMLElement)||node.ownerDocument.activeElement===node||(node.getRootNode() as Document|ShadowRoot).activeElement===node) return;
  node.focus();
  if(node instanceof HTMLInputElement||node instanceof HTMLTextAreaElement) {
    // Fields such as email have no selection to set.
    try {node.setSelectionRange(node.value.length,node.value.length);} catch {}
  } else if(node.isContentEditable) {
    const range=document.createRange(),selection=getSelection();
    range.selectNodeContents(node);
    range.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
}
// The browser shows its own editor for these. A valid value is set, anything else is typed.
const pickerType=(node:Node)=>node instanceof HTMLInputElement&&['color','date','datetime-local','month','range','time','week'].includes(node.type);
const typeKeys=(el:Locator|ElementHandle,text:string,timeout:number)=>'pressSequentially' in el ? el.pressSequentially(text,{timeout}) : el.type(text,{timeout});

// A locator can retarget on navigation. Pin the node before checking its document
// and keep the value out of the browser until every ancestor has passed.
async function fillFrame(el:Locator|ElementHandle,origin:string,start:string|undefined,value:string,timeout:number,editContent:boolean) {
  const deadline=Date.now()+timeout;
  const node='elementHandle' in el ? await el.elementHandle({timeout}) : el;
  requireInput(node,'missing frame input');
  try {
    // window.origin is "null" in opaque sandboxes and inherited by srcdoc and about:blank.
    let allowed=await node.evaluate((element,expected)=>
      element.ownerDocument===document && window!==window.top && window.origin===expected,origin);
    // Above the bound frame only the same origin or the authored start origin may appear.
    for(let parent=(await node.ownerFrame())?.parentFrame();allowed && parent;parent=parent.parentFrame()) {
      const seen=await parent.evaluate(()=>window.origin);
      allowed=seen===origin || seen===start;
    }
    requireInput(allowed,'frame input denied: check browser.frameOrigin and every parent origin');
    await node.waitForElementState('visible',{timeout:remaining(deadline)});
    await node.waitForElementState('editable',{timeout:remaining(deadline)});
    // Playwright fill may send text to the page keyboard after focusing. Keep
    // the write on the checked node even when a focus handler moves focus.
    const filled=await node.evaluate((element,{text,editContent})=>{
      if(!(element instanceof HTMLElement))return false;
      const field=element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
      if(!field && !(editContent && element.isContentEditable))return false;
      element.focus();
      if(!element.isConnected || element.ownerDocument!==document || element.matches(':disabled,[readonly]'))return false;
      if(field) {
        const prototype=element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(prototype,'value')!.set!.call(element,text);
        if(element.value!==text)return false;
      } else {
        // Match the recorder's plain-line contract. Never inject markup or replace a rich editor.
        if(!element.isContentEditable || Array.from(element.querySelectorAll('*')).some(child=>
          child.localName!=='br' && (child.localName!=='div' || child.attributes.length>0)))return false;
        element.innerText=text;
      }
      element.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
      return true;
    },{text:value,editContent});
    requireInput(filled,'frame input requires a connected, editable text field');
  } finally {if(node!==el)await node.dispose();}
}

// A slow browser can time out even when the preferred target is reachable.
// Only an observed obstruction or disappearance permits skipping a hover trial.
function obstructed(nodes:Node[]) {
  const node=nodes[0];
  if(!(node instanceof Element) || !node.isConnected) return true;
  const rect=node.getBoundingClientRect();
  const x=(Math.max(rect.left,0)+Math.min(rect.right,innerWidth))/2;
  const y=(Math.max(rect.top,0)+Math.min(rect.bottom,innerHeight))/2;
  const root=node.getRootNode();
  const hit=(root instanceof ShadowRoot ? root : document).elementFromPoint(x,y);
  return !!hit && !node.contains(hit);
}

/**
 * One question to the page before an action on a control: `ready` when it can be used at once, `covered` when something lies on a control that a user
 * can otherwise see (or it is still hidden or disabled where a user needs to press it), `gone` when the page took it away, else `free`. A native control hidden under a styled one is not seen, and its own label is no cover.
 */
function look(node:Node,mode:'fill'|'press'|'submit'|undefined) {
  if(!node.isConnected) return 'gone';
  const fill=mode==='fill';
  if(!(node instanceof Element)||node instanceof HTMLFormElement||node instanceof HTMLInputElement&&(node.type==='hidden'||mode==='press'&&node.type==='file')) return 'free';
  // Keys and a button that sends a form need a control that a user can reach: not hidden, not disabled.
  if((mode==='press'||mode==='submit'&&node.matches('button,input:is([type=submit],[type=image])'))&&(node.matches(':disabled')||!node.checkVisibility({visibilityProperty:true}))) return 'covered';
  if(!node.checkVisibility({opacityProperty:true,visibilityProperty:true})) return 'free';
  const hit=()=>{
    const rect=node.getBoundingClientRect(),root=node.getRootNode();
    return (root instanceof ShadowRoot ? root : document).elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
  };
  const on=(top:Element|null)=>!!top&&(node.contains(top)||top.closest('label')?.control===node);
  if(!on(hit())) {
    node.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
    const top=hit();
    if(!on(top)) return top ? 'covered' : 'free';
  }
  const text=node instanceof HTMLInputElement||node instanceof HTMLTextAreaElement;
  const usable=!node.matches(':disabled')&&!node.closest('[aria-disabled]')&&!node.hasAttribute('aria-readonly')
    &&(!fill||(text ? !node.readOnly : node instanceof HTMLElement&&node.isContentEditable));
  return usable&&(fill||text||node instanceof HTMLSelectElement||node instanceof HTMLButtonElement) ? 'ready' : 'free';
}

// Playwright types into, selects in and submits a control under a loading screen, where the page may still replace it. Nobody can do that by hand,
// so these actions wait until the control is free. A cover that stays does not fail them: after this time they act as before.
const coverWait=10_000;
const underCover=new Set(['type','typeSecret','editContent','keys','press','select','submit']);
/** A page that replaces the control at this moment has no answer yet, so a locator asks again. One element that is gone stays gone. */
async function lookAt(el:Locator|ElementHandle,mode?:'fill'|'press'|'submit') {
  if(!('count' in el)) return el.evaluate(look,mode);
  return el.evaluate(look,mode,{timeout:250}).then(state=>state==='gone' ? 'covered' : state,error=>{if(timedOut(error)) return 'covered' as const;throw error;});
}
async function uncovered(el:Locator|ElementHandle,mode:'press'|'submit'|undefined,deadline:number,signal:AbortSignal) {
  while(Date.now()<deadline) {
    signal.throwIfAborted();
    if(await lookAt(el,mode)!=='covered') return;
    await delay(Math.max(1,Math.min(50,deadline-Date.now())),undefined,{signal});
  }
}

// Why a target is not ready, from a closed set. The message never names the selector or a value.
async function diagnose(el:Locator|ElementHandle,fill:boolean) {
  const probe={timeout:250};
  try {
    if('count' in el ? !await el.count() : !await el.evaluate(node=>node.isConnected)) return 'not found';
    if(!await el.isVisible()) return 'hidden';
    if(await el.isDisabled(probe)) return 'disabled';
    if(fill && !await el.isEditable(probe)) return 'not editable';
  } catch(error) {
    // A strict-mode violation or invalid selector is a failure, never a safe-to-retry timeout.
    if(!(timedOut(error))&&/strict mode violation/i.test(String((error as Error)?.message))) throw error;
  }
  return 'covered or moving';
}

// Probe in authored order. Only trial interactions can fail over; once dispatched,
// a real click or fill must never be replayed against a different element.
async function readyAlternative(frame:Frame,targets:unknown[],mode:'click'|'fill'|'notclickable',
  deadline:number,signal:AbortSignal,found?:(index:number)=>void):Promise<Locator|undefined> {
  requireInput(targets.length > 0, 'empty locator fallback list');
  // One entry of the list can look in two ways, and the caller learns the entry.
  const choices=targets.flatMap((target,position)=>alternatives(frame,[target]).map(choice=>({position,choice:choice.filter({visible:true})})));
  const probe=()=>({timeout:Math.min(250,remaining(deadline))});
  retry: while(true) {
    signal.throwIfAborted();
    let ready:Locator|undefined;
    search: for(const {position,choice} of choices) {
      for(const candidate of await choice.all()) {
        try {
          if(!await candidate.isEnabled(probe())) continue;
          if(mode==='fill') {
            if(!await candidate.evaluate(canFill,undefined,probe()) || !await candidate.isEditable(probe())) continue;
          } else {
            // A timed-out trial click can leak a click event on Firefox.
            // Hover checks hit testing and stability without pressing a button.
            await candidate.hover({...probe(),trial:true});
          }
          ready=candidate;
          found?.(position);
          break search;
        } catch(error) {
          if(!(timedOut(error)) || Date.now()>=deadline) throw error;
          if(mode==='fill'||!await candidate.evaluateAll(obstructed)) {
            await delay(Math.min(50,remaining(deadline)),undefined,{signal});
            continue retry;
          }
        }
      }
    }
    signal.throwIfAborted();
    const left=remaining(deadline);
    if(mode==='notclickable') {
      if(!ready) return;
    } else if(ready) return ready;
    await delay(Math.min(50,left),undefined,{signal});
  }
}

function address(value:unknown, base?:string):string {
  let url: URL;
  try { url = new URL(string(value),base); }
  catch { throw new BrowserInputError('invalid navigation address'); }
  requireInput(url.protocol === 'https:' || url.protocol === 'http:' || url.href === 'about:blank', 'unsupported navigation scheme');
  return url.href;
}

function mismatch(detail:Detail={reason:'assertion did not match'}): never {
  const error = new Error('browser assertion did not match');
  error.name = 'AssertionError';
  throw noteFailure(error,detail);
}

async function checkUntil(check:()=>Promise<boolean>, timeout:number, signal:AbortSignal, failure?:()=>Detail) {
  const deadline = Date.now() + timeout;
  // A page that is just being replaced has no answer yet.
  const holds = () => check().catch(error => {if(error instanceof Error&&error.message.includes('Execution context was destroyed')) return false;throw error;});
  while (!await holds()) {
    if (Date.now() >= deadline) mismatch(failure?.());
    await delay(Math.min(100, deadline - Date.now()), undefined, {signal});
  }
}

// The caller chooses a per-user root after checking trust. YAML only controls formats.
// Use a private random directory for every session, including retries of the same VU.
async function recordingDirectory(root:string) {
  const full=resolve(root);
  let current=parse(full).root;
  try {
    for(const segment of full.slice(current.length).split(sep)) {
      if(!segment) continue;
      current=join(current,segment);
      try { await mkdir(current,{mode:0o700}); }
      catch(error) { if((error as NodeJS.ErrnoException).code!=='EEXIST') throw error; }
      if(!(await lstat(current)).isDirectory()) throw Error();
    }
    return await mkdtemp(join(full,'session-'));
  } catch {
    throw new BrowserInputError('Cannot create private recording directory');
  }
}

async function discardRecording(dir:string) {
  try { await rm(dir,{recursive:true,force:true}); }
  catch { throw new Error('Cannot remove incomplete browser recording'); }
}

// Playwright's omit option still includes headers, query parameters, cookies and POST data.
// Publish only request timing metadata. Trace files and video remain sensitive local artifacts.
async function publishHar(dir:string,raw:string) {
  try {
    const {log}=JSON.parse(await readFile(raw,'utf8'));
    const entries=[];
    for(const {startedDateTime,time,request,response,timings} of log.entries) {
      if(!response.status) continue;
      const url=new URL(request.url);
      if(!['http:','https:'].includes(url.protocol)) continue;
      const sizes=({httpVersion,headersSize,bodySize}:Spec)=>({
        httpVersion,headersSize,bodySize,headers:[],cookies:[]
      });
      entries.push({
        startedDateTime,time,timings,cache:{},
        request:{...sizes(request),method:request.method,url:url.origin+url.pathname,queryString:[]},
        response:{...sizes(response),status:response.status,statusText:reasonPhrase(response.status,''),redirectURL:'',
          content:{size:response.content.size,mimeType:response.content.mimeType.split(';')[0]}}
      });
    }
    await writeFile(join(dir,'network.har'),JSON.stringify({
      log:{version:log.version,creator:log.creator,entries}
    }),{flag:'wx',mode:0o600});
  } finally { await rm(raw,{force:true}); }
}

/** A plain file name: no directories, hidden files or Windows device names. */
export function downloadName(value:unknown):value is string {
  return typeof value==='string' && /^[a-z0-9_-][a-z0-9_.-]{0,119}$/i.test(value)
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(value);
}

// Only constant diagnostics from offline selection checks are safe for doctor output.
export class BrowserSelectionError extends BrowserInputError {}
function requireSelection(condition:unknown,detail:string):asserts condition {
  if(!condition) throw new BrowserSelectionError(detail);
}

// Keep planning and actual session creation on the same compatibility checks.
export function validateBrowser(name:string,options:Spec) {
  const normalized = name.toLowerCase();
  const engine = ['chrome','chromium','edge','msedge'].includes(normalized) ? chromium :
    normalized === 'firefox' ? firefox : normalized === 'webkit' ? webkit : undefined;
  requireSelection(engine, normalized === 'safari' ? 'Safari requires a WebDriver session' : 'Unsupported browser');
  const parsed = optionsSchema.safeParse(options);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new BrowserInputError('Invalid browser option: ' +
      (issue.code === 'unrecognized_keys' && !issue.path.length ? issue.keys.join(', ') : issue.path.join('.')));
  }
  const config = parsed.data;
  const timeout = ms(config.timeout ?? '15s');
  requireSelection(!config.cdp || engine === chromium,'CDP requires Chromium');
  requireSelection([config.provider,config.cdp,config.wsEndpoint].filter(Boolean).length<2,'choose one remote browser transport: provider, cdp or wsEndpoint');
  requireSelection(!config.credentialsRef && !config.capabilities || config.provider,'credentialsRef and capabilities need provider');
  requireSelection(!(config.cdp || config.wsEndpoint || config.provider) || !(config.executablePath || config.headless !== undefined),
    'remote sessions cannot set launch options');
  const device = config.device && Object.hasOwn(devices,config.device) ? devices[config.device] : undefined;
  requireSelection(config.device === undefined || device,'unknown browser device');
  requireSelection(engine !== firefox || !device?.isMobile,'Firefox does not support mobile device emulation');
  const channel = config.executablePath ? undefined : normalized === 'chrome' ? 'chrome' :
    ['edge','msedge'].includes(normalized) ? 'msedge' : undefined;
  requireSelection(!config.wsEndpoint || /^wss?:$/.test(new URL(config.wsEndpoint).protocol),'Expected a Playwright WebSocket endpoint');
  requireSelection(!config.cdp || /^(?:https?|wss?):$/.test(new URL(config.cdp).protocol),'Expected an HTTP or WebSocket CDP endpoint');
  return {normalized,engine,config,timeout,device,channel};
}

// After a download Edge adds a page target that belongs to no browser window. Playwright lists it
// but never initializes or resumes it, so it shifts window indexes and every call on it, including
// close, hangs. It has no URL and no opener. A popup can lack a URL until it commits, but has an opener.
export async function journeyWindows(pages:Page[]):Promise<Page[]> {
  const openers=await Promise.all(pages.map(tab => tab.opener()));
  return pages.filter((tab,i) => tab.url() !== '' || openers[i]);
}

const resolveModule=createRequire(import.meta.url);
/** The revision-specific program Playwright would start, or undefined when the registry has none. */
export function playwrightExecutable(id:string):string|undefined {
  try {return resolveModule('playwright-core/lib/server/registry/index').registry.findExecutable(id)?.executablePath();}
  catch {return undefined;}
}
/** A download of any other playwright-core release installs revisions this build will not start. */
export function playwrightInstallCommand(id:string):string {
  return `npx playwright-core@${resolveModule('playwright-core/package.json').version} install ${id}`;
}

/**
 * Install what this browser needs before anything is measured. Returns the program to start when it is not the one Playwright would pick.
 * A remote browser and one that the test names by path are the user's own.
 */
export async function readyBrowser(name:string,options:Spec,signal:AbortSignal):Promise<string|undefined> {
  const {engine,channel,config}=validateBrowser(name,options);
  if(config.wsEndpoint||config.cdp||config.provider) return;
  if((config.video||config.recording?.video)&&!downloadsDisabled(process.env)) await ensurePlaywrightBrowser('ffmpeg',{signal});
  if(config.executablePath) return;
  const id=(channel??(engine.name()==='chromium'&&config.headless!==false?'chromium-headless-shell':engine.name())) as PlaywrightProgram;
  const path=await ensurePlaywrightBrowser(id,{signal});
  return path===playwrightExecutable(id)?undefined:path;
}

/** Cloud and Appium adapters register here once at module load. Journeys resolve `browser.provider` against it. */
export const cloudSessionProviders:BrowserSessionProvider[]=sessionProviderNames.filter(name=>!['installed','download','attach'].includes(name))
  .map(name=>providerPart<()=>BrowserSessionProvider>('sessionProviders',name)());
/** WebDriver-only vendors never serve journeys, even before an adapter exists. */
const webDriverOnly=new Set(['saucelabs','appium']);
const playwrightOnly='tests with steps require a Playwright-capable provider (browserstack|lambdatest|browserbase). Use it as a functional-test provider instead.';

/** Reads the `env:NAME` credential. Only NAME appears in errors, never the value. */
function resolveCredentialsRef(ref:string|undefined):void {
  if(ref===undefined) return;
  const name=ref.slice(4);
  if(!process.env[name]) throw new SessionError('auth-failed','Missing '+name);
}

export async function launchBrowser(name:string, options:Spec, signal:AbortSignal, artifactDir?:string, fixture?:(page:Page)=>Promise<void>, fixtureScripts=false, apmTrace?:TraceSession, deterministic?:DeterministicRun, open?:Page) {
  signal.throwIfAborted();
  const validated=validateBrowser(name,options);
  const {normalized,engine,timeout,device,channel}=validated;
  let config=validated.config;
  const recording=config.recording;
  requireInput(!(recording || artifactDir!==undefined) || !(config.trace || config.har || config.video),
    'Use boolean recording flags instead of recording paths');
  const enabled=recording && (recording.har || recording.video || recording.trace);
  requireInput(!enabled || artifactDir?.trim(),'Browser recording requires a trusted artifact directory');
  const installed=open?undefined:await readyBrowser(name,options,signal);
  // Playwright reports a missing encoder as an uncaught exception from the first page. Refuse before launch.
  if((recording?.video || config.video) && !config.wsEndpoint && !config.provider) {
    const ffmpeg=playwrightExecutable('ffmpeg');
    requireInput(ffmpeg && existsSync(ffmpeg),'Video recording needs the Playwright encoder. Run '+playwrightInstallCommand('ffmpeg'));
  }
  let storage:Promise<string>|undefined;
  function sessionDirectory() {
    requireInput(artifactDir && artifactDir.trim(),'Saving files requires a trusted artifact directory');
    return storage??=recordingDirectory(artifactDir);
  }
  const dir=enabled ? await sessionDirectory() : undefined;
  const trace=dir && recording?.trace ? join(dir,randomUUID()+'.zip') : config.trace;
  const har=dir && recording?.har ? join(dir,randomUUID()+'.har') : config.har;
  const video=dir && recording?.video ? dir : config.video;
  let providerSession:{manager:BrowserSessionManager,id:string}|undefined;
  const releaseProvider=()=>providerSession?providerSession.manager.close(providerSession.id):Promise.resolve();
  if(config.provider&&!open) {
    const id=config.provider;
    if(webDriverOnly.has(id)) throw new SessionError('capability-unsupported',`${id} is WebDriver-only; ${playwrightOnly}`);
    const manager=new BrowserSessionManager(cloudSessionProviders);
    const provider=cloudSessionProviders.find(p=>p.id===id);
    if(!provider) throw new SessionError('provider-unavailable',`No session provider ${id} is registered`);
    if(provider.capabilities().protocols?.playwright===false) throw new SessionError('capability-unsupported',`${id} is WebDriver-only; ${playwrightOnly}`);
    resolveCredentialsRef(config.credentialsRef);
    const session=await manager.launch(id,{browser:normalized,...(config.version?{version:config.version}:{}),...(config.capabilities?{capabilities:config.capabilities}:{}),
      ...(config.credentialsRef?{credentialsRef:config.credentialsRef}:{})},signal);
    providerSession={manager,id:session.id};
    try {
      signal.throwIfAborted();
      requireSelection(session.endpoint||session.cdpEndpoint,'provider returned no Playwright or CDP endpoint');
      config=session.endpoint?{...config,wsEndpoint:session.endpoint}:{...config,cdp:session.cdpEndpoint};
    } catch(error) {await releaseProvider().catch(()=>undefined);throw error;}
  }
  let browser: Browser;
  const launchTimeout=fixture ? Math.max(15000,timeout) : timeout;
  // A page of the caller: its browser and context stay theirs. Closing this session only lets go of them.
  const lent=open?.context().browser()??undefined;
  requireInput(!open||lent,'the open page has no browser to share');
  try {
    browser = lent ? lent : config.cdp ? await chromium.connectOverCDP(config.cdp,{timeout}) :
      config.wsEndpoint ? await engine.connect(config.wsEndpoint,{timeout}) :
        // The CLI owns cancellation and must finish publishing recordings and results before exit.
        await engine.launch({channel:installed?undefined:channel,executablePath:config.executablePath??installed,headless:config.headless ?? true,
          // A cold debug process can take longer than a single fixture operation.
          // Keep the action timeout below on the context and all network reads.
          handleSIGINT:false,handleSIGTERM:false,timeout:launchTimeout});
  } catch (error) {
    if(dir) await discardRecording(dir);
    await releaseProvider().catch(()=>undefined);
    signal.throwIfAborted();
    if (timedOut(error)) {
      const remote=config.cdp || config.wsEndpoint;
      throw new DOMException(`${normalized} ${remote?'connection':'launch'} timed out after ${remote?timeout:launchTimeout} ms. Check browser availability and browser.timeout.`,'TimeoutError');
    }
    throw new Error('Cannot start ' + normalized + (config.cdp || config.wsEndpoint ?
      ' session. Check the browser endpoint and transport.' : '. Check the installed browser and executable path.'));
  }
  let context: BrowserContext | undefined;
  let closing:Promise<void> | undefined;
  let tracing = false;
  const remotePages:Page[]=[];
  async function finishContext() {
    try {
      if (tracing) await context?.tracing.stop({path:trace});
    } finally { if(!open) await context?.close(); }
    // With browserType.connect the video artifact lives on the server until explicitly saved.
    if(video && config.wsEndpoint) {
      for(const tab of await journeyWindows(remotePages)) {
        const recording=tab.video();
        if(!recording) throw Error('Missing remote recording');
        await recording.saveAs(join(video,randomUUID()+'.webm'));
        await recording.delete();
      }
    }
  }
  function close():Promise<void> {
    return closing ??= (async () => {
      signal.removeEventListener('abort',cancel);
      if(open){
        context?.off('page',answerDialogs);
        for(const [tab,onDialog] of lentTabs) tab.off('dialog',onDialog);
      }
      try {
        try { await finishContext(); }
        finally { try { if(!open) await browser.close(); } finally { await releaseProvider(); } }
        if(dir && trace && tracing) {
          await copyFile(trace,join(dir,'trace.zip'),constants.COPYFILE_EXCL);
          await rm(trace);
        }
        if(dir && har && context) await publishHar(dir,har);
      } catch {
        if(dir) await discardRecording(dir);
        throw new Error('Cannot finalize browser session or recording');
      }
    })();
  }
  function cancel() { close().catch(() => { /* close() retains the rejection for the owner */ }); }
  signal.addEventListener('abort',cancel,{once:true});
  let page: Page;
  // Armed answers are FIFO across every window. The first action that can open a prompt claims them,
  // including prompts it raises after returning; they expire when the next such action starts, so a
  // later unrelated prompt is never answered by a stale step. Non-prompting steps leave them armed.
  const dialogs:{mode:string,prompt?:string,claimed?:boolean}[]=[];
  const promptingActions=new Set(['click','doubleClick','contextClick','submit','mouseDown','mouseUp','press','keys','go','back',
    'forward','reload','scriptEval','drag','select','check','uncheck','upload','openWindow','editContent']);
  const unanswered:string[]=[];
  const raised=new Set<string>();
  let known=false;
  const lentTabs:[Page,(dialog:Dialog)=>void][]=[];
  function answerDialogs(tab:Page){
    const onDialog=(dialog:Dialog) => {
      // While a line is compiled, an answer is only for a question that was shown to the provider.
      const text=dialog.message().slice(0,300),next=known&&!raised.has(text)?undefined:dialogs.shift();
      raised.add(text);
      if(!next&&['confirm','prompt'].includes(dialog.type()))unanswered.push(text);
      (next?.mode==='accept'?dialog.accept(next.prompt):dialog.dismiss()).catch(() => { /* already handled or page closed */ });
    };
    tab.on('dialog',onDialog);
    if(open)lentTabs.push([tab,onDialog]);
  }
  try {
    signal.throwIfAborted();
    requireInput(!config.version || browser.version() === config.version,'browser version mismatch');
    context = open ? open.context() : await browser.newContext({
      ...device,
      ...(fixture?{offline:true,serviceWorkers:"block" as const,acceptDownloads:false,javaScriptEnabled:fixtureScripts}:{}),
      viewport:config.viewport ?? device?.viewport,
      locale:config.locale, timezoneId:config.timezone, permissions:config.permissions, proxy:config.proxy,
      baseURL:config.baseURL,
      recordHar:har ? {path:har,content:'omit'} : undefined,
      recordVideo:video ? {dir:video} : undefined
    });
    if(!open) context.setDefaultTimeout(timeout);
    if(video && config.wsEndpoint) context.on('page',tab=>remotePages.push(tab));
    if (trace) {
      await context.tracing.start({snapshots:true,screenshots:true});
      tracing = true;
    }
    context.on('page',answerDialogs);
    if(deterministic) await installDeterminism(context,deterministic);
    page = open ?? await context.newPage();
    if(open) answerDialogs(open);
    if(fixture) await fixture(page);
    signal.throwIfAborted();
  } catch (error) {
    try { await close(); }
    finally { if(dir) await discardRecording(dir); }
    signal.throwIfAborted();
    if (error instanceof BrowserInputError) throw error;
    throw new Error('Cannot create browser context. Check device, recording and locale settings.');
  }
  const session = context;
  const waitForEffects=fixture?Object.assign(async()=>{},{opened:async()=>false}):watchPageRequests(session,signal);
  let frame = page.mainFrame();
  let firstOrigin: string | undefined;
  let layers:HeaderLayer[] = [];
  let intercepting = false;
  const stubbing = !!deterministic?.recordedResponses;
  // Unscoped headers reach the first navigated origin. headerRules reach the URLs they name.
  function overrides(current:HeaderLayer[],url:URL,first:boolean) {
    const set:Record<string,string> = Object.create(null), drop:string[] = [];
    for (const [name,{value,rule}] of composeHeaders(current,url,first)) {
      if (value !== null) set[name] = String(value);
      else if (rule) drop.push(name);
    }
    return {set,drop,changes:drop.length > 0 || Object.keys(set).length > 0};
  }
  function apply(wire:Record<string,string>,{set,drop}:ReturnType<typeof overrides>) {
    const effective = {...wire,...set};
    for (const name of drop) delete effective[name];
    return effective;
  }
  // Playwright routes only the first request of a redirect chain. In Chromium a
  // second DevTools interceptor adds the journey headers to each following hop.
  const hopsSupported = browser.browserType().name() === 'chromium';
  const hopPages = new Map<Page,Promise<void>>();
  let hopping = false, unsupported = false;
  function followRedirects(tab:Page) {
    let attached = hopPages.get(tab);
    if (!attached) hopPages.set(tab,attached = (async () => {
      const cdp = await session.newCDPSession(tab);
      // CORS redirects omit redirectedRequestId but keep the network ID. The value
      // records that the chain left the origin that receives plain headers.
      const seen = new Map<string,boolean>();
      cdp.on('Fetch.requestPaused',event => {
        let headers:{name:string;value:string}[]|undefined;
        const id = event.networkId ?? event.requestId;
        const hop = !!event.redirectedRequestId || seen.has(id);
        const url = new URL(event.request.url);
        const away = (hop && seen.get(id)) || url.origin !== firstOrigin;
        seen.set(id,away);
        if (seen.size > 1000) seen.delete(seen.keys().next().value!);
        const change = hop ? overrides(layers,url,!away) : undefined;
        if (change?.changes) {
          const wire = Object.fromEntries(Object.entries(event.request.headers).map(([k,v]) => [k.toLowerCase(),v]));
          headers = Object.entries(apply(wire,change)).map(([name,value]) => ({name,value}));
        }
        cdp.send('Fetch.continueRequest',{requestId:event.requestId,...(headers && {headers})})
          .catch(() => { /* the page closed or the request was canceled */ });
      });
      await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*'}]});
    })());
    return attached;
  }
  async function setHeaders(input:Record<string,string>|HeaderLayer[]) {
    signal.throwIfAborted();
    const next = Array.isArray(input) ? input : [{headers:input}];
    for (const layer of next) for (const [name,value] of Object.entries(layer.headers)) {
      if (value === null && !layer.match) continue;
      try {
        validateHeaderName(name);
        if (value !== null) validateHeaderValue(name,String(value));
      } catch { throw new BrowserInputError('invalid browser header'); }
      requireInput(!/^(host|connection|content-length|transfer-encoding|cookie|proxy-authorization)$/i.test(name),
        'cannot override a transport or cookie header');
    }
    layers = next;
    const active = layers.some(layer => Object.values(layer.headers).some(v => v !== null || layer.match));
    if (hopsSupported && !hopping && active) {
      hopping = true;
      session.on('page',tab => { followRedirects(tab).catch(() => { /* closed popup */ }); });
      await Promise.all((await journeyWindows(session.pages())).map(followRedirects));
    }
    if (intercepting || (!apmTrace && !active && !stubbing)) return;
    await blockServiceWorkers();
    await session.route('**/*',async route => {
      const request = route.request();
      const current = layers;
      try {
        const url = new URL(request.url());
        if (stubbing && /^https?:$/.test(url.protocol)) {
          // Deterministic replay: the manifest answers, and an unrecorded request never reaches the network.
          const answer = recordedAnswer(deterministic!,request.method(),request.url());
          if (answer) await route.fulfill(answer); else await route.abort();
          return;
        }
        const first = !!firstOrigin && url.origin === firstOrigin;
        const change = overrides(current,url,first);
        const traced = first ? apmTrace : undefined;
        if (!traced && !change.changes && (hopsSupported || !active && !current.some(layer => layer.match))) {
          await route.continue();
          return;
        }
        // Header overrides on route.continue also affect redirects. Limit overrides to a single
        // HTTP hop and let the browser issue any redirected request with its own headers.
        // Playwright returns lowercase header names. Apply authored overrides before
        // sampling each request, including subresources and application fetches.
        const effective=apply(await request.allHeaders(),change);
        const span=traced?.prepare('miniperf-browser',effective);
        const response = await route.fetch({
          headers:span ? {...span.additions,...effective} : effective,
          maxRedirects:0, timeout
        });
        span?.received();
        const location = response.headers().location;
        const next = !hopsSupported && location && response.status() >= 300 && response.status() < 400
          ? new URL(location,url) : undefined;
        if (next && overrides(current,next,first && next.origin === firstOrigin).changes) {
          unsupported = true;
          await response.dispose();
          await route.abort();
          return;
        }
        try { await route.fulfill({response}); }
        finally { await response.dispose(); }
      } catch {
        if (!closing) await route.abort().catch(() => undefined);
      }
    });
    intercepting = true;
  }
  // A service worker answers or re-issues requests where neither interceptor sees them.
  async function blockServiceWorkers() {
    function block() {
      if (typeof ServiceWorkerContainer === 'function') ServiceWorkerContainer.prototype.register = () =>
        Promise.reject(new DOMException('Service workers are blocked while header rules are active','SecurityError'));
    }
    const registered = session.addInitScript(block);
    // The context call also visits a tab that never initialized (see journeyWindows), one tab at a time, and
    // never returns. It still covers new tabs, so the open ones are then registered one by one.
    const open = await journeyWindows(session.pages());
    if (open.length === session.pages().length) await registered;
    else {
      registered.catch(() => { /* the session closed */ });
      await Promise.all(open.map(tab => tab.addInitScript(block)));
    }
    for (const frame of (await journeyWindows(session.pages())).flatMap(tab => tab.frames())) {
      const registered = await frame.evaluate(async () =>
        !!(await globalThis.navigator.serviceWorker?.getRegistrations())?.length).catch(() => false);
      requireInput(!registered,'a service worker is already registered, so headers cannot reach its requests. ' +
        'Declare the headers on the project or scenario so they apply before the first page load');
      await frame.evaluate(block).catch(() => { /* the frame navigated or closed, the init script covers it */ });
    }
  }
  // A context whose scripts are turned off runs no page timers, so the quiet wait below would never end.
  const scripts=new WeakMap<object,boolean>();
  async function scripted(at:Frame) {
    const context=at.page().context();
    if(!scripts.has(context)){
      let timer:ReturnType<typeof setTimeout>|undefined;
      const answered=await Promise.race([at.evaluate(()=>new Promise<boolean>(resolve=>{window.setTimeout(resolve,0,true);})).catch(()=>false),new Promise<boolean>(resolve=>{timer=setTimeout(resolve,2000,false);})]);
      clearTimeout(timer);
      scripts.set(context,answered);
    }
    return scripts.get(context)!;
  }
  const pictures=new Map<string,number>();
  let needsSettle = false;
  async function settle(limit = timeout) {
    if (!needsSettle) return;
    // A previous page can already have fired load before a SPA handler starts another navigation.
    // Wait for a quiet DOM interval, capped for pages with continuous updates.
    const deadline = Date.now()+Math.min(4000,limit);
    do {
      signal.throwIfAborted();
      const remaining = Math.max(1,deadline-Date.now());
      try {
        // The action before has waited for its page as long as a step may. What still loads then does not fail the next step: it looks for itself.
        try {await frame.waitForLoadState('load',{timeout:remaining});}
        catch(error) {if(timedOut(error)) {needsSettle=false;return;}throw error;}
        // Static fixtures disable the page timers used by the SPA observer.
        if(fixture&&!fixtureScripts||!await scripted(frame)){needsSettle=false;return;}
        await frame.evaluate(cap => new Promise<void>(resolve => {
          let quiet:number;
          const observer = new MutationObserver(reset);
          const timer = window.setTimeout(finish,cap);
          function finish() {
            observer.disconnect();
            window.clearTimeout(quiet);
            window.clearTimeout(timer);
            resolve();
          }
          function reset() {
            window.clearTimeout(quiet);
            quiet = window.setTimeout(finish,300);
          }
          observer.observe(document,{subtree:true,childList:true,characterData:true});
          reset();
        }),Math.max(1,deadline-Date.now()));
        needsSettle = false;
        return;
      } catch(error) {
        if (error instanceof Error && error.message.includes('Execution context was destroyed') && !frame.isDetached()) continue;
        throw error;
      }
    } while (Date.now() < deadline);
    throw new BrowserInputError('page navigation did not settle');
  }

  // DOM nodes belong to this session only. Never copy them into variables or provider inputs.
  const bindings=new Map<string,{frame:Frame;node:ElementHandle}>();
  async function eachElement(name:string,selectors:unknown[],visit:(index:number,count:number)=>Promise<void>){
    signal.throwIfAborted();
    await settle();
    const owner=frame;
    const previous=bindings.get(name);
    let nodes:ElementHandle[]=[];
    try {
      const choices=selectors.map(selector=>locator(owner,selector));
      // The first choice gets the implicit wait. Fallbacks inspect the current DOM immediately.
      try {await choices[0].first().waitFor({state:'attached',timeout});}
      catch(error){if(!(timedOut(error)))throw error;}
      for(const choice of choices){
        nodes=await choice.elementHandles();
        if(nodes.length)break;
      }
    } catch {
      signal.throwIfAborted();
      throw Error('Cannot collect browser elements. Check the selector and active frame.');
    }
    try {
      for(const [index,node] of nodes.entries()){
        signal.throwIfAborted();
        bindings.set(name,{frame:owner,node});
        await visit(index,nodes.length);
      }
    } finally {
      if(previous)bindings.set(name,previous);
      else bindings.delete(name);
      await Promise.allSettled(nodes.map(node=>node.dispose()));
    }
  }

  // Everything before the browser delivers input is a safe wait. A hover trial runs Playwright's
  // visibility, stability and hit-target checks without pressing anything (a trial click can leak on Firefox).
  async function ready(action:string,el:Locator|ElementHandle,spec:Spec,deadline:number,limit:number) {
    const enabled=['click','doubleClick','contextClick','check','uncheck','download'].includes(action)||action==='upload'&&spec.chooser===true;
    const trial=enabled||['hover','mouseOver','mouseOut','mouseDown','mouseUp','drag'].includes(action);
    const fill=['type','typeSecret','editContent'].includes(action);
    const probe=()=>({timeout:Math.min(250,remaining(deadline))});
    while(true) {
      signal.throwIfAborted();
      try {
        if(trial) {
          // Playwright skips actionability when the control is already in the requested state.
          if(action==='check'||action==='uncheck') {
            // A page too busy to answer one probe is not a control in the wrong state: ask again instead of waiting in the visibility gate.
            const checked=await el.isChecked(probe()).catch(error=>timedOut(error)?'busy':undefined);
            if(checked===(action==='check')) return;
            if(checked==='busy') throw new errors.TimeoutError('state not readable');
          }
          if(enabled&&!await el.isEnabled(probe())) throw new errors.TimeoutError('disabled');
          // The stability check needs a few animation frames, which a busy page delivers slowly.
          await el.hover({timeout:Math.max(250,remaining(deadline)),trial:true});
          return;
        }
        if(fill||action==='select') {
          if(await el.isVisible()&&await el.isEnabled(probe())&&(action==='select'||await el.isEditable(probe()))) return;
        } else {
          if('waitFor' in el) await el.waitFor({state:'attached',...probe()});
          return;
        }
      } catch(error) {
        if(!(timedOut(error))) throw error;
      }
      if(Date.now()>=deadline) break;
      // remaining() throws once the deadline passes; a stall between the check above and here must still diagnose.
      await delay(Math.max(1,Math.min(50,deadline-Date.now())),undefined,{signal});
    }
    const reason=await diagnose(el,fill);
    throw missed(action,limit,reason);
  }

  async function perform(action:string, raw:unknown, spec:Spec, limit:number, dispatch:()=>void, heal?:HealOptions) {
    const value = isObject(raw) ? undefined : raw;
    const opts = {timeout:limit};
    const stepDeadline=Date.now()+limit;
    const evaluate = (source:unknown) => frame.evaluate(string(source));
    // `required: true` makes a read of something that is not there fail by its name. Without it the step saves no value.
    const found = <T>(read:T):T => {
      requireInput(spec.required===undefined||typeof spec.required==='boolean','"required" is true or false');
      const absent=spec.required===true&&(read===null||read===undefined)?absentRead({[action]:isObject(raw)?spec:value}):undefined;
      if(absent!==undefined)throw noteFailure(new BrowserInputError(absent),{reason:absent});
      return read;
    };
    switch (action) {
      case 'go': {
        const url = address(spec.url ?? value, config.baseURL);
        if (url !== 'about:blank') firstOrigin ??= new URL(url).origin;
        await page.goto(url,opts);
        frame = page.mainFrame();
        return;
      }
      case 'reload': await page.reload(opts); return;
      case 'back': await page.goBack(opts); return;
      case 'forward': await page.goForward(opts); return;
      case 'openWindow': {
        const url = address(spec.target ?? spec.url ?? value,page.url());
        if (url !== 'about:blank') firstOrigin ??= new URL(url).origin;
        page = await session.newPage();
        if (hopping) await followRedirects(page);
        frame = page.mainFrame();
        await page.goto(url,opts);
        return;
      }
      case 'closeWindow': case 'switchWindow': {
        const target = spec.target ?? value;
        // A number is the place of the window, anything else the name the page gave it.
        const find = async(pages:Page[]) => {
          if (target === true || target === undefined) return pages.indexOf(page);
          if (typeof target !== 'string' || /^\s*\d+\s*$/.test(target)) return Number(target);
          const names = await Promise.all(pages.map(tab => tab.evaluate(() => window.name).catch(() => undefined)));
          return names.indexOf(target);
        };
        // A click that opens a tab returns before the tab exists.
        const deadline = Date.now()+limit;
        let pages:Page[], index:number;
        while (true) {
          pages = await journeyWindows(session.pages());
          index = await find(pages);
          if (pages[index] || typeof target === 'boolean' || target === undefined || Date.now() >= deadline) break;
          await delay(50,undefined,{signal});
        }
        requireInput(Number.isInteger(index) && pages[index],'window not found');
        if (action === 'closeWindow') {
          stage=' while closing the window';
          await pages[index].close();
          // A test may end with its last window. The next iteration starts in an empty one, as every test does.
          if (pages.length === 1) page = await session.newPage();
          else if (page === pages[index]) page = (await journeyWindows(session.pages()))[0];
        } else page = pages[index];
        frame = page.mainFrame();
        stage=' while bringing the window to the front';
        await page.bringToFront();
        return;
      }
      case 'switchFrame': {
        const target = spec.target ?? value ?? raw;
        if (target === 'default') frame = page.mainFrame();
        else if (target === 'parent') frame = frame.parentFrame() ?? page.mainFrame();
        else {
          const el = typeof target === 'string' && /^index=\d+$/.test(target) ?
            frame.locator('iframe,frame').nth(Number(target.slice(6))) :
            typeof target === 'string' && target.startsWith('name=') ?
              frame.locator(['iframe','frame'].map(tag=>tag+'[name=' + JSON.stringify(target.slice(5)) + ']').join()) : locator(frame,target);
          const handle = await el.elementHandle(opts);
          requireInput(handle,'frame element not found');
          const child = await handle.contentFrame();
          await handle.dispose();
          requireInput(child,'frame not found');
          frame = child;
        }
        return;
      }
      case 'resizeWindow': case 'maximizeWindow': {
        const {width,height} = action === 'resizeWindow' ? spec :
          await page.evaluate(() => ({width:screen.availWidth,height:screen.availHeight}));
        requireInput(typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0,'invalid window size');
        return page.setViewportSize({width,height});
      }
      case 'pauseFor': return delay(ms(spec.duration ?? value),undefined,{signal});
      case 'screenshot': {
        const filename=spec.path ?? spec.name ?? value;
        const fullPage=spec.fullPage===true;
        if(filename===true || filename===undefined) return page.screenshot({...opts,fullPage});
        requireInput(artifactDir,'Saving screenshots requires a trusted artifact directory');
        requireInput(typeof filename==='string' && /^[a-z0-9_-][a-z0-9_.-]{0,119}\.(png|jpe?g)$/i.test(filename)
          && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(filename),'expected a PNG or JPEG file name');
        const folder=await sessionDirectory();
        requireInput((await lstat(folder)).isDirectory(),'invalid screenshot directory');
        const bytes=await page.screenshot({...opts,fullPage,type:/\.png$/i.test(filename)?'png':'jpeg'});
        // A step that runs again keeps every picture: shop.png, shop-2.png, shop-3.png.
        for(let number=pictures.get(filename)??1;;number++) {
          const name=number===1 ? filename : filename.replace(/(?=\.\w+$)/,'-'+number);
          try { await writeFile(join(folder,name),bytes,{flag:'wx',mode:0o600}); }
          catch(error) {
            if((error as NodeJS.ErrnoException).code==='EEXIST') continue;
            throw new BrowserInputError('cannot save screenshot');
          }
          pictures.set(filename,number+1);
          return bytes;
        }
      }
      case 'dialog': {
        const mode = spec.mode ?? value;
        requireInput(mode === 'accept' || mode === 'dismiss','expected dialog accept or dismiss');
        const prompt = spec.prompt === undefined ? undefined : string(spec.prompt);
        dialogs.push({mode,prompt});
        return;
      }
      case 'storeCookie': return found((await session.cookies(page.url())).find(c => c.name === (spec.cookie ?? value))?.value);
      case 'setCookie': return session.addCookies([{name:string(spec.cookie),value:string(spec.value),url:address(spec.url ?? page.url())}]);
      case 'clearCookies': return session.clearCookies();
      case 'storeUrl': return spec.queryParam === undefined ? page.url() : found(new URL(page.url()).searchParams.get(string(spec.queryParam)));
      case 'storeTitle': return page.title();
      case 'storeStorage': {
        requireInput(spec.area === 'local' || spec.area === 'session','expected local or session storage');
        return found(await frame.evaluate(({area,key}) => (area === 'local' ? localStorage : sessionStorage).getItem(key),{area:spec.area,key:string(spec.key)}));
      }
      case 'echoString': return string(spec.text ?? value);
      case 'storeString': return string(spec.value ?? value);
      case 'storeEval': return evaluate(spec.expression ?? value);
      case 'scriptEval': {
        // The page catches what the script throws, which no error of Playwright passes through.
        const result=await evaluate('(async()=>{try{return {value:await (() => {' + string(spec.code ?? value) +
          '\n})()};}catch(error){try{return {thrown:String(error?.message??error).slice(0,10000)};}catch{return {thrown:""};}}})()') as {value?:unknown;thrown?:string};
        if(result.thrown!==undefined)throw scriptThrew(result.thrown);
        return result.value;
      }
      case 'assertEval': {
        // With a time of its own the check repeats until it holds, as the checks of the page do.
        if (spec.timeout !== undefined) return checkUntil(async () => !!await evaluate(spec.expression ?? value),limit,signal,()=>({reason:'script assertion failed',field:'browser'}));
        if (!await evaluate(spec.expression ?? value)) mismatch();
        return;
      }
      case 'assertTitle': {
        const expected = string(spec.expected ?? value);
        let found='';
        return checkUntil(async () => (found=await page.title()) === expected,limit,signal,
          ()=>({reason:'text differs',field:'browser',expected,actual:found}));
      }
      case 'assertPageContains': {
        const input = {text:string(spec.text ?? value),regex:spec.match === 'regex',ignoreCase:spec.ignoreCase === true};
        return checkUntil(async () => (await frame.evaluate(({text,regex,ignoreCase}) => {
          const content = document.body.innerText;
          return regex ? new RegExp(text,ignoreCase ? 'i':'').test(content) :
            ignoreCase ? content.toLowerCase().includes(text.toLowerCase()) : content.includes(text);
        },input)) !== (spec.negate === true),limit,signal,
          ()=>({reason:spec.negate===true?'unwanted text found':'expected text not found',field:'browser',expected:input.text}));
      }
      case 'drag': {
        const source = await pick(frame,spec.source,limit,action);
        const target=await pick(frame,spec.target,limit,action);
        const point=(position:unknown)=>{
          if(position===undefined) return undefined;
          requireInput(isObject(position)&&Number.isFinite(position.x)&&Number.isFinite(position.y),'expected a drag position with x and y');
          return {x:Number(position.x),y:Number(position.y)};
        };
        const sourcePosition=point(spec.sourcePosition),targetPosition=point(spec.targetPosition);
        if(spec.points!==undefined) {
          requireInput(Array.isArray(spec.points)&&spec.points.length>1&&spec.points.length<=2002,'expected drag points as a list of x and y');
          const [first,...rest]=(spec.points as unknown[]).map(value=>point(value??null)!);
          await ready(action,source,spec,stepDeadline,limit);
          opts.timeout=Math.max(250,stepDeadline-Date.now());
          dispatch();
          // A stroke follows its own path inside source, so it needs the raw mouse.
          await source.hover({...opts,position:first});
          const box=(await source.boundingBox())!,mouse=frame.page().mouse;
          await mouse.down();
          try {for(const {x,y} of rest) await mouse.move(box.x+x,box.y+y);}
          finally {await mouse.up();}
          return;
        }
        // Check both at once: a slow but usable source must not spend the budget before the target is looked at.
        // A usable but slow end only reads "covered or moving"; report the other end's definite cause instead.
        const failed=(await Promise.allSettled([ready(action,source,spec,stepDeadline,limit),ready(action,target,spec,stepDeadline,limit)]))
          .flatMap(check=>check.status==='rejected'?[check.reason]:[]);
        if(failed.length) throw failed.find(error=>!String(error?.message).includes('(covered or moving)'))??failed[0];
        opts.timeout=Math.max(250,stepDeadline-Date.now());
        dispatch();
        // Libraries that start a drag after a few pixels need more than one move.
        return source.dragTo(target,{...opts,...(sourcePosition||targetPosition?{sourcePosition,targetPosition,steps:10}:{})});
      }
    }

    // Check the destination before the click, which cannot be taken back.
    let destination='';
    if(action==='download') {
      requireInput(downloadName(spec.file),'expected a download file name without directories');
      destination=join(await sessionDirectory(),spec.file);
      requireInput(!await lstat(destination).catch(()=>false),'download already exists');
    }

    const waiting = action === 'waitFor' || action === 'wait';
    if(waiting && spec.message !== undefined){
      const words=string(spec.message);
      return checkUntil(async()=>(await shownTexts(page)).some(text=>saysMessage(text,words)),limit,signal);
    }
    let target = spec.locators ?? spec.target ?? spec.selector ?? raw;
    // `text` beside another selector is what `keys` and `press` type.
    if((action==='keys'||action==='press')&&isObject(raw)&&target===raw&&keys.some(key=>key!=='text'&&raw[key]!==undefined)) target={...raw,text:undefined};
    let el!:Locator|ElementHandle;
    let checked=false; // array targets were already probed by readyAlternative
    let picker=false;
    if(isObject(target)&&Object.hasOwn(target,'element')){
      const binding=bindings.get(string(target.element));
      requireInput(binding && binding.frame===frame,'element loop binding is unavailable in this frame');
      requireInput(!Object.hasOwn(target,'by')&&!keys.some(key=>Object.hasOwn(target,key)&&key!=='text'),'ambiguous element target');
      if(!waiting)requireInput(await binding.node.evaluate(node=>node.isConnected),'element detached during iteration');
      el=binding.node;
    } else {
      const condition=waiting ? string(spec.condition ?? 'visible') : undefined;
      const click=['click','doubleClick','contextClick','download'].includes(action);
      const fill=['type','typeSecret','editContent'].includes(action);
      // Typing into a file input gives it the file, also where the page hides the input.
      if(heal?.typedFile!==undefined&&!heal.narrow&&!heal.full) {
        const input=(Array.isArray(target) ? alternatives(frame,target).reduce((first,other)=>first.or(other)) : locator(frame,target)).first();
        picker=await input.evaluate(isFile,undefined,opts).catch(error=>{throw timedOut(error)&&!signal.aborted ? missed(action,limit,'not found') : error;});
        if(picker) {
          requireInput(heal.typedFile!==false,'write the name of a project file in the step itself, a file input takes no variable');
          while(!await input.isEnabled(opts)&&Date.now()<stepDeadline-250) await delay(50,undefined,{signal});
          opts.timeout=Math.max(250,stepDeadline-Date.now());
        }
        el=input;
      }
      if(picker) checked=true;
      else if(Array.isArray(target) && (click || fill || condition==='clickable' || condition==='notclickable')) {
        const deadline=stepDeadline;
        const mode=fill ? 'fill' : condition==='notclickable' ? 'notclickable' : 'click';
        if(waiting) {
          await readyAlternative(frame,target,mode,deadline,signal);
          return;
        }
        // A list where nothing gets ready says why, as one selector does. Nothing was sent.
        const why=async(error:unknown)=>{
          if(!timedOut(error)||signal.aborted)throw error;
          for(const choice of alternatives(frame,target))if(await choice.count().catch(()=>0))throw missed(action,limit,await diagnose(choice.first(),fill));
          throw missed(action,limit,'not found');
        };
        // The first locator is the intent; later ones are semantic alternatives. A step without a
        // policy keeps today's behaviour: any pinned alternative resolves silently.
        const ladder={targets:target,narrow:heal?.narrow,full:heal?.full,pinned:async()=>{
          let index=0;
          try {
            const ready=await readyAlternative(frame,target,mode,deadline,signal,at=>{index=at;});
            return ready&&{element:ready,index};
          } catch(error) {
            // Without a provider rung, exhaustion keeps its deadline error.
            if(timedOut(error)&&!signal.aborted&&(heal?.narrow||heal?.full)) return;
            return why(error);
          }
        }};
        let element:Locator|ElementHandle;
        if(heal) {
          const found=await resolveWithFallback(ladder,heal,{isAssert:false,fail:message=>new BrowserInputError(message),onHeal:heal.onHeal});
          // The runtime decision loop already performed the action, so there is nothing left to dispatch.
          if(found.performed) return;
          element=found.element!;
        } else {
          const ready=await readyAlternative(frame,target,mode,deadline,signal).catch(why);
          requireInput(ready,'missing actionable target');
          element=ready;
        }
        // A provider rung can resolve after the pinned search spent its deadline.
        opts.timeout=Date.now()<deadline?remaining(deadline):limit;
        checked=true;
        el=element;
      } else el=await pick(frame,target,limit,action,condition);
    }
    // A selector probe can safely time out. Once handed to Playwright a
    // mutation may have succeeded even if its acknowledgement never arrives.
    if(!waiting && !action.startsWith('assert') && !action.startsWith('store') && action!=='read') {
      const coverable=!picker&&underCover.has(action)&&!(config.frameOrigin&&frame!==page.mainFrame());
      // The checks below say what is wrong with a target; most targets need none of them.
      const pressing=action==='submit' ? 'submit' : action==='keys'||action==='press' ? 'press' : undefined;
      const state=coverable ? await lookAt(el,['type','typeSecret','editContent'].includes(action) ? 'fill' : pressing).catch(()=>'covered' as const) : undefined;
      if(!checked&&state!=='ready') await ready(action,el,spec,stepDeadline,limit);
      if(state==='covered') await uncovered(el,pressing,Math.min(Date.now()+coverWait,stepDeadline-250),signal);
      if(!checked||coverable) opts.timeout=Math.max(250,stepDeadline-Date.now());
      dispatch();
    }
    switch (action) {
      // Firefox reports a click that closes its own window as failed. The click did happen.
      case 'click': return el.click(opts).catch(error => { if(!page.isClosed()) throw error; });
      case 'download': {
        const started=page.waitForEvent('download',opts);
        started.catch(()=>{}); // A failed click reports its own error.
        await el.click(opts);
        const download=await started;
        const partial=destination+'.'+randomUUID()+'.partial';
        try {
          await download.saveAs(partial);
          await chmod(partial,0o600);
          await copyFile(partial,destination,constants.COPYFILE_EXCL);
        } finally { await rm(partial,{force:true}); }
        return (await lstat(destination)).size;
      }
      case 'doubleClick': return el.dblclick(opts);
      case 'contextClick': return el.click({...opts,button:'right'});
      case 'mouseDown': await el.hover(opts); return page.mouse.down();
      case 'mouseUp': await el.hover(opts); return page.mouse.up();
      case 'hover': case 'mouseOver': return el.hover(opts);
      case 'mouseOut': await el.hover(opts); return page.mouse.move(0,0);
      case 'scroll': return el.scrollIntoViewIfNeeded(opts);
      case 'check': return el.check(opts);
      case 'uncheck': return el.uncheck(opts);
      case 'submit': {
        function submit(e:Node) {
          const form = e instanceof HTMLFormElement ? e : (e as HTMLInputElement).form ?? (e instanceof Element ? e.closest('form') : undefined);
          if (form) form.requestSubmit();
          else (e as HTMLElement).click();
        }
        return 'waitFor' in el ? el.evaluate(submit) : frame.evaluate(submit,el);
      }
      case 'type': case 'typeSecret': case 'editContent': {
        const text=string(spec.by ? spec.text : spec.value ?? spec.text);
        if(config.frameOrigin && frame!==page.mainFrame())return fillFrame(el,config.frameOrigin,firstOrigin,text,opts.timeout,action==='editContent');
        if(picker) return el.setInputFiles(heal!.typedFile as string|string[],opts);
        if(spec.keystrokes===true&&action!=='editContent') {
          if(await ask(el,pickerType,undefined,opts.timeout)) {
            try {return await el.fill(text,opts);}
            catch(error) {if(!/malformed value/i.test(String((error as Error)?.message))) throw error;}
          }
          // Emptying a field presses a key in it, so an empty one is left alone.
          if(await ask(el,valueOf,undefined,opts.timeout).catch(()=>undefined)!=='') await el.fill('',opts);
          return typeKeys(el,text,opts.timeout);
        }
        // Firefox fills newlines into editable content as spaces unless it keeps white space, so type the line breaks.
        if(action==='editContent'&&text.includes('\n')&&await (el as {evaluate(read:(node:HTMLElement)=>boolean):Promise<boolean>}).evaluate(node=>node.isContentEditable)) {
          const [first,...rest]=text.split('\n');
          await el.fill(first,opts);
          // Shift+Enter breaks the line without submitting where Enter sends.
          for(const line of rest) {await el.press('Shift+Enter',opts);if(line)await page.keyboard.insertText(line);}
          return;
        }
        return el.fill(text,opts);
      }
      case 'keys': case 'press': {
        requireInput((spec.key===undefined)!==(spec.text===undefined),'expected a key or a text');
        await ask(el,caretToEnd,undefined,opts.timeout);
        return spec.text===undefined ? el.press(string(spec.key),opts) : typeKeys(el,string(spec.text),opts.timeout);
      }
      case 'select': {
        const chosen=spec.option ?? spec.value;
        if(Array.isArray(chosen)) return el.selectOption(chosen.map(string),opts);
        // People choose by the text they see. The value of another option may be the same word.
        const words=string(chosen);
        const seen=await ask(el,(node,text)=>node instanceof HTMLSelectElement&&[...node.options].some(option=>option.label===text),words,opts.timeout);
        return el.selectOption(seen ? {label:words} : words,opts);
      }
      case 'upload': {
        const files=Array.isArray(spec.files) ? spec.files.map(string) : string(spec.file ?? spec.path);
        if(spec.chooser!==true) return el.setInputFiles(files,opts);
        // The input is not on the page: click what opens the picker and answer it.
        const [chooser]=await Promise.all([frame.page().waitForEvent('filechooser',{timeout:opts.timeout}),el.click(opts)]);
        return chooser.setFiles(files,opts);
      }
      case 'storeValue': return ask(el,valueOf,undefined,opts.timeout);
      case 'storeText': return el.innerText(opts);
      case 'storeAttribute': return found(await el.getAttribute(string(spec.attribute),opts));
      case 'read': return spec.attribute ? el.getAttribute(string(spec.attribute),opts) : el.innerText(opts);
      case 'assertText': case 'assertValue': {
        const normalize = (s:string) => s.replace(/\s+/g,' ').trim();
        const expected = normalize(string(spec.expected));
        let found:string|undefined,hidden=false;
        return checkUntil(async () => (found=normalize(await (action === 'assertText' ? el.innerText(opts) : ask(el,valueOf,undefined,opts.timeout)))) === expected,limit,signal,
          ()=>({reason:'text differs',field:'browser',expected,actual:found,sensitive:hidden}))
          .catch(async error => {
            // The value of a password field stays hidden.
            if(action==='assertValue') {
              // Null is a field without the attribute. A type that cannot be read hides a value already taken.
              const type=await el.getAttribute('type',{timeout:250}).catch(()=>undefined);
              if(type===undefined?found!==undefined:type?.toLowerCase()==='password') hidden=true;
            }
            if(hidden) noteFailure(error,{sensitive:true});
            if(timedOut(error)&&found===undefined&&await diagnose(el,false)==='not found')
              noteFailure(error,{reason:'element not found'});
            throw error;
          });
      }
      case 'wait': case 'waitFor': {
        const condition = string(spec.condition ?? 'visible');
        if (condition === 'clickable' || condition === 'notclickable') {
          const deadline=Date.now()+limit;
          const probe=()=>({timeout:Math.min(250,remaining(deadline))});
          while(true) {
            signal.throwIfAborted();
            let ready=false;
            try {
              if(await el.isEnabled(probe())) {
                await el.hover({...probe(),trial:true});
                ready=true;
              }
              if(ready===(condition==='clickable')) return;
            } catch(error) {
              if(!(timedOut(error)) || Date.now()>=deadline) throw error;
              // A probe timeout is inconclusive, including the final partial probe
              // just before the deadline. Require evidence before a negative wait passes.
              if(condition==='notclickable') {
                const blocked='evaluateAll' in el
                  ? await el.evaluateAll(obstructed)
                  : await frame.evaluate(obstructed,[el]);
                if(blocked) return;
              }
            }
            await delay(Math.min(50,remaining(deadline)),undefined,{signal});
          }
        }
        const states = {present:'attached',visible:'visible',notpresent:'detached',notvisible:'hidden'} as const;
        requireInput(Object.hasOwn(states,condition),'unknown wait condition');
        const state=states[condition as keyof typeof states];
        if('waitFor' in el)return el.waitFor({...opts,state});
        if(state==='visible'||state==='hidden')return el.waitForElementState(state,opts);
        return checkUntil(()=>el.evaluate((node,attached)=>node.isConnected===attached,state==='attached'),limit,signal);
      }
      default: throw new BrowserInputError('Unsupported browser action');
    }
  }

  function checkRedirects() {
    if (!unsupported) return;
    unsupported = false;
    throw new Error('Header rules cannot follow a browser redirect in '+browser.browserType().name()+
      '. The redirected request was blocked. Use a Chromium browser or open the destination directly.');
  }
  // The page keeps the messages that an action brings up, also on the page it opens. Only a test that checks one pays for it.
  let remembering=false;
  async function rememberMessages(){remembering=true;await session.addInitScript(rememberTexts,false);}
  const remember=async()=>{if(remembering)await page.evaluate(rememberTexts,true).catch(()=>{});};
  // Names the unbounded call that is running, so an expired deadline says which one hung.
  let stage='';
  async function execute(step:Spec,scope?:Spec,heal?:HealOptions):Promise<unknown> {
    stage='';
    signal.throwIfAborted();
    requireInput(!closing,'browser session closed');
    const names = Object.keys(step).filter(k => actions.has(k));
    const action = typeof step.action === 'string' ? step.action : names[0];
    requireInput(actions.has(action) && (step.action !== undefined || names.length === 1),'Unsupported or ambiguous browser action');
    const raw = step.action === undefined ? step[action] : step;
    const spec = isObject(raw) ? raw : {};
    const access=scriptAccess(step);
    let changes:Awaited<ReturnType<typeof pageScript>>|undefined;
    const limit = spec.timeout === undefined ? timeout : ms(spec.timeout);
    const read = action === 'read' || action.startsWith('store') || action.startsWith('assert') || action === 'screenshot';
    const budget = (action === 'pauseFor' ? ms(spec.duration ?? raw) : limit) + 1000 + (read ? Math.min(limit,4000) : 0);
    let timer: NodeJS.Timeout | undefined;
    let dispatched=false,expired=false;
    let expire=()=>{};
    // The search for the element may use up the time of the step. A repair by the model has limits of its own, so the clock stops meanwhile.
    const untimed=(rung:HealOptions['full'])=>rung&&(async(attempt:number)=>{
      clearTimeout(timer);
      try {return await rung(attempt);}
      finally {timer=setTimeout(expire,budget);}
    });
    const repair=heal&&{...heal,narrow:untimed(heal.narrow),full:untimed(heal.full)};
    try {
      const result=await Promise.race([
        (async () => {
          if (apmTrace && !intercepting) await setHeaders(layers);
          if (promptingActions.has(action)) {
            for (let i = dialogs.length; i-- > 0;) if (dialogs[i].claimed) dialogs.splice(i, 1);
            for (const armed of dialogs) armed.claimed = true;
          }
          const until=performance.now()+limit;
          if (read) await settle(limit);
          // A script runs once and in one page: not in the one that is just leaving. A page that keeps loading does not hold it back for longer than its time.
          else if(action==='scriptEval'&&needsSettle){
            await waitForEffects.opened(frame,until);
            await frame.waitForLoadState('load',{timeout:Math.max(1,until-performance.now())}).catch(error=>{if(!timedOut(error)) throw error;});
          }
          if (!read && !['wait','waitFor','dialog','pauseFor'].includes(action)) needsSettle = true;
          if(promptingActions.has(action)||['type','typeSecret','hover'].includes(action)) await remember();
          if(access){
            requireInput(scope!==undefined,'script variables require a test');
            const run=async()=>changes=await pageScript(frame,action,string(action==='scriptEval'?spec.code:spec.expression),access,scope,until,end=>waitForEffects.opened(frame,end));
            await run();
            if(action==='assertEval'&&!changes!.ok){
              if(spec.timeout===undefined)mismatch();
              await checkUntil(async()=>(await run()).ok,limit,signal,()=>({reason:'script assertion failed',field:'browser'}));
            }
            return changes!.value;
          }
          return perform(action,raw,spec,limit,()=>{dispatched=true;},repair);
        })(),
        new Promise<never>((_,reject) => {
          expire=() => {
            expired=true;
            cancel();
            reject(new BrowserInputError('deadline exceeded'+stage+', session closed'));
          };
          timer = setTimeout(expire,budget);
        })
      ]);
      clearTimeout(timer);
      await waitForEffects(frame,action,undefined,limit);
      signal.throwIfAborted();
      checkRedirects();
      changes?.commit();
      return result;
    } catch (error) {
      checkRedirects();
      if(dispatched&&(expired||!(error instanceof BrowserInputError))||
         action==='scriptEval'&&(expired||signal.aborted||!browser.isConnected()))
        throw new DOMException('Browser '+action+': outcome uncertain. Check effects before retrying.','UncertainError');
      signal.throwIfAborted();
      // Playwright call logs contain arguments, including typed secrets and URLs.
      if (error instanceof Error && error.name === 'AssertionError') throw error;
      // Raised before anything was sent: its text is already safe and final.
      if (error instanceof DOMException && error.name === 'TimeoutError' && (error as {safeMessage?:boolean}).safeMessage === true) throw error;
      // Playwright refuses to pick one of several equal elements. The message says so and the caller can tell it from other failures.
      const several=/strict mode violation/i.test(String((error as Error)?.message));
      const left=runsScript(step)&&leftPage(error);
      const message = error instanceof BrowserInputError || error instanceof UnknownScriptVariable ? error.message :
        timedOut(error) ? 'timed out after ' + limit + 'ms' :
        !browser.isConnected() ? 'browser disconnected' : several ? 'several elements match the target, use a selector that finds one' :
        left ? 'the page changed while the script ran, so it may have run only in part. Wait for the new page before the script' : 'failed, check the page and selector';
      const detail='Browser ' + action + ': ' + message;
      const cause=several?'several elements match the target':left?'the page changed while the script ran':error instanceof Error&&networkReason(error.message);
      const reason=failureOf(error)??(cause?{reason:cause}:undefined);
      if(expired||timedOut(error))throw noteFailure(new DOMException(detail,'TimeoutError'),reason);
      // An action on a connected browser is a failed step. A lost browser or a closed session is not.
      throw noteFailure(Object.assign(new Error(detail),browser.isConnected()&&!closing&&{responseCode:'BROWSER_ACTION_FAILED'},several&&{targetState:'several'}),reason);
    } finally { clearTimeout(timer); }
  }
  // A locator can transparently retarget after a render. A live provider
  // decision applies only to the element observed before inference.
  async function clickObserved(element:ElementHandle) {
    signal.throwIfAborted();
    needsSettle=true;
    await remember();
    try {await element.click({timeout});await waitForEffects(frame,'click');}
    catch {signal.throwIfAborted(); throw Error('Unavailable or changed live target. Check effects before retrying.');}
  }
  if (stubbing) await setHeaders([]);
  return {get page() { return page; }, asked:()=>unanswered.splice(0),disarm:()=>{known=false;return dialogs.splice(0).length;},onlyKnown:(only:boolean)=>{known=only;}, get closed() { return !!closing; }, get lost() { return !closing&&!browser.isConnected(); }, execute, rememberMessages, eachElement, settle, async markChanged(action:string,budget:number){needsSettle=true;await waitForEffects(page.mainFrame(),action,budget);}, setHeaders, clickObserved, close};
}
