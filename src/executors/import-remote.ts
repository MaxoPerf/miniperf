import {basename,dirname,join} from 'node:path';
import {setImmediate as tick} from 'node:timers/promises';
import type {LifecycleContext,SampleEvent} from '@maxoperf/miniperf-sdk';
import {CaseJournal} from './remote/cases.js';
import {playwrightOptions} from './functional/playwright-options.js';
import {reportFiles,maxShardBytes,remoteReports,isRemoteFormat,type RemoteFormat} from './import-shards.js';

export {remoteReports,isRemoteFormat,type RemoteFormat};

type RemoteOptions={
  scenarioId:string; scenarioRef?:string; signal?:AbortSignal;
  reportGranularity?:string; reportExcludePrefix?:string;
};

/** Reconcile the exact final report before exposing any candidate event. */
export async function readRemoteCases(format:RemoteFormat, journal:Buffer, final:Buffer, options:RemoteOptions){
  const {scenarioId,scenarioRef,signal=new AbortController().signal,...settings}=options;
  signal.throwIfAborted();
  if(!isRemoteFormat(format)||!scenarioId||!Buffer.isBuffer(journal)||!Buffer.isBuffer(final)||
     !journal.length||!final.length||journal.length+final.length>maxShardBytes)
    throw Error('Expected a remote case journal and final report within 16 MiB');
  // Callers can reuse their buffers as soon as the asynchronous read starts.
  journal=Buffer.from(journal);
  final=Buffer.from(final);
  const playwright=format==='remote-playwright';
  if(!playwright && Object.keys(settings).length)throw Error('Only Playwright supports step reporting');
  const mode=playwright?playwrightOptions(settings,{}):undefined;
  const reader=new CaseJournal(playwright?'playwright-json':'junit-xml',
    {scenarioId,scenarioRef,executor:format},mode?.explicit?mode:undefined,true);
  const rows:SampleEvent[]=[];
  const ctx:LifecycleContext={signal,reportFailure(error){throw error;},async emit(event){
    signal.throwIfAborted();
    if(rows.length>=100000||!Number.isFinite(event.timestamp))throw Error();
    rows.push({...event,executor:'external-results-loader',evidenceAvailability:'unavailable'});
    if(rows.length%256===0)await tick(undefined,{signal});
  }};
  try{
    for(let start=0;start<journal.length;start+=65536){
      await tick(undefined,{signal});
      await reader.append(journal.subarray(start,start+65536),ctx);
    }
    await reader.finish(final,ctx);
    if(!rows.length)throw Error();
    return rows;
  }catch{
    signal.throwIfAborted();
    throw Error('Invalid, conflicting or incomplete remote case reports. Check timestamps, case totals and report settings.');
  }
}

export async function remoteSnapshot(format:RemoteFormat,path:string,scenarioId:string,scenarioRef:string|undefined,
    scenario:Record<string,unknown>,signal:AbortSignal){
  if(basename(path)!=='cases.ndjson')throw Error('Remote replay requires cases.ndjson beside '+remoteReports[format]);
  const files=reportFiles(signal);
  let journal,final;
  try{
    journal=await files.snapshot(path,maxShardBytes);
    final=await files.snapshot(join(dirname(path),remoteReports[format]),maxShardBytes-journal.length);
    await files.verify();
  }catch{
    signal.throwIfAborted();
    throw Error('Expected completed cases.ndjson and '+remoteReports[format]+' without links, together at most 16 MiB');
  }
  return remoteEvents(format,journal,final,scenarioId,scenarioRef,scenario,signal);
}

export async function remoteEvents(format:RemoteFormat,journal:Buffer,final:Buffer,scenarioId:string,scenarioRef:string|undefined,
    scenario:Record<string,unknown>,signal:AbortSignal){
  const opts:RemoteOptions={scenarioId,scenarioRef,signal};
  for(const [key,alias] of [['reportGranularity','report-granularity'],['reportExcludePrefix','report-exclude-prefix']] as const){
    if(Object.hasOwn(scenario,key)&&Object.hasOwn(scenario,alias))throw Error('Duplicate '+key);
    const value=Object.hasOwn(scenario,key)?scenario[key]:scenario[alias];
    if(value!==undefined){
      if(typeof value!=='string')throw Error('Invalid '+key);
      opts[key]=value;
    }
  }
  return (await readRemoteCases(format,journal,final,opts)).values();
}
