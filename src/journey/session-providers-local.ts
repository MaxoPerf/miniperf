/** Local session providers. Installed, downloaded and attached browsers hand out an endpoint that a journey
 * connects to with `browser.wsEndpoint` or `browser.cdp`. Fleet and third-party providers implement the same interface. */
import {execFile,spawn} from 'node:child_process';
import {fetch} from '../fetch.js';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {connect,createServer,type AddressInfo,type Socket} from 'node:net';
import {dirname,join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {promisify} from 'node:util';
import {chromium,firefox,webkit,type BrowserServer} from 'playwright-core';
import {playwrightExecutable,playwrightInstallCommand} from './browser.js';
import {SessionError,type BrowserSessionProvider,type ProviderCapabilities} from './session-provider.js';

const engines={chromium,chrome:chromium,edge:chromium,firefox,webkit};
type Name=keyof typeof engines;
const downloadable:Name[]=['chromium','firefox','webkit'];
const channels:Partial<Record<Name,string>>={chrome:'chrome',edge:'msedge'};
const registryId=(name:Name)=>channels[name]??name;

function installedPath(name:Name):string|undefined {
  const path=playwrightExecutable(registryId(name));
  return path&&existsSync(path)?path:undefined;
}

/** A loopback relay in front of a browser server. While held, nothing a client sends reaches the browser,
 * so automation waits and a person can use the window. The browser and its events keep running. */
async function gate(endpoint:string) {
  const url=new URL(endpoint),port=Number(url.port);
  const clients=new Map<Socket,Socket>();
  let held=false;
  const server=createServer(client=>{
    const browser=connect(port,url.hostname);
    clients.set(client,browser);
    const end=()=>{clients.delete(client);client.destroy();browser.destroy();};
    client.on('error',end).on('close',end);
    browser.on('error',end).on('close',end);
    browser.pipe(client);
    if(!held) client.pipe(browser);
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  url.port=String((server.address() as AddressInfo).port);
  return {
    endpoint:url.href,
    hold(value:boolean){
      if(value===held) return;
      held=value;
      for(const [client,browser] of clients) if(value){client.unpipe(browser);client.pause();} else client.pipe(browser);
    },
    close(){
      for(const [client,browser] of clients){client.destroy();browser.destroy();}
      server.close();
    },
  };
}

async function freePort():Promise<number> {
  const server=createServer();
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const {port}=server.address() as AddressInfo;
  await new Promise(resolve=>server.close(resolve));
  return port;
}

/** chromedriver on its own loopback port. It must match the browser's major version. */
export async function chromedriver(signal:AbortSignal) {
  const path=process.env.MINIPERF_CHROMEDRIVER||'chromedriver',port=await freePort();
  const child=spawn(path,[`--port=${port}`],{stdio:'ignore'});
  const exited=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  let failed=false;
  child.on('error',()=>{failed=true;});
  // The driver belongs to this launch until the session takes ownership.
  // Wait for exit even when cancellation interrupted a pending status request.
  async function close(){
    if(!child.pid||child.exitCode!==null||child.signalCode!==null) return exited;
    child.kill();
    const force=setTimeout(()=>child.kill('SIGKILL'),500);
    try {await exited;} finally {clearTimeout(force);}
  }
  const endpoint=`http://127.0.0.1:${port}/`;
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(10000)]);
  let ready=false;
  try {
    while(!failed&&child.exitCode===null&&child.signalCode===null&&!deadline.aborted){
      const response=await fetch(`${endpoint}status`,{signal:deadline}).catch(()=>undefined);
      await response?.body?.cancel().catch(()=>undefined);
      if(response?.ok&&!deadline.aborted){
        ready=true;
        return {endpoint,close};
      }
      await sleep(100,undefined,{signal:deadline}).catch(()=>undefined);
    }
  } finally {
    if(!ready) await close();
  }
  signal.throwIfAborted();
  throw new SessionError('unavailable',`Cannot start ${path}. Set MINIPERF_CHROMEDRIVER to a chromedriver that matches the browser.`);
}

/** `installed` offers the system Chrome and Edge. `downloaded` offers Playwright builds and can install them. */
function launching(kind:'installed'|'downloaded',names:Name[]):BrowserSessionProvider {
  type Relay=Awaited<ReturnType<typeof gate>>;
  const servers=new Map<string,{server:BrowserServer;relays:Relay[];headless:boolean;driver?:{close():Promise<void>}}>();
  const held=(id:string)=>{
    const entry=servers.get(id);
    if(!entry) throw new SessionError('unknown-session',`Unknown session ${id}`);
    return entry;
  };
  const caps:ProviderCapabilities={browsers:names,install:kind==='downloaded',pause:true,takeover:true,video:true,trace:true,har:true};
  const provider:BrowserSessionProvider={
    kind,id:kind,
    capabilities:()=>caps,
    async discover(signal){
      signal.throwIfAborted();
      return names.map(browser=>{const path=installedPath(browser);return {browser,installed:!!path,...(path?{path}:{})};});
    },
    async launch(request,signal){
      signal.throwIfAborted();
      const name=request.browser as Name;
      if(!installedPath(name)) throw new SessionError('unavailable',`${name} is not installed. Run ${playwrightInstallCommand(registryId(name))}`);
      // Loopback only: anyone who reaches a browser endpoint controls that browser.
      const headless=request.headless??true;
      if(request.webdriver&&engines[name]!==chromium) throw new SessionError('unsupported',`${name} has no WebDriver path`);
      if(request.cdp&&engines[name]!==chromium) throw new SessionError('unsupported',`${name} has no Chrome DevTools endpoint`);
      // ponytail: another process can take the free port before the browser binds it. The launch then fails below.
      // chromedriver attaches to the browser over its DevTools port.
      const port=request.cdp||request.webdriver?await freePort():undefined;
      const server=await engines[name].launchServer({channel:channels[name],headless,host:'127.0.0.1',handleSIGINT:false,handleSIGTERM:false,
        ...(port?{args:[`--remote-debugging-port=${port}`]}:{})});
      const id=randomUUID(),relays:Relay[]=[];
      let driver:Awaited<ReturnType<typeof chromedriver>>|undefined,webdriver:Relay|undefined;
      try {
        relays.push(await gate(server.wsEndpoint()));
        if(port) {
          const response=await fetch(`http://127.0.0.1:${port}/json/version`,{signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
          relays.push(await gate((await response.json() as {webSocketDebuggerUrl:string}).webSocketDebuggerUrl));
        }
        if(request.webdriver) {
          driver=await chromedriver(signal);
          relays.push(webdriver=await gate(driver.endpoint));
        }
      } catch(error) {for(const relay of relays) relay.close();await Promise.all([driver?.close(),server.close()]);throw error;}
      servers.set(id,{server,relays,headless,driver});
      if(request.version!==undefined) {
        // A browser server reports no version, so ask it over its own endpoint.
        try {
          const probe=await engines[name].connect(server.wsEndpoint());
          const version=probe.version();
          await probe.close();
          if(version!==request.version) throw new SessionError('unavailable',`${name} version mismatch: requested ${request.version}, found ${version}`);
        } catch(error) {await provider.close(id);throw error;}
      }
      if(signal.aborted){await provider.close(id);signal.throwIfAborted();}
      const [relay]=relays,devtools=port?relays[1]:undefined;
      return {id,browser:name,endpoint:relay.endpoint,...(devtools?{cdpEndpoint:devtools.endpoint}:{}),
        // debuggerAddress is for chromedriver, so it is the browser's own port. Pause holds the client at the WebDriver relay.
        ...(webdriver?{webdriver:{endpoint:webdriver.endpoint,capabilities:{browserName:name==='edge'?'MicrosoftEdge':'chrome',
          [name==='edge'?'ms:edgeOptions':'goog:chromeOptions']:{debuggerAddress:`127.0.0.1:${port}`}}}}:{}),
        protocols:{playwright:true,cdp:!!devtools,webdriver:!!webdriver}};
    },
    async pause(id){for(const relay of held(id).relays) relay.hold(true);},
    async takeover(id){
      const entry=held(id);
      if(entry.headless) throw new SessionError('unsupported','A headless session has no window to take over. Launch it headed.');
      for(const relay of entry.relays) relay.hold(true);
    },
    async resume(id){for(const relay of held(id).relays) relay.hold(false);},
    async close(id){
      const entry=servers.get(id);
      servers.delete(id);
      for(const relay of entry?.relays??[]) relay.close();
      if(entry) await Promise.all([entry.driver?.close(),entry.server.close()]);
    },
  };
  if(kind==='downloaded') provider.install=async(browser,signal)=>{
    const name=browser as Name;
    if(!names.includes(name)) throw new SessionError('unsupported',`Cannot install ${browser}`);
    const cli=join(dirname(createRequire(import.meta.url).resolve('playwright-core/package.json')),'cli.js');
    await promisify(execFile)(process.execPath,[cli,'install',name],{signal}).catch((error:{stdout?:string;stderr?:string})=>{
      signal.throwIfAborted();
      // The installer's own reason, such as an unsupported host, is in its output.
      throw new SessionError('unavailable',`Cannot install ${name}: ${`${error.stdout??''}${error.stderr??''}`.trim()||String(error)}`);
    });
    const path=installedPath(name);
    return {browser:name,installed:!!path,...(path?{path}:{})};
  };
  return provider;
}

export const installedSessionProvider=()=>launching('installed',['chrome','edge']);
export const downloadedSessionProvider=()=>launching('downloaded',downloadable);

/** A browser someone else runs. Closing the session forgets it and leaves the browser running. */
export function attachedSessionProvider(browser:'chromium'|'firefox'|'webkit',endpoint:string):BrowserSessionProvider {
  if(!/^(?:wss?|https?):\/\//.test(endpoint)) throw new SessionError('unsupported','Attached sessions need an HTTP or WebSocket endpoint');
  const caps:ProviderCapabilities={browsers:[browser],install:false,pause:false,takeover:false,video:true,trace:true,har:true};
  return {
    kind:'attached',id:'attached',
    capabilities:()=>caps,
    async discover(){return [{browser,installed:true}];},
    async launch(request){
      if(request.cdp||request.webdriver) throw new SessionError('unsupported','An attached browser already has the protocol its endpoint speaks');
      // Whoever runs the browser chose these. Refuse rather than ignore them.
      if(request.version!==undefined||request.headless!==undefined)
        throw new SessionError('unsupported','An attached browser cannot take a version or headless option');
      // An HTTP endpoint is a Chrome DevTools address. A WebSocket one is taken to be a Playwright server.
      const cdp=endpoint.startsWith('http');
      return {id:randomUUID(),browser,endpoint,protocols:{playwright:!cdp,cdp,webdriver:false}};
    },
    async close(){},
  };
}
