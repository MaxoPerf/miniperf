import {fetch} from '../fetch.js';
import { createHash } from 'node:crypto';

export interface HostedOptions {apiOrigin:string; apiKey:string; accountId:string; fetch?:typeof fetch}
export interface HostedPreview {testId:string; accountId:string; name:string|null; projectId:string|null; workspaceId:string|null; files:'unavailable'; workload:'saved-test'; loadProfile:Record<string,unknown>|null; locationPlan:Record<string,unknown>|null; privateDatacenterId:string|null; capacity:'unavailable'; cost:'unavailable'; entitlement:'not-verified'; digest:string}
export interface HostedRun {runId:string; status:string}
export class HostedError extends Error {constructor(readonly status:number, message:string) {super(message);this.name='HostedError';}}
const object=(value:unknown):value is Record<string,unknown> => !!value && typeof value==='object' && !Array.isArray(value);
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
function id(value:string,prefix:string) {if(!new RegExp(`^${prefix}-[a-f0-9]{10}$`).test(value)) throw new TypeError(`Invalid ${prefix} identifier`);return value;}
/** A key is sent in a header. A refused header is quoted in the error, so refuse the value first and never show it. */
export const headerSafe=(key:string)=>/^[\x21-\x7e]+$/.test(key);
export const badKey='The API key has spaces, line breaks or other characters that a key cannot have. Copy it again.';
/** Client for an existing, separately applied and reviewed platform test. */
export class HostedClient {
  private readonly origin:string; private readonly fetcher:typeof fetch; private readonly headers:Record<string,string>;
  private cancellations=new Map<string,Promise<void>>();
  get accountId():string {return this.headers['X-Account-Id']!;}
  constructor(options:HostedOptions) {
    const origin=new URL(options.apiOrigin);
    if (origin.username || origin.password || origin.search || origin.hash || (origin.protocol !== 'https:' && !(origin.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(origin.hostname)))) throw new TypeError('API origin must use HTTPS or loopback HTTP');
    // Secret stores often add a line break at the end. fetch has always dropped it.
    const apiKey=options.apiKey?.trim();
    if (!apiKey || !options.accountId) throw new Error('API key and account ID are required');
    if (!headerSafe(apiKey)) throw new Error(badKey);
    this.origin=origin.href.replace(/\/$/,''); this.fetcher=options.fetch ?? fetch;
    this.headers={Authorization:`Bearer ${apiKey}`,'X-Account-Id':options.accountId};
  }
  async request(path:string, init:RequestInit={}):Promise<unknown> {
    const response=await this.fetcher(`${this.origin}${path}`,{...init,headers:{...this.headers,...init.headers},redirect:'error'});
    if (!response.ok) throw new HostedError(response.status,`Platform request failed (${response.status})`);
    const text=await response.text(); if (!text) return {};
    try {return JSON.parse(text);} catch {throw new Error('Platform returned invalid JSON');}
  }
  async putPresigned(url:string, bytes:Uint8Array, contentType:string):Promise<void> {
    const target=new URL(url);
    if (target.username || target.password || (target.protocol!=='https:' && !(target.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(target.hostname)))) throw new Error('Invalid upload destination');
    let response:Response;
    try {response=await this.fetcher(target.href,{method:'PUT',headers:{'Content-Type':contentType},body:bytes as BodyInit,redirect:'error'});} catch {throw new Error('File upload failed');}
    if (!response.ok) throw new Error(`File upload failed (${response.status})`);
  }
  async preview(testId:string):Promise<HostedPreview> {
    id(testId,'tst'); const data=await this.request(`/v1/tests/${testId}`);
    if (!object(data)) throw new Error('Platform returned an invalid test');
    // Review only workload fields. The stored profile may contain private authoring provenance.
    const profile = data.loadProfile;
    const loadProfile = object(profile) ? Object.fromEntries(
      ['virtualUsers','agentCount','rampUpSeconds','loadStopMode','durationSeconds','iterations','maxVirtualUsersPerRunner','targetRps']
        .filter(key=>typeof profile[key] === 'number' || (key === 'loadStopMode' && typeof profile[key] === 'string'))
        .map(key=>[key,profile[key]])) : null;
    const plan = data.locationPlan;
    const locationPlan:Record<string,unknown>|null = object(plan) ? {} : null;
    if (locationPlan && object(plan)) {
      for (const key of ['managedRegions','privateDatacenterIds']) {
        if (Array.isArray(plan[key])) locationPlan[key] = plan[key].filter((value:unknown)=>typeof value==='string');
      }
      if (Array.isArray(plan.rows)) locationPlan.rows=plan.rows.filter(object).map(row=>Object.fromEntries(
        Object.entries(row).filter(([key,value])=>['kind','cloudProvider','region','privateDatacenterId','runnerCount','weight'].includes(key) && ['string','number'].includes(typeof value))));
    }
    return {loadProfile,locationPlan,privateDatacenterId:typeof data.privateDatacenterId==='string' ? data.privateDatacenterId : null,testId, accountId:this.headers['X-Account-Id']!, name:typeof data.name==='string'?data.name:null, projectId:typeof data.projectId==='string'?data.projectId:null, workspaceId:typeof data.workspaceId==='string'?data.workspaceId:null, files:'unavailable',workload:'saved-test',capacity:'unavailable',cost:'unavailable',entitlement:'not-verified',digest:digest(JSON.stringify(data))};
  }
  async submit(preview:HostedPreview, confirmation:{approved:boolean; digest:string; idempotencyKey:string}):Promise<HostedRun> {
    if (!confirmation.approved || confirmation.digest!==preview.digest) throw new Error('Explicit confirmation of the reviewed preview is required');
    if (!/^[\x21-\x7e]{1,255}$/.test(confirmation.idempotencyKey)) throw new Error('A valid idempotency key is required');
    if (preview.accountId!==this.headers['X-Account-Id']) throw new Error('Preview account changed');
    const current=await this.preview(preview.testId);
    if (current.digest!==preview.digest) throw new Error('Saved test changed after preview');
    const result=await this.request('/v1/runs',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':confirmation.idempotencyKey},body:JSON.stringify({testId:preview.testId})});
    if (!object(result) || typeof result.runId!=='string' || typeof result.status!=='string') throw new Error('Platform returned an invalid run');
    id(result.runId,'run'); return {runId:result.runId,status:result.status};
  }
  async status(runId:string):Promise<Record<string,unknown>> {id(runId,'run'); const value=await this.request(`/v1/runs/${runId}`); if (!object(value)) throw new Error('Platform returned invalid run status'); return value;}
  cancel(runId:string):Promise<void> {
    id(runId,'run'); let pending=this.cancellations.get(runId);
    if (!pending) {pending=this.request(`/v1/runs/${runId}/cancel`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(()=>{}).catch(error=>{this.cancellations.delete(runId);throw error;}); this.cancellations.set(runId,pending);}
    return pending;
  }
  async artifacts(runId:string):Promise<unknown> {id(runId,'run'); return this.request(`/v1/runs/${runId}/artifacts`);}
}

export interface HostedProvisionerOptions {
  client:HostedClient;
  /** Called after read-only preflight; must return a fresh explicit approval bound to the digest. */
  confirm:(preview:HostedPreview)=>Promise<{approved:boolean; digest:string; idempotencyKey:string}>;
  onStarted?:(run:HostedRun)=>void;
}
/** Only saved-test execution is supported: raw local plans must first be applied through the platform. */
export function createBuiltinProvisioner(name:string, input:{testId:string; localExecutions:number}, options:HostedProvisionerOptions) {
  if (name!=='maxoperf') return undefined;
  if (input.localExecutions !== 0) throw new Error('Local workload cannot be mapped to a saved test automatically; apply and review it first');
  let preview:HostedPreview|undefined, run:HostedRun|undefined, terminal=false;
  return {
    async prepare() { preview=await options.client.preview(input.testId); },
    async startup() {
      if (!preview) throw new Error('Hosted preflight has not completed');
      const confirmation=await options.confirm(preview);
      run=await options.client.submit(preview,confirmation); options.onStarted?.(run);
    },
    async check() {
      if (!run) throw new Error('Hosted run has not started');
      const state=await options.client.status(run.runId);
      if (state.status==='passed') {terminal=true;return true;}
      if (state.status==='failed' || state.status==='cancelled') {terminal=true;throw new Error(`Hosted run ${state.status}`);}
      if (typeof state.status!=='string' || !state.status) throw new Error('Hosted run status is unavailable');
      return false;
    },
    async shutdown() {if (run && !terminal) await options.client.cancel(run.runId);},
  };
}
