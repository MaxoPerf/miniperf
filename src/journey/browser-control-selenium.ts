import {fetch} from '../fetch.js';
import {chromium,type Browser,type CDPSession} from 'playwright-core';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {maskImage} from './browser-control-pixels.js';
import type {ControlNode,DecisionReply,DecisionValue} from './control.js';
import {snapshot} from './runtime.js';
import {interpolate} from './variables.js';

const mask='input,textarea,select,[contenteditable],iframe,frame,object,embed,[data-runtime-ai-redact],[aria-hidden=true]';
const elementKey='element-6066-11e4-a52e-4f735466cecf';
type Action={kind:'go'|'openWindow';url:string}|{kind:'closeWindow'|'switchWindow';target:true|number}
  |{kind:'click'|'switchFrame';selector:string}|{kind:'scriptEval';code:string};
type Send=(evidence:unknown,signal:AbortSignal)=>Promise<DecisionReply>;
type Confirm=(id:string,value:DecisionValue,signal:AbortSignal)=>Promise<void>;

// Keep the mask values out of the application's JS realm. ChromeDriver's isolated
// world is unique to each observation. Return identities, never DOM nodes.
const inspectPage=`function(options){
  if(window.top!==window||Array.from(document.querySelectorAll('*')).some(e=>e.shadowRoot!==null||e.localName.includes('-')))
    throw Error('Unsupported content');
  // A display:contents mask has no painted box of its own.
  if(Array.from(document.querySelectorAll(options.maskSelector)).some(el=>getComputedStyle(el).display==='contents'))
    throw Error('Unsupported redaction geometry');
  const {metadata,targets,destinations}=(${snapshot.toString()})(options);
  const state=globalThis.identities??={seen:new WeakMap(),next:0};
  const ids=targets.map(target=>{
    if(!state.seen.has(target))state.seen.set(target,++state.next);
    return state.seen.get(target);
  });
  return {metadata,ids,destinations,url:location.href};
}`;

// Name each field that moved between two reads. Print numbers and booleans, never strings
// or URLs, because names and text come from the page under test.
export function changedFields(a:any,b:any,path:string):string[] {
  if(isDeepStrictEqual(a,b))return [];
  if(a&&b&&typeof a==='object'&&typeof b==='object'&&Array.isArray(a)===Array.isArray(b))
    return [...new Set([...Object.keys(a),...Object.keys(b)])].flatMap(key=>changedFields(a[key],b[key],path+'.'+key));
  const show=(value:unknown)=>typeof value==='number'||typeof value==='boolean'?String(value):typeof value;
  return [path+' '+show(a)+' -> '+show(b)];
}
function targetChanged(where:string,detail:string[]) {
  if(process.env.MINIPERF_NATIVE_DIAG)process.stderr.write('miniperf-diag selenium target changed in '+where+': '+
    (detail.slice(0,20).join('; ')||'no field differs')+'\n');
  return Error('RUNTIME_AI_TARGET_CHANGED');
}

const exited='WebDriver exited';

/** One ChromeDriver session per user and iteration, launched after the v3 handshake. */
export async function startSeleniumDriver(origin:string,secrets:string[],stop:AbortSignal,browser:'chrome'|'chromium'='chrome') {
  if(browser!=='chrome'&&browser!=='chromium')throw Error('Unsupported reviewed browser');
  stop.throwIfAborted();
  const driverPath=browser==='chromium'?process.env.MINIPERF_CHROMIUM_DRIVER_PATH??'chromedriver':'chromedriver';
  const launch=()=>spawn(driverPath,['--port=0'],{stdio:['ignore','pipe','ignore']});
  let driver=launch();
  let session='',base='';
  let observer:Browser|undefined,guard:CDPSession|undefined;
  async function command(signal:AbortSignal,method:string,path:string,body?:unknown):Promise<any>{
    signal.throwIfAborted();
    const response=await fetch(base+session+path,{method,redirect:'error',headers:{'content-type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])});
    if(!response.ok){await response.body?.cancel();throw Error('WebDriver command failed: '+method+' '+path.split('/')[1]);}
    const result:any=await response.json();
    return result.value;
  }
  async function close(){
    try{if(session)await command(AbortSignal.timeout(5000),'DELETE','');}
    catch(error){
      // A blocked WebDriver command can delay session deletion past shutdown.
      await guard?.send('Browser.close').catch(()=>{});
      throw error;
    }finally{
      driver.kill();
      await observer?.close();
    }
  }
  try {
    const ready=()=>new Promise<number>((resolve,reject)=>{
      let text='';const timer=setTimeout(()=>reject(Error('WebDriver startup timed out')),10000);
      driver.once('error',error=>{clearTimeout(timer);reject(error);});
      driver.once('exit',()=>{clearTimeout(timer);reject(Error(exited));});
      driver.stdout.on('data',chunk=>{
        text+=String(chunk);
        const match=/ChromeDriver was started successfully on port (\d+)\./.exec(text);
        if(match){clearTimeout(timer);resolve(Number(match[1]));}
        else if(text.length>16384){clearTimeout(timer);reject(Error('Invalid WebDriver startup'));}
      });
    });
    // ChromeDriver takes a free IPv4 port, then exits when the same IPv6 port is in use. No browser is open yet.
    let driverPort=0;
    for(let attempt=1;!driverPort;attempt++){
      try{driverPort=await ready();}
      catch(error){
        if(attempt===3||(error as Error).message!==exited)throw error;
        stop.throwIfAborted();
        driver=launch();
      }
    }
    base='http://127.0.0.1:'+driverPort;
    const chrome=process.env.MINIPERF_TEST_CHROME??(process.platform==='linux'?'/opt/google/chrome/chrome':
      process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':
      [process.env.LOCALAPPDATA,process.env.ProgramFiles,process.env['ProgramFiles(x86)']]
        .filter((root):root is string=>!!root).map(root=>join(root,'Google/Chrome/Application/chrome.exe')).find(existsSync));
    const binary=browser==='chromium'?process.env.MINIPERF_RUNTIME_CHROMIUM_PATH??chromium.executablePath():chrome;
    if(!binary||!existsSync(binary))throw Error('Reviewed '+browser+' executable is unavailable');
    const ws=process.env.MINIPERF_CONTROL_BROWSER_WS;
    if(ws&&!/^ws:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/devtools\/browser\/[a-f0-9-]+$/.test(ws))throw Error('Invalid host browser endpoint');
    const capabilities={browserName:'chrome','goog:chromeOptions':ws?{debuggerAddress:new URL(ws).host}:{
      args:['--headless=new','--force-device-scale-factor=1','--window-size=800,739',
        ...(process.env.MINIPERF_SELENIUM_NO_SANDBOX==='1'?['--no-sandbox']:[])],
      binary}};
    const started=await command(stop,'POST','/session',{capabilities:{alwaysMatch:capabilities}});
    if(typeof started?.sessionId!=='string')throw Error('WebDriver session failed');
    session='/session/'+encodeURIComponent(started.sessionId);
    const tabs:string[]=[await command(stop,'GET','/window')];
    let selected=tabs[0],depth=0,navigated=false;

    function reviewed(value:string) {
      const url=new URL(value);
      if(!['https:','http:'].includes(url.protocol)||url.origin!==origin||url.username||url.password)
        throw Error('Unexpected navigation');
      return url.href;
    }
    const address=started.capabilities['goog:chromeOptions']?.debuggerAddress?.replace(/^localhost:/,'127.0.0.1:');
    if(!/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(address??''))throw Error('Invalid Chrome network endpoint');
    observer=await chromium.connectOverCDP('http://'+address,{timeout:10000});
    const cdp=guard=await observer.newBrowserCDPSession();
    let unexpected=false,opening=false,created:string|undefined;
    cdp.on('Target.targetCreated',({targetInfo})=>{
      if(targetInfo.type!=='page'||tabs.includes(targetInfo.targetId))return;
      if(!opening||created||targetInfo.openerId)unexpected=true;
      created=targetInfo.targetId;
    });
    cdp.on('Fetch.requestPaused',({requestId,request,redirectedRequestId})=>{
      try{reviewed(request.url);}catch{unexpected=true;}
      if(redirectedRequestId)unexpected=true;
      const resume=unexpected?cdp.send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'}):
        cdp.send('Fetch.continueRequest',{requestId});
      resume.catch(()=>{unexpected=true;});
    });
    await cdp.send('Target.setDiscoverTargets',{discover:true});
    await cdp.send('Fetch.enable',{patterns:[{resourceType:'Document',requestStage:'Request'}]});
    const execute=(signal:AbortSignal,script:string,args:unknown[]=[])=>command(signal,'POST','/execute/sync',{script,args});
    async function checkPage(signal:AbortSignal){
      const windows=await command(signal,'GET','/window/handles');
      if(unexpected||!Array.isArray(windows)||windows.length!==tabs.length||!observer?.isConnected()||!tabs.every(id=>windows.includes(id))||
        await command(signal,'GET','/window')!==selected)throw Error('Unexpected window');
      const url=reviewed(await command(signal,'GET','/url'));
      if(depth&&await execute(signal,'return window===window.top ? null : location.origin')!==origin)throw Error('Unexpected frame');
      return url;
    }
    async function action(row:Action,scope:Record<string,unknown>,signal:AbortSignal){
      const post=(path:string,body:unknown)=>command(signal,'POST',path,body);
      const select=async(handle:string)=>{
        if(!tabs.includes(handle))throw Error('Unknown window');
        await post('/window',{handle});
        selected=handle;depth=0;
      };
      if(row.kind!=='go'||navigated)await checkPage(signal);
      switch(row.kind){
        case 'openWindow':case 'go':{
          const url=reviewed(row.url);
          if(row.kind==='openWindow'){
            opening=true;created=undefined;
            const {handle}=await post('/window/new',{type:'tab'}).finally(()=>{opening=false;});
            if(typeof handle!=='string'||tabs.includes(handle)||created&&created!==handle)throw Error('Unexpected window');
            tabs.push(handle);
            await select(handle);
          }
          await post('/url',{url});depth=0;navigated=true;break;
        }
        case 'switchWindow':case 'closeWindow':{
          const target=row.target===true?selected:tabs[row.target];
          const previous=selected;
          await select(target);
          if(row.kind==='closeWindow'){
            if(tabs.length===1)throw Error('Cannot close last window');
            await command(signal,'DELETE','/window');
            tabs.splice(tabs.indexOf(target),1);
            await select(previous===target?tabs[0]:previous);
          }
          break;
        }
        case 'click':case 'switchFrame':{
          const selector=interpolate(row.selector,scope);
          if(typeof selector!=='string'||!selector)throw Error('Invalid selector');
          if(row.kind==='switchFrame'){
            if(selector==='default'){await post('/frame',{id:null});depth=0;break;}
            if(selector==='parent'){await post('/frame/parent',{});depth=Math.max(0,depth-1);break;}
            if(/^index=\d+$/.test(selector)){await post('/frame',{id:Number(selector.slice(6))});depth++;break;}
          }
          const value=row.kind==='switchFrame'&&selector.startsWith('name=')?
            'iframe[name='+JSON.stringify(selector.slice(5))+']':selector.replace(/^css=/,'');
          const elements=await post('/elements',{using:'css selector',value});
          const id=elements?.[0]?.[elementKey];
          if(elements?.length!==1||typeof id!=='string')throw Error('Expected one WebDriver element');
          if(row.kind==='click')await post('/element/'+encodeURIComponent(id)+'/click',{});
          else {await post('/frame',{id:elements[0]});depth++;}
          break;
        }
        case 'scriptEval':await execute(signal,row.code);break;
        default:throw Error('Unsupported WebDriver action');
      }
      await checkPage(signal);
    }
    async function observe(node:ControlNode,send:Send,confirm:Confirm,parent:AbortSignal){
      if(depth)throw Error('RUNTIME_AI_EVIDENCE_UNAVAILABLE');
      const signal=AbortSignal.any([parent,AbortSignal.timeout(20000)]);
      const url=await checkPage(signal),observationId=randomUUID();
      const cdp=(cmd:string,params:unknown)=>command(signal,'POST','/goog/cdp/execute',{cmd,params});
      const {frameTree}=await cdp('Page.getFrameTree',{});
      const {executionContextId}=await cdp('Page.createIsolatedWorld',{frameId:frameTree.frame.id,worldName:observationId});
      async function read(){
        const {result,exceptionDetails}=await cdp('Runtime.callFunctionOn',{executionContextId,functionDeclaration:inspectPage,
          arguments:[{value:{maskSelector:mask,maxBytes:10240,secrets}}],returnByValue:true});
        if(exceptionDetails||!result?.value?.metadata)throw Error('RUNTIME_AI_EVIDENCE_UNAVAILABLE');
        if(result.value.url!==url)throw targetChanged('read',['url']);
        return result.value;
      }
      async function capture(){
        const before=await read();
        const styleId='miniperf-'+randomUUID();
        const privateElements=':is('+[mask,...before.metadata.secretPaintSelectors].join(',')+')';
        const hidden=[privateElements,privateElements+' *'].flatMap(selector=>
          [selector,selector+'::before',selector+'::after']).join(',');
        await execute(signal,'const s=document.createElement("style");s.id=arguments[0];s.textContent=arguments[1];document.head.appendChild(s);if(!s.sheet)throw Error("style blocked");',
          [styleId,hidden+'{transition:none!important;opacity:0!important;outline:none!important}html{will-change:opacity!important}']);
        let raw:string;
        try {raw=await command(signal,'GET','/screenshot');}
        finally {await execute(signal,'document.getElementById(arguments[0])?.remove()',[styleId]);}
        const moved=await checkPage(signal)!==url,after=await read();
        if(moved||!isDeepStrictEqual(before,after))throw targetChanged('capture',[...moved?['url']:[],...changedFields(before,after,'read')]);
        return {snapshot:before,png:maskImage(raw,before.metadata)};
      }
      // Nothing was sent yet, so a page that is still settling is read again. Every later read must match this one.
      async function settled(){
        for(let left=2;;left--){
          try {return await capture();}
          catch(error){
            if(!left||(error as Error).message!=='RUNTIME_AI_TARGET_CHANGED'||await checkPage(signal)!==url)throw error;
          }
        }
      }
      const before=await settled();
      const {viewport,elements}=before.snapshot.metadata;
      const evidence={schemaVersion:2,observationId,mode:'decide',viewport,elements,
        pngBase64:before.png.toString('base64'),...(node.labels?{labels:node.labels}:{})};
      const {value}=await send(evidence,signal);
      async function verify(){
        const after=await capture();
        const pixels=before.png.equals(after.png);
        if(!isDeepStrictEqual(before.snapshot,after.snapshot)||!pixels)
          throw targetChanged('verify',[...pixels?[]:['png'],...changedFields(before.snapshot,after.snapshot,'snapshot')]);
      }
      await verify();
      await confirm(observationId,value,signal);
      await verify();
      signal.throwIfAborted();
      return value;
    }
    return {action,observe,close};
  } catch(error) {
    await close();
    throw error;
  }
}
