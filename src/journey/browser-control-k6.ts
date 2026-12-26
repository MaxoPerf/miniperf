import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {chromium,type Browser} from 'playwright-core';
import type {BrowserVerifier} from './api-native-control.js';
import {isolatedControlPage} from './browser-control-playwright.js';
import {capture,pageFacts,RuntimeFailure,sameTargets} from './runtime.js';

type Options={
  origin:string;signal:AbortSignal;secrets:readonly string[];browser?:'chrome'|'chromium';executablePath?:string;
  driver?:'selenium'|'playwright'|'k6-browser';seleniumNoSandbox?:boolean;
};
type Observation={id:string;url:string;navigation:number;world:Awaited<ReturnType<typeof isolatedControlPage>>;
  before:Awaited<ReturnType<typeof capture>>};
const changed=()=>new RuntimeFailure('TARGET_CHANGED');
const timeoutMs=18000;

async function readPort(file:string,signal:AbortSignal){
  const end=Date.now()+5000;
  for(;;){
    try{
      const text=await readFile(file,'utf8');
      // The file is complete once it has the port line and the browser path line.
      if(text.split(/\r?\n/).filter(Boolean).length>=2)return text;
    }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT'||Date.now()>end)throw error;}
    if(Date.now()>end)throw changed();
    signal.throwIfAborted();
    await new Promise(resolve=>setTimeout(resolve,50));
  }
}

// The native driver executes the actions in a private browser for each iteration.
// The host observes the same target through a separate CDP connection.
export async function startK6Evidence({origin,signal,secrets,browser='chrome',executablePath,driver='k6-browser',seleniumNoSandbox=false}:Options){
  signal.throwIfAborted();
  // Keep the driver's launch policy when the host owns Chrome. Playwright's
  // native launch leaves chromiumSandbox off. Worker exceptions are explicit.
  const k6Worker=process.env.MINIPERF_ALLOW_K6_BROWSER==='1'&&process.env.K6_BROWSER_ARGS==='no-sandbox';
  const sandbox=driver==='selenium'&&!seleniumNoSandbox||driver==='k6-browser'&&!k6Worker;
  const chrome=await chromium.launch({executablePath:browser==='chromium'?chromium.executablePath():executablePath,channel:browser,
    chromiumSandbox:sandbox,timeout:10000,env:{PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,HOME:process.env.TMPDIR},
    args:['--remote-debugging-address=127.0.0.1','--remote-debugging-port=0']});
  let observer:Browser|undefined,closing:Promise<void>|undefined;
  const close=()=>closing??=(async()=>{
    signal.removeEventListener('abort',cancel);
    await Promise.all([chrome.close(),observer?.close()]);
  })();
  const cancel=()=>{close().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try{
    signal.throwIfAborted();
    const denied=new AbortController();
    const cdp=await chrome.newBrowserCDPSession();
    const command=await cdp.send('Browser.getBrowserCommandLine');
    const prefix='--user-data-dir=';
    const profile=command.arguments.find(arg=>arg.startsWith(prefix))?.slice(prefix.length);
    if(!profile)throw changed();
    // Chrome writes DevToolsActivePort after the browser command line is already
    // answerable, so a loaded host can read it too early. Wait for the file.
    const [port,path]=(await readPort(join(profile,'DevToolsActivePort'),signal)).split(/\r?\n/);
    if(!/^[1-9]\d{0,4}$/.test(port)||Number(port)>65535||!/^\/devtools\/browser\/[a-f0-9-]+$/.test(path))throw changed();
    const ws='ws://127.0.0.1:'+port+path;
    observer=await chromium.connectOverCDP(ws,{timeout:5000});
    const [context]=observer.contexts();
    let unexpected=false,targetId:string|undefined,navigation=0;
    function reviewed(value:string){
      const url=URL.parse(value);
      return url&&['https:','http:'].includes(url.protocol)&&url.origin===origin&&!url.username&&!url.password;
    }
    // A popup can close between two samples. Keep the first page identity
    // and invalidate the iteration even if the extra target no longer exists.
    cdp.on('Target.targetCreated',({targetInfo})=>{
      if(targetInfo.type!=='page')return;
      if(targetId||targetInfo.openerId)unexpected=true;
      targetId??=targetInfo.targetId;
    });
    cdp.on('Target.targetDestroyed',({targetId:id})=>{if(id===targetId)unexpected=true;});
    await cdp.send('Target.setDiscoverTargets',{discover:true});
    // Install on the browser before k6 connects. A page listener can miss
    // the initial navigation, and Playwright routes skip redirected requests.
    cdp.on('Fetch.requestPaused',({requestId,request,redirectedRequestId})=>{
      if(redirectedRequestId||!reviewed(request.url))unexpected=true;
      if(unexpected){
        // Chrome may otherwise leave k6 waiting for the navigation timeout.
        denied.abort(changed());
        cdp.send('Fetch.failRequest',{requestId,errorReason:'Aborted'}).then(cancel,cancel);
      }else cdp.send('Fetch.continueRequest',{requestId}).catch(()=>{unexpected=true;cancel();});
    });
    await cdp.send('Fetch.enable',{patterns:[{resourceType:'Document',requestStage:'Request'}]});
    context.on('request',request=>{
      if(request.isNavigationRequest()&&(request.redirectedFrom()||!reviewed(request.url())))unexpected=true;
    });
    context.on('page',page=>page.on('framenavigated',frame=>{
      if(frame===page.mainFrame())navigation++;
    }));
    // ChromeDriver attaches to an existing tab. The other drivers create one.
    if(driver==='selenium'){
      const page=await context.newPage();
      await page.setViewportSize({width:800,height:600});
    }
    async function target(){
      // On a busy machine this connection hears of the page or of its address a moment after Chrome does.
      // Wait for both to say the same. Another page or another address is refused at once.
      for(const end=Date.now()+2000;;await new Promise(done=>setTimeout(done,20))){
        const {targetInfos}=await cdp.send('Target.getTargets');
        const pages=targetInfos.filter(t=>t.type==='page');
        const [page,extra]=context.pages();
        if(unexpected||!targetId||pages.length!==1||pages[0].targetId!==targetId||extra||page?.isClosed())throw changed();
        if(page&&pages[0].url===page.url()){
          if(!reviewed(page.url()))throw changed();
          return page;
        }
        if(Date.now()>end)throw changed();
      }
    }
    const hidden=secrets.map(value=>value.replace(/\s+/g,' ')).filter(value=>value.trim()).sort((a,b)=>b.length-a.length);
    let previous:Observation|undefined;
    async function bounded<T>(active:AbortSignal,run:(stop:AbortSignal)=>Promise<T>){
      const stop=AbortSignal.any([signal,active,AbortSignal.timeout(timeoutMs)]);
      stop.throwIfAborted();
      stop.addEventListener('abort',cancel,{once:true});
      try{
        const result=await run(stop);
        stop.throwIfAborted();
        return result;
      }finally{stop.removeEventListener('abort',cancel);}
    }
    async function read(world:Observation['world'],url:string,stop:AbortSignal){
      const data=await capture(world.page,url,Date.now()+timeoutMs,stop,secrets);
      try{
        if(!await data.handle.evaluate(()=>document.visibilityState==='visible'&&window.top===window&&
          !document.querySelector(':modal,:popover-open')&&
          !Array.from(document.querySelectorAll('*')).some(el=>el.shadowRoot||el.localName.includes('-'))))throw changed();
        return data;
      }catch(error){await data.handle.dispose().catch(()=>{});throw error;}
    }
    signal.throwIfAborted();
    const environment:Record<string,string>=driver==='k6-browser'?{K6_BROWSER_WS_URL:ws,MINIPERF_RUNTIME_BROWSER:browser}:{MINIPERF_CONTROL_BROWSER_WS:ws};
    return {
      environment,close,denied:denied.signal,
      capture:(id,labels,active)=>bounded(active,async stop=>{
        const prior=previous;
        previous=undefined;
        await prior?.world.dispose();
        const page=await target(),url=page.url(),epoch=navigation;
        const world=await isolatedControlPage(page);
        try{
          // Chrome otherwise drops k6's viewport emulation when the observer
          // takes a screenshot. Register the same size on this session once.
          if(!page.viewportSize()){
            const size=await world.page.evaluateHandle(()=>({width:innerWidth,height:innerHeight,scale:devicePixelRatio}));
            try{
              const {width,height,scale}=await size.evaluate(value=>value);
              if(width!==800||height!==600||scale!==1)throw changed();
              await page.setViewportSize({width,height});
            }finally{await size.dispose();}
          }
          const before=await read(world,url,stop);
          if((await target()).url()!==url||epoch!==navigation)throw changed();
          previous={id,url,world,before,navigation:epoch};
          const {viewport,elements}=before.metadata;
          const content=await pageFacts(world.page);
          // Page text can hold a secret. Take it out here, and say that the text is no longer complete.
          let whole=content.complete;
          const clean=(text:string)=>hidden.reduce((left,value)=>{
            if(left.includes(value))whole=false;
            return left.replaceAll(value,'[REDACTED]');
          },text);
          const predicateText=clean(content.text).slice(0,65536);
          const predicateElements=content.elements.map(({role,name})=>({role,name:clean(name).slice(0,128)}));
          const predicateNodes=content.nodes.map(node=>({...node,name:clean(node.name).slice(0,128),...node.text!==undefined&&{text:clean(node.text)},...node.value!==undefined&&{value:clean(node.value)}}));
          return {schemaVersion:2,observationId:id,mode:'decide',viewport,elements,
            predicateComplete:whole,predicateText,predicateElements,predicateNodes,predicateUrl:clean(content.url).slice(0,2000),predicateTitle:clean(content.title).slice(0,400),pngBase64:before.png.toString('base64'),...(labels&&{labels})};
        }catch(error){await world.dispose().catch(()=>{});throw error;}
      }),
      confirm:(id,active)=>bounded(active,async stop=>{
        if(!previous||previous.id!==id||(await target()).url()!==previous.url||navigation!==previous.navigation)throw changed();
        const {before,world,url}=previous;
        const fresh=await read(world,url,stop);
        try{
          if(!isDeepStrictEqual(before.metadata,fresh.metadata)||!before.png.equals(fresh.png)||
            !await before.handle.evaluate(sameTargets,fresh.handle)||(await target()).url()!==url||
            navigation!==previous.navigation)throw changed();
        }finally{await fresh.handle.dispose();}
      })
    } satisfies BrowserVerifier & {denied:AbortSignal;environment:Record<string,string>;close:()=>Promise<void>};
  }catch(cause){
    // Every startup failure surfaces as the same code. Keep the reason for the next flake.
    if(process.env.MINIPERF_NATIVE_DIAG)process.stderr.write('miniperf-diag k6 evidence startup failed: '+
      (cause instanceof Error?cause.stack??cause.message:String(cause)).slice(0,1500)+'\n');
    await close();
    signal.throwIfAborted();
    throw new RuntimeFailure('EVIDENCE_UNAVAILABLE',{cause});
  }
}
