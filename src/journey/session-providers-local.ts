/** Local session providers. Installed, downloaded and attached browsers hand out an endpoint that a journey
 * connects to with `browser.wsEndpoint` or `browser.cdp`. Fleet and third-party providers implement the same interface. */
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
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

/** `installed` offers the system Chrome and Edge. `downloaded` offers Playwright builds and can install them. */
function launching(kind:'installed'|'downloaded',names:Name[]):BrowserSessionProvider {
  const servers=new Map<string,BrowserServer>();
  const caps:ProviderCapabilities={browsers:names,install:kind==='downloaded',pause:false,takeover:false,video:true,trace:true,har:true};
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
      const server=await engines[name].launchServer({channel:channels[name],headless:request.headless??true,host:'127.0.0.1',handleSIGINT:false,handleSIGTERM:false});
      const id=randomUUID();
      servers.set(id,server);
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
      return {id,browser:name,endpoint:server.wsEndpoint()};
    },
    async close(id){
      const server=servers.get(id);
      servers.delete(id);
      await server?.close();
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
      // Whoever runs the browser chose these. Refuse rather than ignore them.
      if(request.version!==undefined||request.headless!==undefined)
        throw new SessionError('unsupported','An attached browser cannot take a version or headless option');
      return {id:randomUUID(),browser,endpoint};
    },
    async close(){},
  };
}
