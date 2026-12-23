import {readPhantomSamples,phantomObservation} from './phantom-replay.js';
import {replayRows} from '../replay-rows.js';
import {summarizeKpiRows} from '../kpi-rows.js';
import {reconcileUntimed} from '../untimed.js';
import {materializeOutcomeRows} from '../outcome-segments.js';
import {gatlingGroups,type GatlingGroups} from './classic/gatling-groups.js';
import {remoteReports,isRemoteFormat,remoteSnapshot,remoteEvents,type RemoteFormat} from './import-remote.js';
import {readLocustWorkers,workerLimits} from './import-locust-workers.js';
import {reportInventory} from './report-inventory.js';
import {importTestng} from './import-testng.js';
import {reportFiles,readShards,maxWorkers,maxParts,maxDirectoryEntries,sources,maxManifestBytes,maxShardBytes,maxStreamBytes,type Shard} from './import-shards.js';
import {importSiege,siegeSamples} from './import-siege.js';
import {importSelenium} from './import-selenium.js';
import {importRobot} from './import-robot.js';
import {importNewman} from './import-newman.js';
import {importMolotov,molotovSamples} from './import-molotov.js';
import {MolotovGauge} from './load/molotov.js';
import {importMochaIsolated} from './import-mocha.js';
import {importMocha} from './import-mocha.js';
import {importDotnet} from './import-dotnet.js';
import {importApiritif} from './import-apiritif.js';
import {constants} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {resolve} from 'node:path';
import {setImmediate as tick,setTimeout as delay} from 'node:timers/promises';
import type {LifecycleContext,SampleEvent} from '@maxoperf/miniperf-sdk';
import {importFunctional} from './import-functional.js';
import {EventSpool,spoolLimits} from './import-spool.js';
import {importGatling} from './import-gatling.js';
import {grinderSamples,importGrinder} from './import-grinder.js';
import {importLocust,locustEvents} from './import-locust.js';
import {importTsung,tsungProtocolRecords} from './import-tsung.js';
import {importVegeta,vegetaObservation,vegetaRows} from './import-vegeta.js';
import {randomUUID} from 'node:crypto';
import {globSync} from 'node:fs';
import {relative} from 'node:path';
import {importCapture,captureVersions} from './import-capture.js';
import {importReport,reportSchemaVersions} from './import-report.js';
import {hostPart,type ReportReader} from '../builtin-hosts.js';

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
  'nunit-xml':functional('nunit-xml'),
  'xunit-xml':functional('xunit-xml'),
  'miniperf-capture':importCapture,
  'miniperf-report':importReport,
} satisfies Record<string,Reader>;

export type NativeReportFormat=keyof typeof readers;
export const nativeReportFormats=Object.freeze(Object.keys(readers) as NativeReportFormat[]);
const maxBytes=maxShardBytes;
const maxEvents=100000;

/** Reader revisions a caller may select with data-format-version. Every other format has a single revision, 1. */
export const formatVersions:Readonly<Record<string,readonly number[]>>=Object.freeze({'miniperf-capture':captureVersions,'miniperf-report':reportSchemaVersions});
export function selectFormatVersion(format:unknown,version:unknown){
  if(version===undefined)return;
  if(typeof format!=='string'||!format)throw Error('data-format-version requires data-format');
  const known=format.includes(':')?undefined:formatVersions[format]??[1];
  if(!known)throw Error('data-format-version is not supported for reader plugins; the plugin declares its own versions');
  const number=typeof version==='string'&&/^\d+$/.test(version)?Number(version):version;
  if(typeof number!=='number'||!known.includes(number))
    throw Error('Unsupported data-format-version '+String(version)+' for '+format+'; supported: '+known.join(', '));
}

export type ImportProgress={phase:'validating'|'importing';events:number;bytes?:number;done:boolean};
export type ImportProgressSink=(progress:ImportProgress)=>void;
const progressEvery=256;

/** One shard per matching file, in ASCII name order, as a manifest-v1 document. */
export function patternManifest(project:string,pattern:string,format:string){
  const root=resolve(project);
  const files=globSync(resolve(root,pattern)).sort();
  if(!files.length)throw Error('Replay input pattern matched no file');
  return {version:1,format,shards:files.map((file,index)=>({worker:'file-'+String(index+1).padStart(3,'0'),file:relative(root,file)}))};
}
export const supportsPatternImport=(format:unknown)=>typeof format==='string'&&manifestFormats.includes(format)&&format!=='manifest-v1';

// Keep discoverable names separate from the parser's internal identifiers.
export const detectedReaders=Object.freeze({
  'jmeter-csv':'csv','jmeter-xml':'xml','k6-json':'k6-json','k6-csv':'k6-csv',
  'ab-tsv':'ab','gatling-text':'gatling','miniperf-ldjson':'ldjson',
} as const);
const streamFormats=[...Object.keys(detectedReaders).filter(name=>name!=='miniperf-ldjson'),'functional-ldjson'];
const maxStreamEventBytes=64*1024*1024;
const aggregateFormats=['miniperf-ldjson','locust-workers','miniperf-report'];
const explicit=[...Object.keys(remoteReports),'locust-workers','manifest-v1','functional-ldjson','phantom-phout',...nativeReportFormats];
const manifestFormats=[...Object.keys(detectedReaders),...explicit.filter(name=>name!=='manifest-v1')];
const readerPart=(format:NativeReportFormat)=>hostPart<Promise<ReportReader>>('readers',format);
type CompletedReader=(format:string,data:Shard['data'],ctx:LifecycleContext)=>Promise<void>;
export function replayFormats(){
  return {
    detected:Object.keys(detectedReaders),
    producers:reportInventory(),
    manifest:{format:'manifest-v1',maxWorkers,maxParts,maxDirectoryEntries,sources:[...sources],maxManifestBytes,maxBytes,maxEvents:spoolLimits().total,memoryEvents:spoolLimits().memory,formats:[...manifestFormats],aggregateFormats:[...aggregateFormats],
      streaming:{formats:[...streamFormats],maxBytes:maxStreamBytes,maxTextRecordBytes:maxShardBytes,maxEventBytes:maxStreamEventBytes}},
    workerStatistics:{format:'locust-workers',...workerLimits},
    remoteCases:{journal:'cases.ndjson',reports:{...remoteReports},maxBytes,maxEvents,maxLineBytes:1024*1024},
    directory:{maxReports:maxWorkers,duplicates:'skip'},
    largeFiles:{formats:[...lineFormats],maxBytes:maxStreamBytes},
    readerPlugins:'dataFormat: <plugin id>:<reader id>',
    explicit:[...explicit],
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

const lineFormats=['locust-requests','vegeta-json','grinder-log','siege-csv','apiritif-ldjson','dotnet-ndjson','molotov-json','selenium-ldjson','testng-tsv','tsung-log'] as const;
type LineFormat=typeof lineFormats[number];
const isLineFormat=(format:string):format is LineFormat=>(lineFormats as readonly string[]).includes(format);

async function* largeReport(format:LineFormat,file:string,id:string,ref:string|undefined,signal:AbortSignal){
  // Reject a linked report, but allow linked parent directories as smaller reports do.
  if(!(await lstat(file)).isFile())throw Error('Native replay needs a nonempty regular file');
  const path=await realpath(file);
  const {register,blocks,verify}=reportFiles(signal);
  await register(path,maxStreamBytes);
  async function* events(){
    const partition=randomUUID();
    let pending=Buffer.alloc(0),header:Buffer|undefined,line=0,complete=false;
    const molotov={gauge:new MolotovGauge(),line:0};
    function* decode(chunk:Buffer):Iterable<SampleEvent>{
      if(format==='locust-requests'){
        yield* locustEvents(chunk,id,ref,partition,line);
        for(let at=chunk.indexOf(10);at>=0;at=chunk.indexOf(10,at+1))line++;
      }else if(format==='vegeta-json'){
        for(const row of vegetaRows(chunk))yield vegetaObservation(row,id,ref);
      }else if(format==='molotov-json'){
        yield* molotovSamples(chunk,id,ref,molotov);
      }else if(format==='selenium-ldjson'){
        yield* importSelenium(chunk,id,ref,line);
        for(let at=chunk.indexOf(10);at>=0;at=chunk.indexOf(10,at+1))line++;
      }else if(format==='tsung-log'){
        yield* tsungProtocolRecords(chunk,id,ref);
      }else if(format==='testng-tsv'){
        // Only the file's own final marker completes the suite; lend it to earlier blocks.
        const marked=/(^|\n)complete\r?\n$/.test(chunk.subarray(-11).toString('latin1'));
        if(complete)throw Error('Invalid native TestNG report');
        complete=marked;
        if(marked && chunk.length<=10)return;
        yield* importTestng(marked?chunk:Buffer.concat([chunk,Buffer.from('complete\n')]),id,ref);
      }else if(format==='siege-csv'){
        yield* siegeSamples(chunk,id,ref,null);
      }else if(format==='apiritif-ldjson'){
        yield* importApiritif(chunk,id,ref);
      }else if(format==='dotnet-ndjson'){
        yield* importDotnet(chunk,id,ref);
      }else{
        format satisfies 'grinder-log';
        const first=!header;
        header??=Buffer.from(chunk.subarray(0,chunk.indexOf(10)+1));
        yield* grinderSamples(first?chunk:Buffer.concat([header,chunk]),id,ref);
      }
    }
    for await(const {bytes} of blocks([path])){
      pending=Buffer.concat([pending,bytes]);
      const end=pending.lastIndexOf(10)+1;
      if(end){
        yield* decode(pending.subarray(0,end));
        pending=Buffer.from(pending.subarray(end));
      }else if(pending.length>maxShardBytes)throw Error('Native report record exceeds 16 MiB');
    }
    // Readers that require a final newline still see a truncated last record and reject it.
    if(pending.length)yield* decode(pending);
    if(format==='testng-tsv' && !complete)throw Error('Incomplete native TestNG suite');
  }
  // Preflight the whole file before publishing any partial success.
  let count=0;
  for await(const row of events()){
    if(!Number.isFinite(row.timestamp))throw Error('Invalid native report time');
    if(++count%256===0)await tick(undefined,{signal});
  }
  if(!count)throw Error('Native report contains no measurements');
  yield* events();
  await verify();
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

async function collectShards(spool:EventSpool,shards:Shard[],id:string,ref:string|undefined,ctx:LifecycleContext,readCompleted:CompletedReader,scenario:Config,mode?:GatlingGroups,progress?:ImportProgressSink){
  const {signal}=ctx;
  if(mode && !shards.some(s=>s.format==='gatling-text'||s.format==='gatling-binary'))throw Error('gatling-groups requires a Gatling report');
  const aggregates=shards.some(s=>aggregateFormats.includes(s.format));
  if(aggregates && shards.some(s=>!aggregateFormats.includes(s.format)))
    throw Error('Keep aggregate reports separate from individual samples');
  if(aggregates && shards.some(s=>s.offsetMs%1000))
    throw Error('Aggregate clock offsets must be whole seconds');
  spool.spillable=!aggregates;
  const history=aggregates ? replayRows(false) : undefined;
  let runId:string|undefined,seen=0;
  const runners=new Map<string,string>();
  let eventBytes=0;
  // Validate every worker before publishing. Retain the original order at ties.
  for(const {worker,format,data,offsetMs,final} of shards){
    signal.throwIfAborted();
    const reader=nativeReportFormats.find(name=>name===format);
    function adjust(time:number){
      const adjusted=time+offsetMs;
      if(!Number.isFinite(adjusted)||adjusted<0||adjusted>8640000000000000)
        throw Error('Invalid adjusted timestamp for worker '+worker);
      return adjusted;
    }
    const start=spool.count;
    let measured=false;
    async function collect(row:SampleEvent){
      if(++seen>spool.limit)throw Error('Manifest exceeds '+spool.limit.toLocaleString('en-US')+' events');
      if(seen%progressEvery===0){progress?.({phase:'validating',events:seen,done:false});await tick(undefined,{signal});}
      const timestamp=adjust(row.timestamp);
      if(history){
        if(row.timestamp<0 || row.timestamp%1000)throw Error('Replay timestamp must be whole epoch seconds');
        const value=row.row as Config;
        if(value.run_id!==undefined){
          if(typeof value.run_id!=='string'||!value.run_id||(runId && runId!==value.run_id))
            throw Error('Conflicting retained run IDs');
          runId=value.run_id;
        }
        // Keep the recorded population intact. Supply the manifest partition
        // only for sources that did not record their own runner identity.
        value.runner_id??=worker;
        const runner=value.runner_id;
        if(typeof runner!=='string'||!runner||(runners.has(runner)&&runners.get(runner)!==worker))
          throw Error('Aggregate runner identity must belong to one worker');
        runners.set(runner,worker);
        value.timestamp=timestamp/1000;
        if(offsetMs && row.kind==='replay-aggregate'){
          const segments=Array.isArray(value.outcome_segments)?value.outcome_segments:[];
          for(const part of [value,...segments]){
            for(const gauge of part.concurrency_partitions??[])gauge.timestamp_ms=adjust(gauge.timestamp_ms);
          }
        }
        const captured=history.captureRow(value,row.kind==='replay-aggregate'?'kpi':'error');
        if(!captured)return;
        row.row=captured;
        if(row.kind==='replay-aggregate')measured=true;
      }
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
      if(!Buffer.isBuffer(data)){
        // A short label can otherwise keep its entire source string alive.
        // Preserve the original event, including its private criteria metadata.
        eventBytes+=Buffer.byteLength(JSON.stringify(event));
        if(eventBytes>maxStreamEventBytes)throw Error('Streamed manifest events exceed 64 MiB');
        Object.assign(event,structuredClone(event));
      }
      await spool.push(event);
      // Spilled events leave memory, so the in-memory byte budget starts over.
      if(spool.pending===0)eventBytes=0;
    }
    if(!Buffer.isBuffer(data)){
      await readCompleted(format,data,{...ctx,signal,emit:collect});
    }else if(reader){
      for(const row of (await readerPart(reader))(data,id,ref,reader==='gatling-binary'?{gatlingGroups:mode}:undefined))await collect(row);
    }else if(format==='phantom-phout'){
      const scope={scenarioId:id,scenarioRef:ref,executor:'external-results-loader'};
      for(const sample of readPhantomSamples(data))await collect(phantomObservation(sample,scope));
    }else if(isRemoteFormat(format)){
      if(!final)throw Error('Missing final remote report');
      const settings=format==='remote-playwright'?scenario:{};
      for(const event of await remoteEvents(format,data,final,id,ref,settings,signal))await collect(event);
    }else if(format==='locust-workers'){
      for(const event of await readLocustWorkers(data,id,ref,signal))await collect(event);
    }else{
      await readCompleted(format,data,{...ctx,signal,emit:collect});
    }
    if(start===spool.count || (history && !measured))throw Error('Worker report contains no measurements');
  }
  if(history){
    const timed=reconcileUntimed([...history.replayKpis.values()],[]);
    for(const sampleKind of ['transaction','request','step'] as const)summarizeKpiRows(timed,{sampleKind});
    materializeOutcomeRows(timed as unknown as Config[],false);
  }
  const ordered=await spool.finish();
  // A named sample generates a COMBINED rollup. Reject a second source of
  // that same rollup before an earlier worker can appear to have succeeded.
  const rollups=new Map<string,boolean>();
  let second=-1;
  const pass=ordered();
  try{
    for(let next=await pass.next();!next.done;next=await pass.next()){
      const row=next.value;
      if(row.kind!=='observation')continue;
      const current=Math.floor(row.timestamp/1000);
      if(current!==second){rollups.clear();second=current;}
      const key=JSON.stringify([row.sampleKind,row.stepLabel??'']);
      const literal=row.label==='COMBINED';
      if(rollups.has(key)&&rollups.get(key)!==literal)throw Error('Overlapping COMBINED and named samples in worker reports');
      rollups.set(key,literal);
    }
  }finally{await pass.return?.();}
  return ordered;
}

type Config=Record<string,unknown>;
export function createNativeImport(format:NativeReportFormat|RemoteFormat|'manifest-v1'|'locust-workers',config:Config,scenario:Config,readCompleted:CompletedReader,directoryFormat?:string,source:{manifest?:unknown}={}){
  if(directoryFormat!==undefined && !manifestFormats.includes(directoryFormat))
    throw Error('A result directory requires data-format naming one completed report format');
  const mode=gatlingGroups(config,scenario);
  if(mode && format!=='gatling-binary' && format!=='manifest-v1')throw Error('gatling-groups requires a Gatling report');
  const option=(key:string)=>config[key]??scenario[key];
  const file=source.manifest!==undefined?'.':option('data-file');
  const sink=option('importProgress');
  if(sink!==undefined&&typeof sink!=='function')throw Error('importProgress must be a function');
  const progress=sink as ImportProgressSink|undefined;
  if(typeof file!=='string'||!file.trim()||(source.manifest===undefined&&option('data-file-pattern')!==undefined)||
     option('errors-file')!==undefined||option('phantom-full-log')!==undefined||option('tail')===true)
    throw Error(format+' requires one completed data-file without tail, pattern or sidecars');
  const id=config.scenarioId;
  if(typeof id!=='string'||!id)throw Error('Native replay requires a scenario ID');
  const ref=typeof config.scenarioName==='string'?config.scenarioName:undefined;
  const project=String(config.projectDir??process.cwd());
  let spool:EventSpool|undefined,rows:Iterator<SampleEvent>|AsyncIterator<SampleEvent>|undefined,paused=false,pace=0,emitted=0;
  const load=async(ctx:LifecycleContext)=>{
    if(format==='manifest-v1'){
      const limits=spoolLimits();
      spool=new EventSpool(limits.memory,limits.total,project);
      const events=spool;
      let ordered:(()=>Iterator<SampleEvent>|AsyncIterator<SampleEvent>)|undefined;
      try{await readShards(project,file,ctx.signal,manifestFormats,{
        formats:streamFormats,
        consume:async shards=>{ordered=await collectShards(events,shards,id,ref,ctx,readCompleted,scenario,mode,progress);},
      },{directoryFormat,duplicates:option('duplicates'),warning:config.warning as ((message:string)=>void)|undefined,manifest:source.manifest});}
      catch(error){await spool.cleanup();throw error;}
      return ordered!();
    }
    if(isRemoteFormat(format))return remoteSnapshot(format,resolve(project,file),id,ref,scenario,ctx.signal);
    if(format==='locust-workers'){
      const input=await snapshot(resolve(project,file),ctx.signal,workerLimits.maxBytes);
      return (await readLocustWorkers(input,id,ref,ctx.signal)).values();
    }
    const path=resolve(project,file);
    // Line formats above the snapshot bound are read in blocks, twice, with no retained rows.
    if(isLineFormat(format) && (await lstat(path)).size>maxBytes)return largeReport(format,path,id,ref,ctx.signal);
    const data=await snapshot(path,ctx.signal);
    const reader=await readerPart(format);
    const read=()=>reader(data,id,ref,{gatlingGroups:mode});
    // Preflight the same immutable bytes before publishing any partial success.
    // Two passes avoid retaining a second in-memory array of observations.
    let count=0;
    // Line formats have no event cap at any size (see largeReport above).
    const cap=isLineFormat(format)?Infinity:maxEvents;
    for(const row of read()){
      if(!Number.isFinite(row.timestamp)||++count>cap)throw Error('Invalid native report time or excessive sample count');
      if(count%progressEvery===0){progress?.({phase:'validating',events:count,bytes:data.length,done:false});await tick(undefined,{signal:ctx.signal});}
    }
    if(!count)throw Error('Native report contains no measurements');
    progress?.({phase:'validating',events:count,bytes:data.length,done:true});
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
        const next=await rows.next();
        if(next.done){progress?.({phase:'importing',events:emitted,done:true});return true;}
        const event=next.value;
        await ctx.emit(event.executor==='external-results-loader'?event:{...event,executor:'external-results-loader'});
        ctx.signal.throwIfAborted();
        if(++emitted%progressEvery===0)progress?.({phase:'importing',events:emitted,done:false});
      }
      return false;
    },
    async shutdown(){await rows?.return?.();rows=undefined;await spool?.cleanup();spool=undefined;},
  };
}
