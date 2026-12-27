/** Allocates a Sauce Labs / Appium WebDriver session for a Selenium functional test at config time. */
import {BrowserSessionManager,SessionError} from '../../journey/session-provider.js';

export interface SeleniumSession {remoteUrl:string;remoteCapabilities:Record<string,unknown>;release():Promise<void>}

/** Returns undefined when `provider` is not set. The caller must `release()` after the run. */
export async function allocateSeleniumSession(settings:Record<string,unknown>,browser:string,signal:AbortSignal):Promise<SeleniumSession|undefined> {
  const id=settings.provider;
  if(id===undefined) return undefined;
  if(typeof id!=='string'||!id) throw new Error('Invalid provider');
  if(settings.remoteUrl!==undefined) throw new Error('provider and remoteUrl are mutually exclusive');
  const credentialsRef=settings.credentialsRef;
  if(credentialsRef!==undefined&&typeof credentialsRef!=='string') throw new Error('Invalid credentialsRef');
  const {cloudSessionProviders}=await import('../../journey/browser.js');
  const provider=cloudSessionProviders.find(p=>p.id===id);
  if(!provider) throw new SessionError('provider-unavailable',`No session provider ${id} is registered`);
  if(provider.capabilities().protocols?.webdriver===false) throw new SessionError('capability-unsupported',`${id} has no WebDriver endpoint`);
  const manager=new BrowserSessionManager(cloudSessionProviders);
  const caps=settings.remoteCapabilities as Record<string,string>|undefined;
  const session=await manager.launch(id,{browser,...(credentialsRef?{credentialsRef}:{}),...(caps?{capabilities:caps}:{}),...(id==='appium'?{deferSession:true}:{})},signal);
  const access=session.webdriver;
  let released=false;
  const release=async()=>{if(!released){released=true;await manager.close(session.id);}};
  if(!access) {await release().catch(()=>undefined);throw new SessionError('capability-unsupported',`${id} returned no WebDriver endpoint`);}
  return {remoteUrl:access.endpoint,remoteCapabilities:{...access.capabilities},release};
}
