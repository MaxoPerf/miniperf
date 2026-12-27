import {z} from 'zod';
import type {BrowserContext,Page,Route} from 'playwright-core';
import {pageDom,redactor} from './page-look.js';
import {evidenceLimits,trim,type LookReply,type TapeEntry} from './question-evidence.js';

/** The most that one question may look at before it is answered live. Refused looks count. */
export const maxLooks=6;

/** The reply of the compiler that asks for more of the visit instead of a rule. The same shape the platform accepts. */
export const lookReply=z.strictObject({
  look:z.enum(['dom','image','call','probe']),
  ref:z.int().min(0).max(255).optional(),
  css:z.string().min(1).max(512).optional(),
  part:z.int().min(0).max(255).optional(),
  probe:z.strictObject({kind:z.enum(['scroll','hover','open','get']),target:z.string().min(1).max(2048).optional()}).optional(),
});

/** What a look brought, for the next request to the compiler. An image is a base64 PNG and is sent as an image, not as text. */
export type LookResult=LookReply&{refused?:string;text?:string;dom?:string;parts?:number;call?:TapeEntry;image?:string};
export type ProbeResult={dom?:string;part?:number;parts?:number;text?:string};
export type LookDriver={
  dom(css?:string,part?:number):Promise<{dom:string;part:number;parts:number}>;
  image(full:boolean):Promise<string>;
  probe(probe:NonNullable<LookReply['probe']>):Promise<ProbeResult>;
  tape():readonly TapeEntry[];
};

/** A look that is not allowed. Its text goes to the compiler as the result. */
export class LookRefused extends Error {}
/** A probe changed the visit. The compile stops. */
export class ProbeChangedVisit extends Error {}

// Paths of actions. A path that names one of these is never followed, whatever the page says about it. The path is compared decoded, in lower case,
// without separators (- _ . space /), so "sign_out", "Log-Out" and "/cart/add" are read as logout, signout and cartadd.
const actionWords=['logout','logoff','signout','signoff','purchase','addto','cartadd','subscribe','approve','reject','decline','revoke','refund','archive','destroy',
  'disable','deactivate','delete','remove','cancel','confirm','checkout','placeorder','ordernew','ordersnew'];
// Short words: only a segment that is the word or starts with it, so "/display" and "/legend" stay readable.
const actionStarts=['buy','pay','send','accept','clear','empty','trash','reset'];
const decoded=(path:string)=>{try{return decodeURIComponent(path);}catch{return path;}};
const plain=(text:string)=>text.toLowerCase().replace(/[-_.\s]+/g,'');
export const namesAction=(url:URL)=>{
  const segments=decoded(url.pathname).split('/').map(plain).filter(Boolean),joined=segments.join('');
  return actionWords.some(word=>joined.includes(word))||segments.some(segment=>actionStarts.some(word=>segment.startsWith(word)));
};

/** The addresses that a DOM shows as links, without query and fragment (the DOM never shows them). */
export function hrefsIn(dom:string,page:string):string[] {
  const found:string[]=[];
  for(const [,raw] of dom.matchAll(/\shref="([^"]*)"/g)){
    const url=URL.parse(raw.replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&'),page);
    if(url&&/^https?:$/.test(url.protocol))found.push(url.origin+url.pathname);
  }
  return found;
}

/** The address that a `get` or `open` probe may follow, or why not. `seen` holds the links of the DOMs that the visit showed. */
export function probeTarget(target:string|undefined,seen:ReadonlySet<string>,page:string,approved:(origin:string)=>boolean):{url:string}|{refused:string} {
  const url=target?URL.parse(target,page):undefined;
  if(!url||!/^https?:$/.test(url.protocol))return {refused:'The probe needs the address of a link.'};
  const plain=url.origin+url.pathname;
  if(!seen.has(plain))return {refused:'The address is not a link of a DOM that the visit has shown. Look at the DOM first.'};
  if(!approved(url.origin))return {refused:'The address is outside the origins of this test.'};
  if(namesAction(url))return {refused:'The address names an action (sign out, delete, pay, cancel and the like), so no probe follows it.'};
  return {url:plain};
}

/** The address of a link as a probe target, and not a selector such as `a:nth-child(2)`. */
export const looksLikeAddress=(target:string|undefined)=>/^(?:https?:\/\/|\/)/i.test(target??'');
/** Largest reply that a `get` probe reads at all. */
const getLimit=1024*1024;

export type ProbeEnv={main:Page;secrets:readonly string[];seen:Set<string>;approved:(origin:string)=>boolean;signal:AbortSignal};

/** Visits whose browser cannot open a second context: they get one probe in their own context, with its cookies restored, and no more. */
const withoutSecondContext=new WeakSet<BrowserContext>();

/** A context of its own for a probe: the state of the visit as a copy and the same settings, so nothing that the probe does reaches the visit. */
async function probeContext(main:Page):Promise<BrowserContext|undefined> {
  const visit=main.context(),browser=visit.browser();
  if(!browser)return undefined;
  try{
    // The settings of a context are not public, so what is not there is read from the page.
    const set=(visit as unknown as {_options?:Record<string,unknown>})._options??{};
    const headers=Array.isArray(set.extraHTTPHeaders)?Object.fromEntries((set.extraHTTPHeaders as {name:string;value:string}[]).map(({name,value})=>[name,value])):undefined;
    const pick=Object.fromEntries(['viewport','deviceScaleFactor','isMobile','hasTouch','locale','timezoneId','colorScheme','httpCredentials','ignoreHTTPSErrors','bypassCSP','baseURL','offline','javaScriptEnabled']
      .filter(key=>set[key]!==undefined).map(key=>[key,set[key]]));
    return await browser.newContext({...pick,
      userAgent:(set.userAgent as string|undefined)??await main.evaluate(()=>navigator.userAgent),
      ...(pick.viewport===undefined&&main.viewportSize()&&{viewport:main.viewportSize()}),
      ...(headers&&{extraHTTPHeaders:headers}),
      storageState:await visit.storageState(),serviceWorkers:'block',acceptDownloads:false});
  }catch{return undefined;}
}

/**
 * One probe, in a context of its own that starts as a copy of the visit (its cookies and local storage, the same settings): the visit cannot change.
 * No request but GET leaves a tab of the probe or a popup that it opens, and no navigation leaves the approved origins or names an action.
 * Afterwards the tab of the visit is where it was.
 */
export async function runProbe(env:ProbeEnv,{kind,target}:NonNullable<LookReply['probe']>):Promise<ProbeResult> {
  const {main,secrets}=env,visit=main.context(),here=main.url();
  if(!/^https?:/.test(here))throw new LookRefused('The visit has no page open.');
  const follow=kind==='get'||kind==='open'&&looksLikeAddress(target)?probeTarget(target,env.seen,here,env.approved):undefined;
  if(follow&&'refused' in follow)throw new LookRefused(follow.refused);
  if((kind==='hover'||kind==='open'&&!follow)&&!target)throw new LookRefused('The probe needs a target.');
  if(withoutSecondContext.has(visit))throw new LookRefused('Probes are off for this visit: the browser cannot open a second context for them.');
  const own=await probeContext(main),context=own??visit,saved=own?undefined:await visit.cookies();
  if(!own)withoutSecondContext.add(visit);
  let result:ProbeResult|undefined,failure:unknown;
  let tab:Page|undefined,stop:(()=>void)|undefined;
  const entered=new URL(here),popups:Page[]=[];
  // The guard sits on the context of the probe for the whole probe, so a popup that the page opens is under it too.
  const owner=(request:ReturnType<Route['request']>)=>{try{return request.frame().page();}catch{return undefined;}};
  const guard=(route:Route)=>{
    const request=route.request(),url=URL.parse(request.url());
    if(!own&&owner(request)===main)return route.fallback();
    // Only a read leaves a tab of the probe, and a navigation goes nowhere but to a page of an approved origin that names no action.
    if(request.method()!=='GET')return route.abort();
    if(request.isNavigationRequest()&&(!url||!/^https?:$/.test(url.protocol)||!env.approved(url.origin)||request.url()!==entered.href&&namesAction(url)))return route.abort();
    return route.fallback();
  };
  const opened=(page:Page)=>{if(page!==main)popups.push(page);};
  context.on('page',opened);
  await context.route('**/*',guard);
  try {
    if(kind==='get'){
      const aborted=new Promise<never>((_,reject)=>{
        stop=()=>reject(env.signal.reason??new Error('aborted'));
        if(env.signal.aborted)stop();else env.signal.addEventListener('abort',stop,{once:true});
      });
      aborted.catch(()=>{});
      const response=await Promise.race([context.request.get((follow as {url:string}).url,{maxRedirects:0,failOnStatusCode:false,timeout:8000}),aborted]);
      try{
        const clean=redactor(secrets),type=response.headers()['content-type']??'';
        const location=response.headers().location,length=Number(response.headers()['content-length']);
        // A reply that says it is large is not read at all, and no more than the cap is looked at of one that is read.
        const body=/^(?:text\/|application\/(?:json|xml))/.test(type)?length>getLimit?'[too large]':
          trim(clean((await Promise.race([response.body(),aborted])).subarray(0,8192).toString('utf8')),evidenceLimits.body):'[not text]';
        result={text:'GET '+clean(new URL(response.url()).pathname)+' -> '+response.status()+(location?' location '+clean(URL.parse(location,here)?.pathname??'')+'':'')+'\n'+body};
      }finally{await response.dispose().catch(()=>{});}
    }else{
      const page=tab=await context.newPage();
      await page.goto(here,{waitUntil:'domcontentloaded',timeout:10000});
      if(kind==='scroll')await (target?page.locator(target).first().scrollIntoViewIfNeeded({timeout:3000}):page.evaluate(()=>window.scrollBy(0,innerHeight)));
      else if(kind==='hover')await page.locator(target!).first().hover({timeout:3000});
      else if(follow&&'url' in follow)await page.goto(follow.url,{waitUntil:'domcontentloaded',timeout:10000});
      else{
        const element=page.locator(target!).first();
        // Only what opens and closes a part of the page: a disclosure, an expandable control or a tab, never a link or a form.
        const disclosure=await element.evaluate(node=>node.matches('summary,[aria-expanded],[role=tab]')&&!node.closest('form')&&
          !(node instanceof HTMLAnchorElement&&!(node.getAttribute('href')??'#').startsWith('#')),undefined,{timeout:3000});
        if(!disclosure)throw new LookRefused('open follows a link that the DOM showed or opens a summary, an expandable control or a tab. This one is none of them.');
        await element.click({timeout:3000});
      }
      await page.waitForLoadState('networkidle',{timeout:1500}).catch(()=>{});
      if(!env.approved(new URL(page.url()).origin))throw new ProbeChangedVisit('A probe left the approved origins.');
      const shown=await pageDom(page,secrets,{});
      for(const href of hrefsIn(shown.dom,page.url()))env.seen.add(href);
      result={dom:shown.dom,part:shown.part,parts:shown.parts};
    }
  }catch(error){
    failure=error;
    if(!(error instanceof LookRefused||error instanceof ProbeChangedVisit)&&!env.signal.aborted)
      {failure=undefined;result={text:'The probe failed: '+redactor(secrets)(String((error as Error).message).split('\n')[0])};}
  }
  // Nothing of the probe stays: no listener, no guard, no tab, and the context is closed (or, in the visit's own, its cookies are put back).
  if(stop)env.signal.removeEventListener('abort',stop);
  context.off('page',opened);
  if(own)await own.close().catch(()=>{});
  else{
    await tab?.close().catch(()=>{});
    await context.unroute('**/*',guard).catch(()=>{});
    await Promise.all(popups.map(page=>page.close().catch(()=>{})));
    await visit.clearCookies().catch(()=>{});
    await visit.addCookies(saved!).catch(()=>{});
  }
  env.signal.throwIfAborted();
  if(main.url()!==here)throw new ProbeChangedVisit('A probe changed the address of the page of the visit. The compile stops.');
  if(failure)throw failure;
  return result!;
}

/** The looks of one question: refuses what is not allowed, counts what is asked, and keeps the results for the next request. */
export function questionLooks(env:{share:boolean;vision:boolean;driver:LookDriver;clean:(text:string)=>string;signal:AbortSignal}) {
  const results:LookResult[]=[];
  let refusedProbes=0;
  return {
    results,
    get count(){return results.length;},
    get left(){return Math.max(0,maxLooks-results.length);},
    get refusedProbes(){return refusedProbes;},
    async answer(raw:unknown):Promise<LookResult> {
      const parsed=lookReply.safeParse(raw),ask=parsed.success?parsed.data:undefined;
      const result:LookResult=ask?{...ask}:{look:'dom'};
      results.push(result);
      try {
        if(!ask)throw new LookRefused('The look is not valid. A look is dom, image, call or probe.');
        if(!env.share)throw new LookRefused('Looks are off: page sharing is not allowed for this test.');
        if(ask.look==='dom')Object.assign(result,await env.driver.dom(ask.css,ask.part||undefined));
        else if(ask.look==='image'){
          if(!env.vision)throw new LookRefused('Screenshots are not available.');
          result.image=await env.driver.image(false);
        }else if(ask.look==='call'){
          // The number is the one of the entries that the question showed: a tape longer than the limit is shown from its nearest entries.
          const tape=env.driver.tape(),shown=tape.slice(Math.max(0,tape.length-evidenceLimits.entries)),entry=ask.ref===undefined?undefined:shown[ask.ref];
          if(!entry)throw new LookRefused('There is no call with this number in the visit.');
          const call=structuredClone(entry);
          if(call.response?.body!==undefined)call.response.body=trim(call.response.body,evidenceLimits.marked);
          if(call.request?.body!==undefined)call.request.body=trim(call.request.body,evidenceLimits.marked);
          result.call=call;
        }else{
          if(!ask.probe)throw new LookRefused('A probe names its kind: scroll, hover, open or get.');
          const {dom,parts,text}=await env.driver.probe(ask.probe);
          Object.assign(result,{...(dom!==undefined&&{dom}),...(parts!==undefined&&{parts}),...(text!==undefined&&{text})});
        }
      }catch(error){
        if(error instanceof ProbeChangedVisit)throw error;
        env.signal.throwIfAborted();
        result.refused=error instanceof LookRefused?error.message:'The look failed: '+env.clean(String((error as Error).message).split('\n')[0]);
        if(ask?.look==='probe')refusedProbes++;
      }
      return result;
    },
  };
}
