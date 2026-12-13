import {pageScript,scriptAccess} from './script-vars.js';
import {watchPageRequests} from './pending.js';
import type {TraceSession} from './trace.js';
import {randomUUID} from 'node:crypto';
import {constants, copyFile, lstat, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join, parse, resolve, sep} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {validateHeaderName, validateHeaderValue} from 'node:http';
import {chromium, devices, errors, firefox, webkit, type Browser, type ElementHandle, type BrowserContext, type Frame, type Locator, type Page} from 'playwright-core';
import {optionsSchema,browserActions} from './declarations.js';
import {resolvedDuration} from './variables.js';
import {isObject} from '../plan.js';

type Spec = Record<string, unknown>;
const actions = new Set<string>(browserActions);

export function isBrowserStep(step: Spec): boolean {
  return typeof step.action === 'string' ? actions.has(step.action) : Object.keys(step).some(k => actions.has(k));
}

class BrowserInputError extends Error {}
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
function locator(frame: Frame, target: unknown): Locator {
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
  return target.map(s=>locator(frame,s));
}

async function pick(frame: Frame, target: unknown, timeout: number, wait?:string): Promise<Locator> {
  if (!Array.isArray(target)) return locator(frame,target);
  const choices = alternatives(frame,target);
  const any = choices.reduce((first,other) => first.or(other));
  // Filter before first(): a hidden DOM sibling must not mask a visible alternative.
  if (wait==='visible'||wait==='notvisible') return any.filter({visible:true}).first();
  if (wait!==undefined) return any.first();
  await any.first().waitFor({state:'attached',timeout});
  for (const choice of choices) if (await choice.count()) return choice.first();
  throw new BrowserInputError('selector detached before action');
}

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

// Probe in authored order. Only trial interactions can fail over; once dispatched,
// a real click or fill must never be replayed against a different element.
async function readyAlternative(frame:Frame,targets:unknown[],mode:'click'|'fill'|'notclickable',
  deadline:number,signal:AbortSignal):Promise<Locator|undefined> {
  const choices=alternatives(frame,targets).map(choice=>choice.filter({visible:true}));
  const probe=()=>({timeout:Math.min(250,remaining(deadline))});
  retry: while(true) {
    signal.throwIfAborted();
    let ready:Locator|undefined;
    search: for(const choice of choices) {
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
          break search;
        } catch(error) {
          if(!(error instanceof errors.TimeoutError) || Date.now()>=deadline) throw error;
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

function mismatch(): never {
  const error = new Error('browser assertion did not match');
  error.name = 'AssertionError';
  throw error;
}

async function checkUntil(check:()=>Promise<boolean>, timeout:number, signal:AbortSignal) {
  const deadline = Date.now() + timeout;
  while (!await check()) {
    if (Date.now() >= deadline) mismatch();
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
        response:{...sizes(response),status:response.status,statusText:'',redirectURL:'',
          content:{size:response.content.size,mimeType:response.content.mimeType.split(';')[0]}}
      });
    }
    await writeFile(join(dir,'network.har'),JSON.stringify({
      log:{version:log.version,creator:log.creator,entries}
    }),{flag:'wx',mode:0o600});
  } finally { await rm(raw,{force:true}); }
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
  requireSelection(!(config.cdp && config.wsEndpoint),'choose one remote browser transport');
  requireSelection(!(config.cdp || config.wsEndpoint) || !(config.executablePath || config.headless !== undefined),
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

export async function launchBrowser(name:string, options:Spec, signal:AbortSignal, artifactDir?:string, fixture?:(page:Page)=>Promise<void>, fixtureScripts=false, apmTrace?:TraceSession) {
  signal.throwIfAborted();
  const {normalized,engine,config,timeout,device,channel}=validateBrowser(name,options);
  const recording=config.recording;
  requireInput(!(recording || artifactDir!==undefined) || !(config.trace || config.har || config.video),
    'Use boolean recording flags instead of recording paths');
  const enabled=recording && (recording.har || recording.video || recording.trace);
  requireInput(!enabled || artifactDir?.trim(),'Browser recording requires a trusted artifact directory');
  let storage:Promise<string>|undefined;
  function sessionDirectory() {
    requireInput(artifactDir && artifactDir.trim(),'Saving files requires a trusted artifact directory');
    return storage??=recordingDirectory(artifactDir);
  }
  const dir=enabled ? await sessionDirectory() : undefined;
  const trace=dir && recording?.trace ? join(dir,randomUUID()+'.zip') : config.trace;
  const har=dir && recording?.har ? join(dir,randomUUID()+'.har') : config.har;
  const video=dir && recording?.video ? dir : config.video;
  let browser: Browser;
  const launchTimeout=fixture ? Math.max(15000,timeout) : timeout;
  try {
    browser = config.cdp ? await chromium.connectOverCDP(config.cdp,{timeout}) :
      config.wsEndpoint ? await engine.connect(config.wsEndpoint,{timeout}) :
        // The CLI owns cancellation and must finish publishing recordings and results before exit.
        await engine.launch({channel,executablePath:config.executablePath,headless:config.headless ?? true,
          // A cold debug process can take longer than a single fixture operation.
          // Keep the action timeout below on the context and all network reads.
          handleSIGINT:false,handleSIGTERM:false,timeout:launchTimeout});
  } catch (error) {
    if(dir) await discardRecording(dir);
    signal.throwIfAborted();
    if (error instanceof errors.TimeoutError) {
      const remote=config.cdp || config.wsEndpoint;
      throw new Error(`${normalized} ${remote?'connection':'launch'} timed out after ${remote?timeout:launchTimeout} ms. Check browser availability and browser.timeout.`);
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
    } finally { await context?.close(); }
    // With browserType.connect the video artifact lives on the server until explicitly saved.
    if(video && config.wsEndpoint) {
      for(const tab of remotePages) {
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
      try {
        try { await finishContext(); }
        finally { await browser.close(); }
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
  try {
    signal.throwIfAborted();
    requireInput(!config.version || browser.version() === config.version,'browser version mismatch');
    context = await browser.newContext({
      ...device,
      ...(fixture?{offline:true,serviceWorkers:"block" as const,acceptDownloads:false,javaScriptEnabled:fixtureScripts}:{}),
      viewport:config.viewport ?? device?.viewport,
      locale:config.locale, timezoneId:config.timezone, permissions:config.permissions, proxy:config.proxy,
      baseURL:config.baseURL,
      recordHar:har ? {path:har,content:'omit'} : undefined,
      recordVideo:video ? {dir:video} : undefined
    });
    context.setDefaultTimeout(timeout);
    if(video && config.wsEndpoint) context.on('page',tab=>remotePages.push(tab));
    if (trace) {
      await context.tracing.start({snapshots:true,screenshots:true});
      tracing = true;
    }
    page = await context.newPage();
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
  const waitForEffects=fixture?async()=>{}:watchPageRequests(session,signal);
  let frame = page.mainFrame();
  let firstOrigin: string | undefined;
  let headers:Record<string,string> = Object.create(null);
  let intercepting = false;
  async function setHeaders(input:Record<string,string>) {
    signal.throwIfAborted();
    const next:Record<string,string> = Object.create(null);
    for (const [name,value] of Object.entries(input)) {
      try {
        validateHeaderName(name);
        validateHeaderValue(name,value);
      } catch { throw new BrowserInputError('invalid browser header'); }
      requireInput(!/^(host|connection|content-length|transfer-encoding|cookie|proxy-authorization)$/i.test(name),
        'cannot override a transport or cookie header');
      next[name.toLowerCase()] = value;
    }
    headers = next;
    if (intercepting || (!apmTrace && !Object.keys(headers).length)) return;
    await session.route('**/*',async route => {
      const request = route.request();
      const current = headers;
      try {
        if ((!apmTrace && !Object.keys(current).length) || !firstOrigin || new URL(request.url()).origin !== firstOrigin) {
          await route.continue();
          return;
        }
        // Header overrides on route.continue also affect redirects. Limit overrides to a single
        // HTTP hop and let the browser issue any redirected request with its own headers.
        // Playwright returns lowercase header names. Apply authored overrides before
        // sampling each request, including subresources and application fetches.
        const effective={...await request.allHeaders(),...current};
        const span=apmTrace?.prepare('miniperf-browser',effective);
        const response = await route.fetch({
          headers:span ? {...span.additions,...effective} : effective,
          maxRedirects:0, timeout
        });
        span?.received();
        try { await route.fulfill({response}); }
        finally { await response.dispose(); }
      } catch {
        if (!closing) await route.abort().catch(() => undefined);
      }
    });
    intercepting = true;
  }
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
        await frame.waitForLoadState('load',{timeout:remaining});
        // Static fixtures disable the page timers used by the SPA observer.
        if(fixture&&!fixtureScripts){needsSettle=false;return;}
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
      catch(error){if(!(error instanceof errors.TimeoutError))throw error;}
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

  async function perform(action:string, raw:unknown, spec:Spec, limit:number) {
    const value = isObject(raw) ? undefined : raw;
    const opts = {timeout:limit};
    const evaluate = (source:unknown) => frame.evaluate(string(source));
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
        frame = page.mainFrame();
        await page.goto(url,opts);
        return;
      }
      case 'closeWindow': case 'switchWindow': {
        const pages = session.pages();
        const target = spec.target ?? value;
        const index = target === true || target === undefined ? pages.indexOf(page) : Number(target);
        requireInput(Number.isInteger(index) && pages[index],'window not found');
        if (action === 'closeWindow') {
          requireInput(pages.length > 1,'cannot close last window');
          await pages[index].close();
          if (page === pages[index]) page = session.pages()[0];
        } else page = pages[index];
        frame = page.mainFrame();
        await page.bringToFront();
        return;
      }
      case 'switchFrame': {
        const target = spec.target ?? value ?? raw;
        if (target === 'default') frame = page.mainFrame();
        else if (target === 'parent') frame = frame.parentFrame() ?? page.mainFrame();
        else {
          const el = typeof target === 'string' && /^index=\d+$/.test(target) ?
            frame.locator('iframe').nth(Number(target.slice(6))) :
            typeof target === 'string' && target.startsWith('name=') ?
              frame.locator('iframe[name=' + JSON.stringify(target.slice(5)) + ']') : locator(frame,target);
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
        try { await writeFile(join(folder,filename),bytes,{flag:'wx',mode:0o600}); }
        catch(error) {
          throw new BrowserInputError((error as NodeJS.ErrnoException).code==='EEXIST'
            ? 'screenshot already exists' : 'cannot save screenshot');
        }
        return bytes;
      }
      case 'dialog': {
        const mode = spec.mode ?? value;
        requireInput(mode === 'accept' || mode === 'dismiss','expected dialog accept or dismiss');
        const prompt = spec.prompt === undefined ? undefined : string(spec.prompt);
        page.once('dialog',dialog => mode === 'accept' ? dialog.accept(prompt) : dialog.dismiss());
        return;
      }
      case 'storeCookie': return (await session.cookies(page.url())).find(c => c.name === (spec.cookie ?? value))?.value;
      case 'setCookie': return session.addCookies([{name:string(spec.cookie),value:string(spec.value),url:address(spec.url ?? page.url())}]);
      case 'clearCookies': return session.clearCookies();
      case 'storeUrl': return spec.queryParam === undefined ? page.url() : new URL(page.url()).searchParams.get(string(spec.queryParam));
      case 'storeTitle': return page.title();
      case 'storeStorage': {
        requireInput(spec.area === 'local' || spec.area === 'session','expected local or session storage');
        return frame.evaluate(({area,key}) => (area === 'local' ? localStorage : sessionStorage).getItem(key),{area:spec.area,key:string(spec.key)});
      }
      case 'echoString': return string(spec.text ?? value);
      case 'storeString': return string(spec.value ?? value);
      case 'storeEval': return evaluate(spec.expression ?? value);
      case 'scriptEval': return evaluate('(() => {' + string(spec.code ?? value) + '\n})()');
      case 'assertEval': if (!await evaluate(spec.expression ?? value)) mismatch(); return;
      case 'assertTitle': {
        const expected = string(spec.expected ?? value);
        return checkUntil(async () => await page.title() === expected,limit,signal);
      }
      case 'assertPageContains': {
        const input = {text:string(spec.text ?? value),regex:spec.match === 'regex',ignoreCase:spec.ignoreCase === true};
        return checkUntil(async () => (await frame.evaluate(({text,regex,ignoreCase}) => {
          const content = document.body.innerText;
          return regex ? new RegExp(text,ignoreCase ? 'i':'').test(content) :
            ignoreCase ? content.toLowerCase().includes(text.toLowerCase()) : content.includes(text);
        },input)) !== (spec.negate === true),limit,signal);
      }
      case 'drag': {
        const source = await pick(frame,spec.source,limit);
        return source.dragTo(await pick(frame,spec.target,limit),opts);
      }
    }

    const waiting = action === 'waitFor' || action === 'wait';
    const target = spec.locators ?? spec.target ?? spec.selector ?? raw;
    let el:Locator|ElementHandle;
    if(isObject(target)&&Object.hasOwn(target,'element')){
      const binding=bindings.get(string(target.element));
      requireInput(binding && binding.frame===frame,'element loop binding is unavailable in this frame');
      requireInput(!Object.hasOwn(target,'by')&&!keys.some(key=>Object.hasOwn(target,key)&&key!=='text'),'ambiguous element target');
      if(!waiting)requireInput(await binding.node.evaluate(node=>node.isConnected),'element detached during iteration');
      el=binding.node;
    } else {
      const condition=waiting ? string(spec.condition ?? 'visible') : undefined;
      const click=['click','doubleClick','contextClick'].includes(action);
      const fill=['type','typeSecret','editContent'].includes(action);
      if(Array.isArray(target) && (click || fill || condition==='clickable' || condition==='notclickable')) {
        const deadline=Date.now()+limit;
        const mode=fill ? 'fill' : condition==='notclickable' ? 'notclickable' : 'click';
        const ready=await readyAlternative(frame,target,mode,deadline,signal);
        if(waiting) return;
        requireInput(ready,'missing actionable target');
        opts.timeout=remaining(deadline);
        el=ready;
      } else el=await pick(frame,target,limit,condition);
    }
    switch (action) {
      case 'click': return el.click(opts);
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
          const form = e instanceof HTMLFormElement ? e : (e as HTMLInputElement).form;
          if (form) form.requestSubmit();
          else (e as HTMLElement).click();
        }
        return 'waitFor' in el ? el.evaluate(submit) : frame.evaluate(submit,el);
      }
      case 'type': case 'typeSecret': case 'editContent': return el.fill(string(spec.by ? spec.text : spec.value ?? spec.text),opts);
      case 'keys': case 'press': return el.press(string(spec.key),opts);
      case 'select': return el.selectOption(string(spec.option ?? spec.value),opts);
      case 'upload': return el.setInputFiles(Array.isArray(spec.files) ? spec.files.map(string) : string(spec.file ?? spec.path),opts);
      case 'storeValue': return el.inputValue(opts);
      case 'storeText': return el.innerText(opts);
      case 'storeAttribute': return el.getAttribute(string(spec.attribute),opts);
      case 'read': return spec.attribute ? el.getAttribute(string(spec.attribute),opts) : el.innerText(opts);
      case 'assertText': case 'assertValue': {
        const normalize = (s:string) => s.replace(/\s+/g,' ').trim();
        const expected = normalize(string(spec.expected));
        return checkUntil(async () => normalize(await (action === 'assertText' ? el.innerText(opts) : el.inputValue(opts))) === expected,limit,signal);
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
              if(!(error instanceof errors.TimeoutError) || Date.now()>=deadline) throw error;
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

  async function execute(step:Spec,scope?:Spec):Promise<unknown> {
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
    try {
      const result=await Promise.race([
        (async () => {
          if (apmTrace && !intercepting) await setHeaders(headers);
          if (read) await settle(limit);
          if (!read && !['wait','waitFor','dialog','pauseFor'].includes(action)) needsSettle = true;
          if(access){
            requireInput(scope!==undefined,'script variables require a journey');
            changes=await pageScript(frame,action,string(action==='scriptEval'?spec.code:spec.expression),access,scope);
            if(action==='assertEval'&&!changes.ok)mismatch();
            return changes.value;
          }
          return perform(action,raw,spec,limit);
        })(),
        new Promise<never>((_,reject) => {
          timer = setTimeout(() => {
            cancel();
            reject(new BrowserInputError('deadline exceeded, session closed'));
          },budget);
        })
      ]);
      clearTimeout(timer);
      await waitForEffects(frame,action);
      signal.throwIfAborted();
      changes?.commit();
      return result;
    } catch (error) {
      signal.throwIfAborted();
      // Playwright call logs contain arguments, including typed secrets and URLs.
      if (error instanceof Error && error.name === 'AssertionError') throw error;
      const message = error instanceof BrowserInputError ? error.message :
        error instanceof errors.TimeoutError ? 'timed out after ' + limit + 'ms' :
        !browser.isConnected() ? 'browser disconnected' : 'failed, check the page and selector';
      throw new Error('Browser ' + action + ': ' + message);
    } finally { clearTimeout(timer); }
  }
  // A locator can transparently retarget after a render. A live provider
  // decision applies only to the element observed before inference.
  async function clickObserved(element:ElementHandle) {
    signal.throwIfAborted();
    needsSettle=true;
    try {await element.click({timeout});await waitForEffects(frame,'click');}
    catch {signal.throwIfAborted(); throw Error('Unavailable or changed live target. Check effects before retrying.');}
  }
  return {get page() { return page; }, execute, eachElement, settle, async markChanged(action:string,budget:number){needsSettle=true;await waitForEffects(page.mainFrame(),action,budget);}, setHeaders, clickObserved, close};
}
