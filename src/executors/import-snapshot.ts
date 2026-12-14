import {gatlingGroups,type GatlingGroups} from './classic/gatling-groups.js';
import {remoteReports,isRemoteFormat,remoteSnapshot,type RemoteFormat} from './import-remote.js';
import {readLocustWorkers,workerLimits} from './import-locust-workers.js';
import {reportInventory} from './report-inventory.js';
import {importTestng} from './import-testng.js';
import {readShards,maxWorkers,maxParts,maxDirectoryEntries,sources,maxManifestBytes,maxShardBytes} from './import-shards.js';
import {importSiege} from './import-siege.js';
import {importSelenium} from './import-selenium.js';
import {importRobot} from './import-robot.js';
import {importNewman} from './import-newman.js';
import {importMolotov} from './import-molotov.js';
import {importMochaIsolated} from './import-mocha.js';
import {importMocha} from './import-mocha.js';
import {importDotnet} from './import-dotnet.js';
import {importApiritif} from './import-apiritif.js';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {setImmediate as tick,setTimeout as delay} from 'node:timers/promises';
import type {LifecycleContext,SampleEvent} from '@maxoperf/miniperf-sdk';
import {importFunctional} from './import-functional.js';
import {importGatling} from './import-gatling.js';
import {importGrinder} from './import-grinder.js';
import {importLocust} from './import-locust.js';
import {importTsung} from './import-tsung.js';
import {importVegeta} from './import-vegeta.js';

type Reader=(data:Buffer,scenarioId:string,scenarioRef?:string)=>Iterable<SampleEvent>;
const functional=(name:Parameters<typeof importFunctional>[3]):Reader=>(data,id,ref)=>importFunctional(data,id,ref,name);
const readers={
  'testng-tsv':importTestng,
  'siege-csv':importSiege,
  'selenium-ldjson':importSelenium,
  'robot-xml':importRobot,
  'newman-json':importNewman,
  'molotov-json':importMolotov,
  'mocha-isolated-json':importMochaIsolated,
  'mocha-json':importMocha,
  'dotnet-ndjson':importDotnet,
  'apiritif-ldjson':importApiritif,
  'gatling-binary':importGatling,
  'grinder-log':importGrinder,
  'locust-requests':importLocust,
  'tsung-log':importTsung,
  'vegeta-json':importVegeta,
  'junit-xml':functional('junit-xml'),
  'playwright-json':functional('playwright-json'),
  trx:functional('trx'),
} satisfies Record<string,Reader>;

export type NativeReportFormat=keyof typeof readers;
export const nativeReportFormats=Object.freeze(Object.keys(readers) as NativeReportFormat[]);
const maxBytes=maxShardBytes;
const maxEvents=100000;

// Keep discoverable names separate from the parser's internal identifiers.
export const detectedReaders=Object.freeze({
  'jmeter-csv':'csv','jmeter-xml':'xml','k6-json':'k6-json','k6-csv':'k6-csv',
  'ab-tsv':'ab','gatling-text':'gatling','miniperf-ldjson':'ldjson',
} as const);
// Aggregated KPI/error streams can depend on untimed sidecars and cannot
// be re-bucketed as individual observations after applying a clock offset.
const manifestFormats=[...nativeReportFormats,...Object.keys(detectedReaders).filter(name=>name!=='miniperf-ldjson'),'functional-ldjson'];
type CompletedReader=(format:string,data:Buffer,ctx:LifecycleContext)=>Promise<void>;
export function replayFormats(){
  return {
    detected:Object.keys(detectedReaders),
    producers:reportInventory(),
    manifest:{format:'manifest-v1',maxWorkers,maxParts,maxDirectoryEntries,sources:[...sources],maxManifestBytes,maxBytes,maxEvents,formats:[...manifestFormats]},
    workerStatistics:{format:'locust-workers',...workerLimits},
    remoteCases:{journal:'cases.ndjson',reports:{...remoteReports},maxBytes,maxEvents,maxLineBytes:1024*1024},
    explicit:[...Object.keys(remoteReports),'locust-workers','manifest-v1','functional-ldjson','phantom-phout',...nativeReportFormats],
    snapshots:{formats:[...nativeReportFormats],maxBytes,maxEvents},
  };
}

export function readNativeReport(format:NativeReportFormat,data:Buffer,scenarioId:string,scenarioRef?:string,options:{gatlingGroups?:GatlingGroups}={}){
  if(!Object.hasOwn(readers,format)||!Buffer.isBuffer(data)||data.length>maxBytes||!scenarioId)
    throw Error('Expected a supported native report of at most 16 MiB and a scenario ID');
  const mode=gatlingGroups(options);
  if(format==='gatling-binary')return importGatling(data,scenarioId,scenarioRef,mode);
  if(mode)throw Error('gatling-groups requires a Gatling report');
  return readers[format](data,scenarioId,scenarioRef);
}

async function snapshot(path:string,signal:AbortSignal,limit=maxBytes){
  signal.throwIfAborted();
  const fd=await open(path,constants.O_RDONLY|constants.O_NONBLOCK|(constants.O_NOFOLLOW??0));
  try{
    const before=await fd.stat();
    if(!before.isFile()||!before.size||before.size>limit)
      throw Error('Native replay needs a nonempty regular file of at most '+limit/1024/1024+' MiB');
    const data=Buffer.alloc(before.size);
    for(let offset=0;offset<data.length;){
      signal.throwIfAborted();
      const {bytesRead}=await fd.read(data,offset,Math.min(256*1024,data.length-offset),offset);
      if(!bytesRead)throw Error('Native report truncated during import');
      offset+=bytesRead;
    }
    const after=await fd.stat();
    if(before.size!==after.size||before.ctimeMs!==after.ctimeMs||before.mtimeMs!==after.mtimeMs)
      throw Error('Native report changed during import');
    return data;
  }finally{await fd.close();}
}

async function mergedSnapshots(project:string,file:string,id:string,ref:string|undefined,ctx:LifecycleContext,readCompleted:CompletedReader,mode?:GatlingGroups){
  const {signal}=ctx;
  const shards=await readShards(project,file,signal,manifestFormats);
  if(mode && !shards.some(s=>s.format==='gatling-text'||s.format==='gatling-binary'))throw Error('gatling-groups requires a Gatling report');
  const rows:SampleEvent[]=[];
  // Validate every worker before publishing. Retain the original order at ties.
  for(const {worker,format,data,offsetMs} of shards){
    signal.throwIfAborted();
    const reader=nativeReportFormats.find(name=>name===format);
    function adjust(time:number){
      const adjusted=time+offsetMs;
      if(!Number.isFinite(adjusted)||adjusted<0||adjusted>8640000000000000)
        throw Error('Invalid adjusted timestamp for worker '+worker);
      return adjusted;
    }
    const start=rows.length;
    async function collect(row:SampleEvent){
      if(rows.length>=maxEvents)throw Error('Manifest exceeds 100,000 events');
      const timestamp=adjust(row.timestamp);
      // Stream readers attach criteria metadata to the original event by
      // identity (for example an omitted JTL Connect column). Keep it intact.
      const event=reader?{...row}:row;
      if(row.workerId!==undefined)event.nativeWorkerId=row.workerId;
      Object.assign(event,{timestamp,timestampMs:timestamp,workerId:worker});
      for(const field of ['workerAdmittedAtMs','startTimeMs']){
        if(typeof row[field]==='number')event[field]=adjust(row[field]);
      }
      if(Array.isArray(row.steps))event.steps=row.steps.map(step=>
        typeof step.timestampMs==='number'?{...step,timestampMs:adjust(step.timestampMs)}:step);
      rows.push(event);
      if(rows.length%256===0)await tick(undefined,{signal});
    }
    if(reader){
      for(const row of readNativeReport(reader,data,id,ref,reader==='gatling-binary'?{gatlingGroups:mode}:undefined))await collect(row);
    }else{
      await readCompleted(format,data,{...ctx,signal,emit:collect});
    }
    if(start===rows.length)throw Error('Worker report contains no measurements');
  }
  rows.sort((a,b)=>a.timestamp-b.timestamp);
  // A named sample generates a COMBINED rollup. Reject a second source of
  // that same rollup before an earlier worker can appear to have succeeded.
  const rollups=new Map<string,boolean>();
  let second=-1;
  for(const row of rows){
    if(row.kind!=='observation')continue;
    const current=Math.floor(row.timestamp/1000);
    if(current!==second){rollups.clear();second=current;}
    const key=JSON.stringify([row.sampleKind,row.stepLabel??'']);
    const literal=row.label==='COMBINED';
    if(rollups.has(key)&&rollups.get(key)!==literal)throw Error('Overlapping COMBINED and named samples in worker reports');
    rollups.set(key,literal);
  }
  return rows.values();
}

type Config=Record<string,unknown>;
export function createNativeImport(format:NativeReportFormat|RemoteFormat|'manifest-v1'|'locust-workers',config:Config,scenario:Config,readCompleted:CompletedReader){
  const mode=gatlingGroups(config,scenario);
  if(mode && format!=='gatling-binary' && format!=='manifest-v1')throw Error('gatling-groups requires a Gatling report');
  const option=(key:string)=>config[key]??scenario[key];
  const file=option('data-file');
  if(typeof file!=='string'||!file.trim()||option('data-file-pattern')!==undefined||
     option('errors-file')!==undefined||option('phantom-full-log')!==undefined||option('tail')===true)
    throw Error(format+' requires one completed data-file without tail, pattern or sidecars');
  const id=config.scenarioId;
  if(typeof id!=='string'||!id)throw Error('Native replay requires a scenario ID');
  const ref=typeof config.scenarioName==='string'?config.scenarioName:undefined;
  const project=String(config.projectDir??process.cwd());
  let rows:Iterator<SampleEvent>|undefined,paused=false,pace=0;
  const load=async(ctx:LifecycleContext)=>{
    if(format==='manifest-v1')return mergedSnapshots(project,file,id,ref,ctx,readCompleted,mode);
    if(isRemoteFormat(format))return remoteSnapshot(format,resolve(project,file),id,ref,scenario,ctx.signal);
    if(format==='locust-workers'){
      const input=await snapshot(resolve(project,file),ctx.signal,workerLimits.maxBytes);
      return (await readLocustWorkers(input,id,ref,ctx.signal)).values();
    }
    const data=await snapshot(resolve(project,file),ctx.signal);
    const read=()=>readNativeReport(format,data,id,ref,{gatlingGroups:mode});
    // Preflight the same immutable bytes before publishing any partial success.
    // Two passes avoid retaining a second in-memory array of observations.
    let count=0;
    for(const row of read()){
      if(!Number.isFinite(row.timestamp)||++count>maxEvents)throw Error('Invalid native report time or excessive sample count');
      if(count%256===0)await tick(undefined,{signal:ctx.signal});
    }
    if(!count)throw Error('Native report contains no measurements');
    return read()[Symbol.iterator]();
  }
  return {
    pause(){paused=true;},
    resume(){paused=false;},
    setPace(ms:number){
      if(!Number.isFinite(ms)||ms<0)throw Error('Invalid native replay pace');
      pace=ms;
    },
    async check(ctx:LifecycleContext){
      if(paused)return false;
      rows??=await load(ctx);
      for(let n=0;n<256&&!paused;n++){
        ctx.signal.throwIfAborted();
        if(pace)await delay(pace,undefined,{signal:ctx.signal});
        if(paused)break;
        const next=rows.next();
        if(next.done)return true;
        const event=next.value;
        await ctx.emit(event.executor==='external-results-loader'?event:{...event,executor:'external-results-loader'});
      }
      return false;
    },
    shutdown(){rows?.return?.();rows=undefined;},
  };
}
