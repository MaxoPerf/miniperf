/** Browser session providers: where a journey's browser comes from and how its session is leased, paused and handed over. */
export type SessionProviderKind='installed'|'downloaded'|'attached'|'fleet'|'third-party';
export type SessionState='running'|'paused'|'takenOver'|'closed'|'expired';
export const sessionProviderKinds:readonly SessionProviderKind[]=['installed','downloaded','attached','fleet','third-party'];
/** What a provider actually implements. Unsupported operations are refused, never silently ignored. */
export interface ProviderCapabilities {
  browsers:readonly string[];
  install:boolean;pause:boolean;takeover:boolean;
  /** Maximum lease the provider grants in milliseconds. Absent means the provider has no lease limit. */
  maxLeaseMs?:number;
  video:boolean;trace:boolean;har:boolean;
  /** Protocols the provider's sessions speak. Absent means Playwright-capable. */
  protocols?:SessionProtocols;
}
export interface DiscoveredBrowser {browser:string;version?:string;path?:string;installed:boolean}
export interface LaunchRequest {browser:string;version?:string;headless?:boolean;leaseMs?:number;
  /** Also open a Chrome DevTools endpoint. Chromium family only. */
  cdp?:boolean;
  /** Also start chromedriver for WebDriver clients. Chromium family only. Implies `cdp`. */
  webdriver?:boolean;
  /** Provider-specific session capabilities from `browser.capabilities`. */
  capabilities?:Readonly<Record<string,string>>;
  /** `env:NAME` reference to the credential. The adapter resolves the value; errors name only NAME. */
  credentialsRef?:string;
  /** The caller opens its own WebDriver session. Provide the endpoint and capabilities, create no session. */
  deferSession?:boolean}
/** Which automation protocols the session's endpoint speaks. */
export interface SessionProtocols {playwright:boolean;cdp:boolean;webdriver:boolean}
/** A WebDriver server for the session's browser. A client creates its WebDriver session with these capabilities. */
export interface WebDriverAccess {endpoint:string;capabilities:{browserName:string;[option:string]:unknown}}
export interface ProviderSession {id:string;browser:string;endpoint?:string;cdpEndpoint?:string;webdriver?:WebDriverAccess;leaseMs?:number;protocols?:SessionProtocols}
export interface SessionInfo {id:string;browser:string;endpoint?:string;cdpEndpoint?:string;webdriver?:WebDriverAccess;protocols?:SessionProtocols;state:SessionState;leaseExpiresAt?:number}
export interface BrowserSessionProvider {
  readonly kind:SessionProviderKind;readonly id:string;
  capabilities():ProviderCapabilities;
  discover(signal:AbortSignal):Promise<DiscoveredBrowser[]>;
  install?(browser:string,signal:AbortSignal):Promise<DiscoveredBrowser>;
  launch(request:LaunchRequest,signal:AbortSignal):Promise<ProviderSession>;
  pause?(session:string):Promise<void>;
  takeover?(session:string):Promise<void>;
  resume?(session:string):Promise<void>;
  close(session:string):Promise<void>;
}
export class SessionError extends Error {
  constructor(readonly code:'unsupported'|'lease-expired'|'closed'|'state'|'unknown-session'|'unavailable'
    |'provider-unavailable'|'capability-unsupported'|'quota-exceeded'|'auth-failed',message:string){super(message);this.name='SessionError';}
}
interface Held {provider:BrowserSessionProvider;session:ProviderSession;state:SessionState;expiresAt?:number;timer?:ReturnType<typeof setTimeout>;cleanup?:Promise<void>}

/** Tracks every live session, enforces the lease and the allowed state changes. */
export class BrowserSessionManager {
  readonly #sessions=new Map<string,Held>();
  readonly #providers=new Map<string,BrowserSessionProvider>();
  readonly #pendingCleanup=new Set<Promise<void>>();
  constructor(providers:readonly BrowserSessionProvider[],private readonly now:()=>number=Date.now){
    for(const provider of providers){
      if(!sessionProviderKinds.includes(provider.kind)) throw new SessionError('unsupported',`Unknown session provider kind ${String(provider.kind)}`);
      if(this.#providers.has(provider.id)) throw new SessionError('state',`Duplicate session provider ${provider.id}`);
      this.#providers.set(provider.id,provider);
    }
  }
  /** One row per provider: its kind and capability report. */
  report(){return [...this.#providers.values()].map(p=>({id:p.id,kind:p.kind,...p.capabilities()}));}
  #provider(id:string){
    const provider=this.#providers.get(id);
    if(!provider) throw new SessionError('unavailable',`No session provider ${id}`);
    return provider;
  }
  async discover(providerId:string,signal:AbortSignal){return this.#provider(providerId).discover(signal);}
  async install(providerId:string,browser:string,signal:AbortSignal){
    const provider=this.#provider(providerId);
    if(!provider.capabilities().install||!provider.install) throw new SessionError('unsupported',`Provider ${providerId} cannot install browsers`);
    return provider.install(browser,signal);
  }
  async launch(providerId:string,request:LaunchRequest,signal:AbortSignal):Promise<SessionInfo> {
    const provider=this.#provider(providerId),caps=provider.capabilities();
    if(!caps.browsers.includes(request.browser)) throw new SessionError('unsupported',`Provider ${providerId} does not offer ${request.browser}`);
    if(request.leaseMs!==undefined&&!(request.leaseMs>0&&Number.isFinite(request.leaseMs))) throw new SessionError('state','leaseMs must be a positive number');
    if(caps.maxLeaseMs!==undefined&&request.leaseMs!==undefined&&request.leaseMs>caps.maxLeaseMs)
      throw new SessionError('unsupported',`Provider ${providerId} grants at most ${caps.maxLeaseMs} ms, not ${request.leaseMs}`);
    const session=await provider.launch(request,signal);
    const leaseMs=session.leaseMs??request.leaseMs??caps.maxLeaseMs;
    const held:Held={provider,session,state:'running'};
    if(leaseMs!==undefined){
      held.expiresAt=this.now()+leaseMs;
      held.timer=setTimeout(()=>{void this.#expire(held);},leaseMs);
      held.timer.unref?.();
    }
    this.#sessions.set(session.id,held);
    return this.#info(held);
  }
  #info(held:Held):SessionInfo {
    return {id:held.session.id,browser:held.session.browser,...(held.session.endpoint?{endpoint:held.session.endpoint}:{}),
      ...(held.session.cdpEndpoint?{cdpEndpoint:held.session.cdpEndpoint}:{}),
      ...(held.session.webdriver?{webdriver:held.session.webdriver}:{}),
      ...(held.session.protocols?{protocols:held.session.protocols}:{}),state:held.state,
      ...(held.expiresAt!==undefined?{leaseExpiresAt:held.expiresAt}:{})};
  }
  #retire(held:Held,state:'closed'|'expired'){
    clearTimeout(held.timer);
    held.timer=undefined;
    held.state=state;
    // Keep the terminal error and idempotent close without retaining endpoints.
    const {id,browser}=held.session;
    held.session={id,browser};
  }
  #cleanup(held:Held){
    const id=held.session.id;
    let resolve!:()=>void,reject!:(error:unknown)=>void;
    const operation=new Promise<void>((ok,fail)=>{resolve=ok;reject=fail;});
    const cleanup=operation.then(
      ()=>{held.cleanup=undefined;this.#pendingCleanup.delete(cleanup);},
      error=>{held.cleanup=undefined;this.#pendingCleanup.delete(cleanup);throw error;},
    );
    held.cleanup=cleanup;
    this.#pendingCleanup.add(cleanup);
    try {Promise.resolve(held.provider.close(id)).then(resolve,reject);} catch(error){reject(error);}
    return cleanup;
  }
  #expire(held:Held){
    if(held.state==='closed'||held.state==='expired') return;
    this.#retire(held,'expired');
    void this.#cleanup(held).catch(()=>undefined);
  }
  #live(id:string):Held {
    const held=this.#sessions.get(id);
    if(!held) throw new SessionError('unknown-session',`Unknown session ${id}`);
    // The timer may not have fired yet when the clock is controlled elsewhere.
    if(held.state==='running'||held.state==='paused'||held.state==='takenOver'){
      if(held.expiresAt!==undefined&&this.now()>=held.expiresAt){void this.#expire(held);throw new SessionError('lease-expired',`Session ${id} lease expired`);}
      return held;
    }
    if(held.state==='expired') throw new SessionError('lease-expired',`Session ${id} lease expired`);
    throw new SessionError('closed',`Session ${id} is closed`);
  }
  inspect(id:string):SessionInfo {return this.#info(this.#live(id));}
  // A control reply can arrive after close, lease expiry or reuse of the ID.
  // Check the original session and its clock again before publishing the reply.
  #commit(held:Held,state:'paused'|'takenOver'|'running'){
    const {id}=held.session;
    if(this.#sessions.get(id)!==held) throw new SessionError('closed',`Session ${id} was replaced`);
    this.#live(id).state=state;
  }
  async pause(id:string){
    const held=this.#live(id);
    if(!held.provider.capabilities().pause||!held.provider.pause) throw new SessionError('unsupported',`Provider ${held.provider.id} cannot pause a session`);
    if(held.state!=='running') throw new SessionError('state',`Cannot pause a ${held.state} session`);
    await held.provider.pause(id);this.#commit(held,'paused');
  }
  async takeover(id:string){
    const held=this.#live(id);
    if(!held.provider.capabilities().takeover||!held.provider.takeover) throw new SessionError('unsupported',`Provider ${held.provider.id} does not support human takeover`);
    if(held.state!=='running'&&held.state!=='paused') throw new SessionError('state',`Cannot take over a ${held.state} session`);
    await held.provider.takeover(id);this.#commit(held,'takenOver');
  }
  async resume(id:string){
    const held=this.#live(id);
    if(held.state!=='paused'&&held.state!=='takenOver') throw new SessionError('state',`Cannot resume a ${held.state} session`);
    if(!held.provider.resume) throw new SessionError('unsupported',`Provider ${held.provider.id} cannot resume a session`);
    await held.provider.resume(id);this.#commit(held,'running');
  }
  /** Closing is idempotent and also closes an expired session. */
  async close(id:string){
    const held=this.#sessions.get(id);
    if(!held) throw new SessionError('unknown-session',`Unknown session ${id}`);
    if(held.state==='closed') return held.cleanup;
    const wasExpired=held.state==='expired';
    this.#retire(held,'closed');
    if(!wasExpired) return this.#cleanup(held);
    return held.cleanup;
  }
  /** Close everything still open, for example on run cancellation. Errors do not stop the others. */
  async closeAll(){
    const closing=[...this.#sessions.keys()].map(id=>this.close(id));
    const results=await Promise.allSettled([...closing,...this.#pendingCleanup]);
    const failed=results.find(r=>r.status==='rejected') as PromiseRejectedResult|undefined;
    if(failed) throw failed.reason;
  }
}
