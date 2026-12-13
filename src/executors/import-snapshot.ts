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
const maxBytes=16*1024*1024;
const maxEvents=100000;

// Keep discoverable names separate from the parser's internal identifiers.
export const detectedReaders=Object.freeze({
  'jmeter-csv':'csv','jmeter-xml':'xml','k6-json':'k6-json','k6-csv':'k6-csv',
  'ab-tsv':'ab','gatling-text':'gatling','miniperf-ldjson':'ldjson',
} as const);
export function replayFormats(){
  return {
    detected:Object.keys(detectedReaders),
    explicit:['functional-ldjson','phantom-phout',...nativeReportFormats],
    snapshots:{formats:[...nativeReportFormats],maxBytes,maxEvents},
  };
}

export function readNativeReport(format:NativeReportFormat,data:Buffer,scenarioId:string,scenarioRef?:string){
  if(!Object.hasOwn(readers,format)||!Buffer.isBuffer(data)||data.length>maxBytes||!scenarioId)
    throw Error('Expected a supported native report of at most 16 MiB and a scenario ID');
  return readers[format](data,scenarioId,scenarioRef);
}

async function snapshot(path:string,signal:AbortSignal){
  signal.throwIfAborted();
  const fd=await open(path,constants.O_RDONLY|constants.O_NONBLOCK|(constants.O_NOFOLLOW??0));
  try{
    const before=await fd.stat();
    if(!before.isFile()||!before.size||before.size>maxBytes)
      throw Error('Native replay needs a nonempty regular file of at most 16 MiB');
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

type Config=Record<string,unknown>;
export function createNativeImport(format:NativeReportFormat,config:Config,scenario:Config){
  const option=(key:string)=>config[key]??scenario[key];
  const file=option('data-file');
  if(typeof file!=='string'||!file.trim()||option('data-file-pattern')!==undefined||
     option('errors-file')!==undefined||option('phantom-full-log')!==undefined||option('tail')===true)
    throw Error(format+' requires one completed data-file without tail, pattern or sidecars');
  const id=config.scenarioId;
  if(typeof id!=='string'||!id)throw Error('Native replay requires a scenario ID');
  const ref=typeof config.scenarioName==='string'?config.scenarioName:undefined;
  const path=resolve(String(config.projectDir??process.cwd()),file);
  let rows:Iterator<SampleEvent>|undefined,paused=false,pace=0;
  return {
    pause(){paused=true;},
    resume(){paused=false;},
    setPace(ms:number){
      if(!Number.isFinite(ms)||ms<0)throw Error('Invalid native replay pace');
      pace=ms;
    },
    async check(ctx:LifecycleContext){
      if(paused)return false;
      if(!rows){
        const data=await snapshot(path,ctx.signal);
        const read=()=>readNativeReport(format,data,id,ref);
        // Preflight the same immutable bytes before publishing any partial success.
        // Two passes avoid retaining a second in-memory array of observations.
        let count=0;
        for(const row of read()){
          if(!Number.isFinite(row.timestamp)||++count>maxEvents)throw Error('Invalid native report time or excessive sample count');
          if(count%256===0)await tick(undefined,{signal:ctx.signal});
        }
        if(!count)throw Error('Native report contains no measurements');
        rows=read()[Symbol.iterator]();
      }
      for(let n=0;n<256&&!paused;n++){
        ctx.signal.throwIfAborted();
        if(pace)await delay(pace,undefined,{signal:ctx.signal});
        if(paused)break;
        const next=rows.next();
        if(next.done)return true;
        await ctx.emit({...next.value,executor:'external-results-loader'});
      }
      return false;
    },
    shutdown(){rows?.return?.();rows=undefined;},
  };
}
