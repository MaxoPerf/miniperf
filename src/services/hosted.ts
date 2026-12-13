import {failedTransactions} from './failed-transactions.js';
import {providerHistogram} from './provider-histogram.js';
import {uploadCloudWorkload,type CloudWorkload} from './cloud-upload.js';
import {discoverCloud} from './cloud-discovery.js';
import {cloudOptions} from '../workload-keys.js';
import {builtinClasses} from '../builtin-modules.js';
import {basename,extname} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createEngineMetricsReporter,type MonitoringReporter} from './engine-metrics.js';
import {durationMs} from '../plan.js';
import {randomUUID} from 'node:crypto';
import type {LifecycleInstance} from '@maxoperf/miniperf-sdk';
import type {ResultAggregator, ResultSummary} from '../results.js';

export interface CloudFinalReport {
  aggregate:unknown;
  errors:unknown;
  reportUrl:string;
  csv:(filename:string)=>Promise<unknown>;
}
export interface ExternalOptions {functionalMode?:boolean; artifactsDir?:string; warning?:(message:string)=>void; workload?:CloudWorkload; explicitHosted:boolean; results:ResultAggregator; onRemoteResults?:(result:{aggregate:unknown;errors:unknown}, source:CloudFinalReport)=>void|Promise<void>; fetch?:typeof fetch; waitForRetry?:(milliseconds:number, signal?:AbortSignal)=>Promise<void>; output?:(message:string)=>void}
type Dict=Record<string,unknown>;
const object=(value:unknown):value is Dict=>!!value && typeof value==='object' && !Array.isArray(value);
const identifier=(value:unknown):string=>{const s=String(value ?? '');if(!/^[A-Za-z0-9_-]+$/.test(s)) throw new Error('Invalid remote identifier');return s;};
export function providerEndpoint(value:unknown, fallback:string):string {
  const url=new URL(typeof value==='string'?value:fallback);
  if (url.username || url.password || url.search || url.hash || (url.protocol!=='https:' && !(url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) throw new Error('Invalid provider endpoint');
  return url.href.replace(/\/$/,'');
}
export function providerAuth(token:string):Record<string,string> {
  return token.includes(':') ? {Authorization:`Basic ${Buffer.from(token).toString('base64')}`} : {'X-Api-Key':token};
}
type ReadPolicy = 'cloud discovery'|'test lookup'|'master status'|'result report'|'single read';
const attempts:Record<ReadPolicy,number>={'cloud discovery':10,'test lookup':10,'master status':5,'result report':2,'single read':1};
class ProviderRequestError extends Error {}

class ExternalClient {
  readonly address:string; readonly dataAddress:string; private readonly fetcher:typeof fetch; private readonly auth:Record<string,string>;
  private readonly timeoutMs:number;
  constructor(settings:Dict, private readonly options:Omit<ExternalOptions,'results'>) {
    if(!options.explicitHosted) throw new Error('Remote provider requires explicit selection');
    this.address=providerEndpoint(settings.address,'https://a.blazemeter.com');this.dataAddress=providerEndpoint(settings['data-address'],'https://data.blazemeter.com');this.fetcher=options.fetch ?? fetch;
    if(settings.token!==undefined && typeof settings.token!=='string') throw new TypeError('Provider token must be a string');
    const token=settings.token as string|undefined;
    this.auth=token ? providerAuth(token) : {};
    this.timeoutMs=Math.ceil(durationMs(settings.timeout ?? 30));
    if (this.timeoutMs<1 || this.timeoutMs>2147483647) throw Error('Provider timeout must be between 1 ms and 2147483647 ms');
  }
  async read(path:string,policy:ReadPolicy,signal?:AbortSignal):Promise<Dict> {
    const limit=attempts[policy];
    for (let attempt=1;;attempt++) {
      signal?.throwIfAborted();
      const timeout=AbortSignal.timeout(this.timeoutMs);
      try {
        return await this.request(path,'GET',undefined,false,signal ? AbortSignal.any([signal,timeout]) : timeout);
      } catch (error) {
        signal?.throwIfAborted();
        if (!(error instanceof ProviderRequestError) || attempt>=limit) throw error;
        const ms=policy==='result report' ? this.timeoutMs : Math.min(60000,1000*1.5**(attempt-1))*(0.75+0.5*Math.random());
        this.options.output?.(`Retrying provider ${policy} (attempt ${attempt+1}/${limit})`);
        if (this.options.waitForRetry) await this.options.waitForRetry(ms,signal);
        else await delay(ms,undefined,{signal});
      }
    }
  }
  async request(path:string, method:string, body?:unknown, data=false, signal?:AbortSignal):Promise<Dict> {
    const multipart=body instanceof FormData;
    let response:Response;
    try {response=await this.fetcher(`${data?this.dataAddress:this.address}${path}`,{method,signal,headers:{...this.auth,'X-Client-Id':'miniperf',...(body===undefined || multipart?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:multipart?body:JSON.stringify(body)}),redirect:'error'});}
    catch {throw new ProviderRequestError('Provider request failed');}
    if(!response.ok) {
      await response.body?.cancel().catch(()=>{});
      throw new ProviderRequestError(`Provider request failed (${response.status})`);
    }
    let parsed:unknown;try {const text=await response.text();parsed=text ? JSON.parse(text):{};} catch {throw new ProviderRequestError('Provider response is invalid');}
    if(!object(parsed)) throw new Error('Provider returned an error');
    if(parsed.error) throw new ProviderRequestError('Provider returned an error');
    return parsed;
  }
}
function discoveryEnabled(settings:Dict) {
  for(const field of ['dump-locations','prepare-only']) if(settings[field]!==undefined && typeof settings[field]!=='boolean') throw Error(`modules.cloud.${field} must be a boolean`);
  return settings['dump-locations']===true || settings['prepare-only']===true;
}
/** Complete read-only provider commands before local services, plugins or reporters start. */
export async function cloudPreflight(config:Dict, requireLocations:boolean, output:(text:string)=>void, signal?:AbortSignal):Promise<boolean> {
  const name=typeof config.provisioning==='string' ? config.provisioning : 'local';
  const modules=object(config.modules) ? config.modules : {};
  const provider=modules[name], shared=modules.blazemeter;
  const kind=object(provider) && typeof provider.class==='string' ? builtinClasses[provider.class] : name;
  if(kind!=='cloud' && !requireLocations) return false;
  const settings={...cloudOptions(object(shared) ? shared : {}),...cloudOptions(object(provider) ? provider : {})};
  if(requireLocations && (kind!=='cloud' || settings['dump-locations']!==true)) throw Error('-locations requires read-only cloud location discovery');
  if(!discoveryEnabled(settings)) return false;
  if(typeof settings.token!=='string' || !settings.token) throw Error('A provider token is required');
  const client=new ExternalClient(settings,{explicitHosted:true,output});
  output(await discoverCloud(path=>client.read(path,'cloud discovery',signal),settings));
  return true;
}
const result=(response:Dict):Dict=>{if(!object(response.result)) throw new Error('Provider response is incomplete');return response.result;};

/** Prepare a selected test, then start a single master and retain its final reports. */
export function createCloudProvisioner(spec:Dict,settings:Dict,options:ExternalOptions):LifecycleInstance {
  settings=cloudOptions(settings);
  const client=new ExternalClient(settings,options);
  if(!settings.token) throw new Error('A provider token is required');
  if(discoveryEnabled(settings)) return {
    async prepare(context) {
      const report=await discoverCloud(path=>client.read(path,'cloud discovery',context?.signal),settings);
      options.output?.(report);
    },
    check(){return true;}
  };
  const workload=spec.hasLocalExecutions ? options.workload : undefined;
  if(spec.hasLocalExecutions && !workload) throw new Error('Remote workload upload requires the local plan and its project directory');
  let testId=workload ? undefined : identifier(settings['test-id'] ?? spec['test-id']);
  if(!options.onRemoteResults && settings.detach!==true) throw new Error('Remote result consumer is required');
  let master:string|undefined, ended=false, detached=false;
  let preparation:Promise<void>|undefined,start:Promise<void>|undefined;
  return {
    prepare(context){return preparation ??= (async()=>{
      if(workload) testId=await uploadCloudWorkload(workload,settings,{
        read:path=>client.read(path,'cloud discovery',context?.signal),
        write:(path,method,body)=>client.request(path,method,body,false,context?.signal)
      },context?.signal);
      else await client.read(`/api/v4/tests/${testId}`,'test lookup',context?.signal);
    })();},
    startup(context){return start ??= (async()=>{
      if(!preparation) throw Error('Cloud test has not completed preparation');
      await preparation;context?.signal.throwIfAborted();
      const res=result(await client.request(`/api/v4/tests/${testId}/start`,'POST',undefined,false,context?.signal));
      master=identifier(res.id);options.output?.(`Remote run started: ${master}`);
    })();},
    async check(context){
      if(!master) throw new Error('Remote run was not started');
      if(settings.detach===true) {detached=true;return true;}
      const status=result(await client.read(`/api/v4/masters/${master}/status`,'master status',context?.signal));
      if(typeof status.progress!=='number') throw new Error('Remote status is unavailable');
      if(status.progress<140) return false;
      ended=true;
      const full=result(await client.read(`/api/v4/masters/${master}/full`,'single read',context?.signal));
      if(Array.isArray(full.sessions) && full.sessions.some(s=>object(s)&&Array.isArray(s.errors)&&s.errors.length)) throw new Error('Remote run reported a session failure');
      if(full.hasThresholds) {const thresholds=result(await client.read(`/api/v4/masters/${master}/reports/thresholds?external=false&source=default`,'single read',context?.signal));if(Array.isArray(thresholds.data)&&thresholds.data.some(t=>object(t)&&t.success===false)) throw new Error('Remote run failed a threshold');}
      const aggregate=(await client.read(`/api/v4/masters/${master}/reports/aggregatereport/data`,'result report',context?.signal)).result;
      const errors=(await client.read(`/api/v4/masters/${master}/reports/errorsreport/data?noDataError=false`,'result report',context?.signal)).result;
      if(aggregate===undefined || errors===undefined) throw new Error('Remote result report is unavailable');
      const id=master;
      await options.onRemoteResults!({aggregate,errors},{aggregate,errors,reportUrl:client.address+'/app/#/masters/'+id,
        csv:async filename=>{
          const query=new URLSearchParams({masterId:id,fileName:basename(filename,extname(filename))});
          return (await client.read('/api/v4/data/dump?'+query,'single read',context?.signal)).result;
        }});
      return true;
    },
    async shutdown(){if(master && !ended && !detached) await client.request(`/api/v4/masters/${master}/terminate`,'POST');},
  };
}
function percentile(hist:Record<string,number>,p:number):number {
  const values=Object.entries(hist).map(([v,n])=>[Number(v),n] as const).sort((a,b)=>a[0]-b[0]);const total=values.reduce((sum,[,n])=>sum+n,0);let count=0;
  for(const [ms,n] of values){count+=n;if(count>=total*p)return ms;}throw new Error('Empty histogram');
}
function summary(s:ResultSummary,first:number,last:number) {
  if(s.unknownVerdicts) throw Error('External report requires known sample verdicts');
  if(!s.timingAvailable || s.bytes===null || s.avgLatencySeconds===null) throw new Error('External report requires complete timing, latency and byte metrics');
  return {first,last,duration:last-first,failed:s.knownFailures,hits:s.count,avg:Math.trunc(s.avgRtSeconds!*1000),min:s.rtHist?percentile(s.rtHist,0):s.minRtMs,max:s.rtHist?percentile(s.rtHist,1):s.maxRtMs,std:Math.trunc(s.stddevRtMs!),
    ...(s.rtHist&&{tp90:percentile(s.rtHist,.9),tp95:percentile(s.rtHist,.95),tp99:percentile(s.rtHist,.99)}),latencyAvg:Math.trunc(s.avgLatencySeconds*1000),latencyMax:0,latencyMin:0,latencySTD:0,bytes:s.bytes,bytesMax:0,bytesMin:0,bytesAvg:Math.trunc(s.bytes/s.count),bytesSTD:0,otherErrorsSpillcount:0};
}
/** Final-result upload; unsupported live and artifact features are rejected rather than ignored. */
export function createExternalReporter(spec:Dict,settings:Dict,options:ExternalOptions):MonitoringReporter {
  const generate=settings['generate-failed-transactions'];
  if(generate!==undefined && typeof generate!=='boolean')throw Error('generate-failed-transactions requires a boolean');
  const artifact=generate?failedTransactions(options,[settings.token,spec.signature]):undefined;
  if(artifact && spec['send-data']===false && !settings['send-concurrency-metric'] && settings['happysocks-address']===undefined){
    if(!options.explicitHosted||spec['upload-artifacts']||settings['send-monitoring']||spec['public-report'])
      throw Error('Unsupported external reporting mode');
    identifier(spec['session-id']);
    if(spec['test-id']!==undefined)identifier(spec['test-id']);
    if(typeof spec.signature!=='string'||!spec.signature.trim())throw Error('A session signature is required');
    return {onSample:artifact.onSample,flush:()=>artifact.write(spec['session-id'],spec['test-id'])};
  }
  if(settings['happysocks-address']!==undefined || spec['send-data']===false || settings['send-concurrency-metric']) {
    if(!options.explicitHosted || typeof settings['happysocks-address']!=='string' || !settings['happysocks-address']) throw Error('Select the provider and configure happysocks-address for engine metrics');
    const metrics=createEngineMetricsReporter(spec,settings,options.results,providerEndpoint(settings['happysocks-address'],''));
    if(!artifact)return metrics;
    return {...metrics,onSample:artifact.onSample,async flush(ctx){
      await artifact.write(spec['session-id'],spec['test-id']);
      await metrics.flush?.(ctx);
    }};
  }
  const client=new ExternalClient(settings,options);
  if(spec['upload-artifacts'] || settings['send-monitoring'] || spec['session-id'] || spec['public-report']) throw new Error('Requested external reporting mode is unsupported');
  const testId=spec['test-id']===undefined ? undefined : identifier(spec['test-id']);
  if(settings.token && !testId) throw new Error('Authenticated external reporting requires test-id');
  let final:Promise<void>|undefined;
  return {onSample:artifact?.onSample,flush(){return final ??= (async()=>{
    const buckets=options.results.reportingIntervals();
    if(!buckets.length) throw new Error('No samples available for external reporting');
    const labels=[...new Set(buckets.filter(b=>b.label!=='COMBINED').map(b=>b.label))].sort(), first=Math.min(...buckets.map(b=>b.timestampMs/1000)),last=Math.max(...buckets.map(b=>b.timestampMs/1000));
    const allIntervals=options.results.reportingIntervals(true).sort((a,b)=>a.timestampMs-b.timestampMs);
    const payloadLabels=['ALL',...labels].map(label=>{
      const all=label==='ALL';
      const s=options.results.snapshot({sampleKind:'transaction',...(!all&&{label})});
      const groups=all ? allIntervals : buckets.filter(b=>b.label===label);
      const intervals=groups.map(b=>{
        if(!b.timingAvailable || b.avgLatencySeconds===null || b.bytes===null || b.concurrency===null || b.responseCodes===null) throw new Error('External report requires complete interval metrics');
        const hstRt=providerHistogram(b.rtHist,b.count);
        return {...(hstRt!==undefined&&{hstRt}),ec:b.knownFailures,ts:b.timestampMs/1000,na:b.concurrency,n:b.count,failed:b.knownFailures,rc:Object.entries(b.responseCodes).map(([rc,n])=>({rc,n,f:[]})),t:{min:b.minRtMs,max:b.maxRtMs,sum:b.sumRtMs,n:b.count,std:b.stddevRtMs,avg:b.avgRtSeconds!*1000},lt:{min:0,max:0,sum:b.avgLatencySeconds*1000*b.count,n:b.count,std:0,avg:b.avgLatencySeconds*1000},by:{min:0,max:0,sum:b.bytes,n:b.count,std:0,avg:b.bytes/b.count}};
      });
      return {n:s.count,name:label,interval:1,intervals,samplesNotCounted:0,assertionsNotCounted:0,failedEmbeddedResources:[],failedEmbeddedResourcesSpilloverCount:0,otherErrorsCount:0,errors:options.results.snapshot({...(!all?{label}:{}),outcome:'failed_error_code'}).errors.map(e=>({m:e.message,rc:e.code,count:e.count})),assertions:options.results.snapshot({...(!all?{label}:{}),outcome:'failed_assertion'}).errors.map(e=>({failureMessage:e.message,failures:e.count,name:'All Assertions'})),percentileHistogram:[],percentileHistogramLatency:[],percentileHistogramBytes:[],empty:false,summary:summary(s,first,last)};
    });
    const path=testId ? `/api/v4/tests/${testId}/start-external` : '/api/v4/sessions';
    const started=result(await client.request(path,'POST',{concurrency:1,duration:1}));
    if(!object(started.session) || !object(started.master) || typeof started.signature!=='string') throw new Error('External session response is incomplete');
    const session=identifier(started.session.id),signature=started.signature;
    const query=new URLSearchParams({session_id:session,signature,test_id:String(started.session.testId ?? 'None'),user_id:String(started.session.userId ?? 'None'),pq:'0',target:'labels_bulk',update:'1'});
    let failure:unknown;
    try {
      await artifact?.write(started.session.id,started.session.testId);
      const response=await client.request(`/submit.php?${query}`,'POST',{labels:payloadLabels,sourceID:randomUUID(),final:true},true);if(response.response_code!==undefined && response.response_code!==200) throw new Error('External data submission was rejected'); if(object(response.result) && object(response.result.session) && typeof response.result.session.statusCode==='number' && response.result.session.statusCode>100) throw new Error('Remote session was stopped');}
    catch(e){failure=e;}
    try {await client.request(`/api/v4/sessions/${session}/${testId?'stop':'terminate-external'}`,'POST',testId ? undefined : {signature,testId:started.session.testId,sessionId:started.session.id});} catch(e){failure ??= e;}
    if(failure) throw failure;
  })();}};
}
