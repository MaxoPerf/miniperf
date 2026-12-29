import { gatlingGroups } from './classic/gatling-groups.js';
import { GatlingTextLog, type GatlingRequest } from './classic/gatling-log.js';
import { koFailure } from './classic/gatling-generated.js';
import {hostPart,type ReplayReader} from '../builtin-hosts.js';
import {maxShardBytes,streamBlockBytes,type ReportBlock} from './import-shards.js';
import {createNativeImport,detectedReaders,nativeReportFormats,patternManifest,selectFormatVersion,supportsPatternImport} from './import-snapshot.js';
import {functionalReplay} from './functional/replay.js';
import {JtlLabelOrder,jtlDelivery,omittedReplayConnect} from './jtl-label-order.js';
import {JtlConsolidation,jtlReportSecond} from './jtl-consolidation.js';
import { replayGauge } from '../replay-concurrency.js';
import { redactEvidenceText } from '../evidence.js';
import { redactResultText } from '../ldjson.js';
import { K6Results } from './load/k6-results.js';
import { createPhantomReplay } from './phantom-replay.js';
import { createHash, randomUUID } from 'node:crypto';
import { JmeterXmlReader, jmeterFailedExchange, jmeterObservationMetrics, type JmeterSample } from './load/jmeter-xml.js';
import { emitFailedExchange, type CapturedExchange, type ExchangeScope } from './load/failed-exchange.js';
import { isUntimedMarker, readUntimedSidecar } from '../untimed.js';
import { globSync, lstatSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { LifecycleContext, LifecycleInstance, LifecycleModule, SampleEvent } from '@maxoperf/miniperf-sdk';
import { mapping, durationMs } from '../plan.js';
import { inferVersion, validate } from '../schemas/index.js';
import {clip} from '../clip.js';
import {miniperf} from '../command.js';

type Obj = Record<string,unknown>;
export type ReplayEvent = SampleEvent & { evidenceAvailability: 'available'|'unavailable'; [key:string]: unknown };
type Format = 'k6-json'|'k6-csv'|'csv'|'xml'|'ab'|'gatling'|'ldjson';
const MAX_PENDING = 8 * 1024 * 1024;
function numeric(value: string | undefined, field: string, clampNegative = false): number {
  const number=Number(value);
  if (value === undefined || value.trim() === '' || !Number.isFinite(number) || (!clampNegative && number < 0)) throw new Error(`Invalid replay ${field}`);
  return clampNegative ? Math.max(number,0) : number;
}
function gatlingText(value:string) {
  return redactResultText(redactEvidenceText(value)).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
}
function splitCsv(s:string):string[] {
  // Keep contiguous spans intact. Appending a character at a time builds
  // a rope of millions of nodes for a single large response message.
  const fields:string[]=[];
  let value='',quoted=false,start=0;
  for(let i=0;i<s.length;i++){
    if(quoted){
      if(s[i]!=='"')continue;
      if(s[i+1]==='"'){i++;continue;}
      value=s.slice(start,i).replaceAll('""','"');
      quoted=false;
      start=i+1;
    }else if(s[i]==='"' && i===start && !value){
      quoted=true;
      start=i+1;
    }else if(s[i]===','){
      fields.push(value+s.slice(start,i));
      start=i+1;
      value='';
    }
  }
  if(quoted)throw new Error('Incomplete CSV row');
  fields.push((value+s.slice(start)).replace(/\r$/,''));
  return fields;
}
function csvEnd(s:string):number {let quoted=false;for(let i=0;i<s.length;i++){if(s[i]==='"'){if(quoted && s[i+1]==='"')i++;else quoted=!quoted;}else if(s[i]==='\n'&&!quoted)return i;}return -1;}
// Identify original reader events without adding provenance or a synthetic timing to the SDK event.
export function countsUnmeasuredReplayConnect(event: SampleEvent): boolean { return omittedReplayConnect.has(event); }

type ExchangeConsumer = (ctx:LifecycleContext, sample:JmeterSample, exchange:CapturedExchange)=>Promise<void>;
type AssertionConsumer = (event:ReplayEvent,threadName?:string)=>void;
// File and glob are alternate selectors for one input. An execution that
// supplies either replaces the entire scenario selector, including on replay
// paths which validate the main input against a paired error file.
function replayScenario(config:Obj) {
  const scenario=mapping(config.scenario,'scenario');
  if(config['data-file']===undefined && config['data-file-pattern']===undefined) return scenario;
  const copy={...scenario};
  delete copy['data-file'];
  delete copy['data-file-pattern'];
  return copy;
}

export function createReplayReader(config: Obj, externalReplayCriteria = false, onExchange?:ExchangeConsumer, onAssertion?:AssertionConsumer, consolidation?:()=>JtlConsolidation, ordered?:{queue:JtlLabelOrder; includes:(label:string)=>boolean; tail:boolean;release:(ctx:LifecycleContext,final:boolean)=>Promise<void>}) {
  const scenario=replayScenario(config);
  const file=config['data-file']??scenario['data-file']; const pattern=config['data-file-pattern']??scenario['data-file-pattern'];
  if (file!==undefined ? typeof file!=='string' || !file.trim() : typeof pattern!=='string' || !pattern.trim())
    throw new Error('Replay requires data-file or data-file-pattern');
  if(typeof config.scenarioId !== 'string' || !config.scenarioId) throw new Error('Replay requires scenarioId');
  const project=typeof config.projectDir === 'string'?config.projectDir:process.cwd();
  const scenarioId=config.scenarioId, scenarioRef=typeof config.scenarioName==='string'?config.scenarioName:undefined;
  const mode=gatlingGroups(config,scenario);
  let path:string|undefined, identity='', offset=0, pending='', format:Format|undefined, header:string[]|undefined, decoder=new StringDecoder('utf8'), seen=0, lastChange=Date.now(), gatling=new GatlingTextLog(undefined,mode), paused=false, paceMs=0;
  // JMeter's allThreads is a JVM-wide gauge. Labels and thread groups on the
  // same source share it; independently registered files and named engines do not.
  const selectedFormat=config['data-format']??scenario['data-format'];
  if(mode && selectedFormat!==undefined && selectedFormat!=='gatling-text')throw Error('gatling-groups requires a Gatling report');
  const functional=selectedFormat==='functional-ldjson';
  if(selectedFormat!==undefined&&replayReader(selectedFormat)!=='stream')
    throw Error('Unsupported data-format. See '+miniperf+' inspect --formats for supported names.');
  const expected=typeof selectedFormat==='string'&&!functional
    ? detectedReaders[selectedFormat as keyof typeof detectedReaders]:undefined;
  const explicitK6=selectedFormat==='k6-json';
  const k6Format=()=>format==='k6-json' || format==='k6-csv';
  if(functional && (config['errors-file']??scenario['errors-file'])!==undefined)
    throw new Error('Functional replay does not accept a separate errors-file');
  let functionalRows=0;
  const jtlSource=randomUUID();
  let k6=new K6Results();
  let xml:JmeterXmlReader | undefined;
  const capture=config.captureErrorBodies===true;
  const replayCapture=functional && capture && typeof config.artifactsDir==='string'
    ? {directory:config.artifactsDir,files:0,bytes:0} : undefined;
  let needsSidecar = false;
  let countOmittedConnect = false;
  const initialReadSize=1024*1024;
  let readSize=initialReadSize, readBytes=0, readChars=0;
  function endRead() {
    if(readChars>=readSize) readSize=Math.min(readSize*2,8*initialReadSize);
    else if(readChars>0 && readChars<readSize/2) readSize=Math.max(readSize/2,initialReadSize);
    readBytes=0;readChars=0;
  }
  function jsonFormat(first:string):Format {
    let row:unknown;
    try {row=JSON.parse(first);} catch {throw new Error('Invalid replay LDJSON');}
    const type=mapping(row,'replay row').type;
    return type==='Point' || type==='Metric' ? 'k6-json' : 'ldjson';
  }
  // A tail can end with just one point and no newline. Let a complete point
  // start the idle clock, but defer validation and emission to the final read.
  function pendingK6Point() {
    if (!config.tail || (format && format!=='k6-json') || !pending.trimEnd().endsWith('}')) return false;
    try {
      const row=JSON.parse(pending);
      return row.type==='Point' && row.metric==='http_req_duration';
    } catch {return false;}
  }
  const detect=(first:string):Format=> {
    if(explicitK6)return 'k6-json';
    const trimmed=first.trimStart();
    if(trimmed.startsWith('<?xml')||trimmed.startsWith('<testResults'))return 'xml';
    if(first.startsWith('starttime\tseconds\tctime\tdtime\tttime\twait'))return 'ab';
    if(first.startsWith('RUN\t')||first.startsWith('ASSERTION\t'))return 'gatling';
    if(trimmed.startsWith('{'))return jsonFormat(first);
    if(first.startsWith('metric_name,') && ['timestamp','metric_value'].every(k=>splitCsv(first).includes(k)))return 'k6-csv';
    if(/timestamp/i.test(first)&&/elapsed/i.test(first))return 'csv';
    if(/^\d+\.\d{3}\t/.test(first))throw new Error('Phantom phout replay requires explicit data-format: phantom-phout');
    throw new Error('Unsupported replay format');
  };
  const identify=(first:string):Format=>{
    const actual=detect(first);
    if(mode && actual!=='gatling')throw Error('gatling-groups requires a Gatling report');
    if(expected&&expected!==actual)throw Error('Replay input does not match data-format '+selectedFormat);
    return actual;
  };
  const event=(timestamp:number,label:string,elapsed:number|null,outcome:string,extra:Obj={}):ReplayEvent=>({kind:outcome==='unknown'?'replay-unclassified':'observation', timestamp, timestampMs:timestamp,scenarioId, ...(scenarioRef?{scenarioRef}:{}),executor:'external-results-loader',label,sampleKind:'transaction',...(outcome==='unknown'?{outcomeAvailability:'unavailable'}:{outcome}),elapsedMs:elapsed,evidenceAvailability:'unavailable',...extra});
  async function send(ctx:LifecycleContext,e:ReplayEvent,threadName?:string){ if(ctx.signal.aborted)throw ctx.signal.reason??new Error('Replay aborted');
    if(paceMs>0) await new Promise<void>((resolveDelay,reject) => {const timer=setTimeout(()=>{ctx.signal.removeEventListener('abort',cancel);resolveDelay();},paceMs);const cancel=()=>{clearTimeout(timer);reject(ctx.signal.reason??new Error('Replay aborted'));};ctx.signal.addEventListener('abort',cancel,{once:true});if(ctx.signal.aborted)cancel();});
    await ctx.emit(e); seen++;
    if (e.outcome==='failed_assertion') onAssertion?.(e,threadName); }
  async function flushK6(ctx:LifecycleContext,final=false) {
    await k6.flush(async sample=>send(ctx,{...sample,scenarioId,scenarioRef,executor:'external-results-loader',evidenceAvailability:'unavailable'}),final);
  }
  async function sendGatling(row:GatlingRequest,ctx:LifecycleContext) {
    const message = row.message || 'request failed';
    const code = row.groupSummary ? undefined : /\b(?:found|actually)\s+(\d{3})\b/i.exec(message)?.[1];
    const sample = event(row.timestampMs,gatlingText(row.label),row.elapsedMs,row.passed ? 'passed' : koFailure(message).outcome,{
      groups: row.groups.map(gatlingText),
      ...(!row.passed && {
        failureObserved:true, error:{code:code ?? 'N/A',message:gatlingText(message)}, ...(code ? {responseCode:code} : {}),
      }),
    });
    if (externalReplayCriteria && gatling.countOmittedConnect) omittedReplayConnect.add(sample);
    await send(ctx,sample);
  }
  async function processRecord(line:string,ctx:LifecycleContext) {
    if(functional){
      let row:unknown;
      try {row=JSON.parse(line);} catch {throw new Error('Invalid functional replay LDJSON');}
      const identity={scenarioId,scenarioRef,executor:'external-results-loader'};
      for await(const sample of functionalReplay(mapping(row,'functional replay row'),identity,jtlSource,config.functionalMode===true,replayCapture))
        await send(ctx,sample);
      functionalRows++;
      return;
    }
    if(!format) format=identify(line);
    if(format==='k6-json') {
      if((config['errors-file']??scenario['errors-file'])!==undefined)
        throw new Error('k6 JSON replay does not accept a separate errors-file');
      try {
        k6.json(JSON.parse(line),Buffer.byteLength(line));
      } catch(error) {
        // Retain complete measurements before a corrupt record, without logging its contents.
        await flushK6(ctx,true);
        if(error instanceof SyntaxError) throw new Error('Invalid k6 JSON result');
        throw error;
      }
      return;
    }
    if(format==='k6-csv') {
      const fields=splitCsv(line);
      if (!header) header=fields;
      // Correlation can retain tags across blocks. Do not retain the
      // surrounding file data through sliced strings.
      else k6.csv(structuredClone(fields),header,Buffer.byteLength(line));
      return;
    }
    if(format==='csv') {
      const fields=splitCsv(line); if(!header){header=fields.map(v=>v.trim().toLowerCase()); for(const required of ['timestamp','elapsed','label'])if(!header.includes(required))throw new Error(`Missing JTL column ${required}`);
        countOmittedConnect = externalReplayCriteria && !header.includes('connect') &&
          ['timeStamp','elapsed','label','allThreads','Latency','responseCode','responseMessage','success'].every(key => fields.includes(key));
        return;}
      if(fields.length!==header.length)throw new Error('Invalid JTL column count');const r=Object.fromEntries(header.map((h,i)=>[h,fields[i]]));
      const timestamp=numeric(r.timestamp,'timestamp'), elapsed=numeric(r.elapsed,'elapsed',true); const code=r.responsecode??''; const marker=r.success?.toLowerCase(); const failed=marker==='false';
      if(marker !== undefined && marker !== '' && !['true','false'].includes(marker))throw new Error('Invalid JTL success');
      const assertion=failed && !!r.failuremessage; const message=r.failuremessage||r.responsemessage||'unknown error';
      const host=r.hostname?.trim();
      const partition=host ? createHash('sha256').update(jtlSource).update(host).digest('hex') : jtlSource;
      const measured=jmeterObservationMetrics({allThreads:r.allthreads},undefined,partition);
      const gauge=r.hostname!==undefined && !host ? {} : measured;
      const sample = event(timestamp,r.label || '[empty]',elapsed,failed?(assertion?'failed_assertion':'failed_error_code'):(marker==='true'?'passed':'unknown'), {...(externalReplayCriteria && {[replayGauge]:{source:jtlSource,value:measured.concurrency ?? null}}),...gauge,...(failed?{failureObserved:true}:{}), ...(code?{responseCode:code}:{}), ...(failed?{error:{code,message}}:{}), ...(r.bytes?{bytes:numeric(r.bytes,'bytes')}:{}), ...(r.latency?{latencyMs:numeric(r.latency,'latency')}:{}), ...(r.connect?{connectMs:numeric(r.connect,'connect')}:{})});
      const included=!ordered || ordered.includes(r.label);
      const second=included ? consolidation?.().observe(timestamp,elapsed) : undefined;
      if(second!==undefined) {
        Object.assign(sample,{[jtlReportSecond]:second});
        if(!ordered || ordered.tail) sample.consolidationSecond=second;
      }
      if (countOmittedConnect && [r.timestamp,r.elapsed,r.latency,r.allthreads,r.bytes ?? '0'].every(value => /^\d+$/.test(value))) {
        omittedReplayConnect.add(sample);
      }
      if(ordered) {
        Object.assign(sample,{[jtlDelivery]:'raw'});
        if(second!==undefined) await ordered.queue.add(second,sample);
      }
      await send(ctx,sample,r.threadname); return;
    }
    if(format==='ab') {if(!header){header=[];return;} const f=line.split('\t'); if(f.length<6)throw new Error('Invalid AB row');await send(ctx,event(numeric(f[1],'seconds')*1000,'N/A',numeric(f[4],'duration'),'unknown',{connectMs:numeric(f[2],'connect'),latencyMs:numeric(f[5],'latency')}));return;}
    if (format === 'gatling') {
      const row = gatling.read(line);
      if (row) await sendGatling(row,ctx);
      return;
    }
    if(format==='ldjson') {let value:unknown;try{value=JSON.parse(line);}catch{throw new Error('Invalid replay LDJSON');} const row=mapping(value,'replay row'); if(isUntimedMarker(row)) needsSidecar = true; if(row.source_kind!=='kpi' && row.source_kind!=='error')throw new Error('Unsupported replay LDJSON record'); const id=row.source_kind==='kpi'?'scenario-kpi':'scenario-error';const errors=validate(id,inferVersion(id,row),row);if(errors.length)throw new Error(`Invalid replay record: ${errors.join('; ')}`); const ts=typeof row.timestamp==='number'?row.timestamp*1000:Date.parse(String(row.timestamp));if(!Number.isFinite(ts))throw new Error('Invalid replay timestamp'); await send(ctx,{kind:row.source_kind==='kpi'?'replay-aggregate':'replay-error',timestamp:ts,evidenceAvailability:'unavailable',row});}
  }
  // The live reader already limits the buffer before draining it. A manifest
  // can be larger, but each text record still has the old snapshot bound.
  function checkRecord(text:string){
    if(text.length>maxShardBytes/3 && Buffer.byteLength(text)>maxShardBytes)
      throw Error('Manifest replay record exceeds 16 MiB');
  }
  async function drain(ctx:LifecycleContext,final:boolean,finalRead=final) {
    if(!format) {
      pending=pending.trimStart();
      if(!pending) return;
      const nl=pending.indexOf('\n');
      if(nl<0 && !final && !pending.startsWith('<?xml') && !pending.startsWith('<testResults')) return;
      format=functional?'ldjson':identify(nl<0?pending:pending.slice(0,nl));
    }
    if(format==='xml') {
      xml ??= new JmeterXmlReader(capture,true);
      const samples=xml.write(pending,final);pending='';
      // A live tail may stop before the listener closes its root; an import of a finished file should not.
      if(final && !config.tail && xml.incomplete)
        process.emitWarning('Incomplete JMeter XML import: the closing </testResults> tag is missing, so later samples may be lost and criteria cover only the samples read.');
      for (const sample of samples) {
        const failed=!sample.success, assertion=sample.replayFailure!==undefined;
        const exchange=capture ? jmeterFailedExchange(sample) : undefined;
        if (exchange && !exchange.label) exchange.label='N/A';
        await send(ctx,event(sample.timestampMs,sample.label || 'N/A',sample.elapsedMs,failed?(assertion?'failed_assertion':'failed_error_code'):'passed',{
          ...(sample.failedTransactionUrls && {failedTransactionUrls:sample.failedTransactionUrls}),
          ...(sample.failedEmbeddedResources && {failedEmbeddedResources:sample.failedEmbeddedResources}),
          ...(failed && {failureObserved:true,error:{code:sample.code,message:sample.replayFailure ?? sample.message ?? 'unknown error'}}),
          ...(sample.code && {responseCode:sample.code}),...(exchange && {evidenceAvailability:'available'}),
        }),sample.threadName);
        if (exchange) {
          if (onExchange) await onExchange(ctx,sample,exchange);
          else await emitFailedExchange(ctx,{scenarioId,scenarioRef,executor:'external-results-loader'},exchange);
        }
      }
      return;
    }
    while(true) {
      const end=format==='csv'||format==='k6-csv'?csvEnd(pending):pending.indexOf('\n');
      if(end<0)break;
      const record=pending.slice(0,end+1);
      checkRecord(record);
      const line=record.slice(0,-1).replace(/\r$/,'');
      pending=pending.slice(end+1);
      if(line.trim())await processRecord(line,ctx);
      if(ordered && format==='csv') {
        // The native reader limits binary input by a byte hint and tunes its
        // next read from the number of decoded Unicode characters consumed.
        readBytes+=Buffer.byteLength(record);
        readChars+=record.length-(record.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length??0);
        if(readBytes>=readSize && !finalRead) {endRead();await ordered.release(ctx,false);}
      }
    }
    if(final&&pending.trim()){checkRecord(pending);const line=pending.replace(/\r$/,'');pending='';await processRecord(line,ctx);}
    if(final && format==='gatling') for(const row of gatling.finish()) await sendGatling(row,ctx);
    if(k6Format()) await flushK6(ctx,final);
  }
  return {
    get format(){return format;},
    get seen(){return functional ? functionalRows : seen || Number(k6.pendingRequests || pendingK6Point());},
    get lastChange(){return lastChange;},get paused(){return paused;},
    pause(){paused=true;}, resume(){paused=false;lastChange=Date.now();}, setPace(ms:number){if(!Number.isFinite(ms)||ms<0)throw new RangeError('Replay pace must be nonnegative');paceMs=ms;},
    // A worker is one logical byte stream, even across split records.
    async completed(data:Buffer|AsyncIterable<ReportBlock>,ctx:LifecycleContext){
      ctx.signal.throwIfAborted();
      // Live JMeter polling tolerates an unfinished root. A declared
      // complete shard must instead contain the writer's closing tag.
      if(expected==='xml')xml=new JmeterXmlReader(false,false);
      const utf8=new TextDecoder('utf-8',{fatal:true});
      function* chunks(buffer:Buffer){
        for(let pos=0;pos<buffer.length;pos+=streamBlockBytes){
          const end=pos+streamBlockBytes;
          yield {bytes:buffer.subarray(pos,end),final:end>=buffer.length};
        }
      }
      for await(const {bytes,final} of Buffer.isBuffer(data)?chunks(data):data){
        ctx.signal.throwIfAborted();
        pending+=utf8.decode(bytes,{stream:!final});
        await drain(ctx,final);
        checkRecord(pending);
      }
      if(needsSidecar)throw Error('Manifest replay does not support sidecars');
    },
    async poll(ctx:LifecycleContext,final=false,firstChunkOnly=false):Promise<void> {
      if(ctx.signal.aborted)throw ctx.signal.reason??new Error('Replay aborted');
      if(paused)return;
      if(!path){
        if(typeof file==='string') path=resolve(project,file);
        else {
          const latest=globSync(resolve(project,pattern as string)).sort().at(-1);
          if(latest){
            const side=config['errors-file']??scenario['errors-file'];
            if(typeof side==='string' && resolve(project,side)===latest)
              throw new Error('errors-file must differ from data-file');
            try {
              if((await stat(latest)).size>0) path=latest;
            } catch(error) {
              if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
            }
          }
        }
      }
      if(!path){if(final)throw new Error('Replay input pattern matched no nonempty file');return;}
      let st;try{st=await stat(path);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT'&&!final)return;throw e;}
      if(!st.isFile())throw new Error('Replay input must be a file');
      const id=`${st.dev}:${st.ino}`;
      if(identity && (identity!==id||st.size<offset)){
        if((format==='gatling' && mode==='transactions') || format==='k6-json' || explicitK6 || (!format && pending.startsWith('{'))) {
          pending+=decoder.end();
          await drain(ctx,true);
        } else if(format==='k6-csv') await flushK6(ctx,true);
        if(k6Format()) k6=new K6Results();
        offset=0;pending='';format=undefined;xml=undefined;header=undefined;countOmittedConnect=false;gatling=new GatlingTextLog(undefined,mode);decoder=new StringDecoder('utf8');
      }
      identity=id;
      if(st.size>offset){lastChange=Date.now(); const handle=await open(path,'r');try {const buffer=Buffer.alloc(65536);while(offset<st.size){if(ctx.signal.aborted)throw ctx.signal.reason??new Error('Replay aborted');const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,st.size-offset),offset);if(!bytesRead)break;offset+=bytesRead;pending+=decoder.write(buffer.subarray(0,bytesRead));if(Buffer.byteLength(pending)>MAX_PENDING)throw new Error('Replay buffer limit exceeded');await drain(ctx,false,final);if(firstChunkOnly)break;}}finally{await handle.close();}}
      if(ordered && format==='csv') endRead();
      if (final) {
        pending+=decoder.end();
        await drain(ctx,true);
        if (!seen && (format==='k6-json' || explicitK6)) throw new Error('No k6 http_req_duration points in JSON replay');
        if (needsSidecar) {
          for (const row of await readUntimedSidecar(path)) {
            await send(ctx,{kind:'replay-untimed',timestamp:row.timestamp*1000,evidenceAvailability:'unavailable',row});
          }
          needsSidecar = false;
        }
      }
    },
  };
}
// Two XML listeners can retain the same sampler with different save settings. Reconcile
// occurrences by native identity and keep one recorded projection without mixing bodies.
type Choice={data:CapturedExchange; rank:number; bytes:number; order:number};
class PairedJmeterEvidence {
  private entries=new Map<string,{main:number; side:number; choices:Choice[]}>();
  private bytes=0;
  private count=0;
  add(source:'main'|'side',sample:JmeterSample,data:CapturedExchange) {
    const key=createHash('sha256').update(JSON.stringify([sample.threadName,sample.timestampMs,sample.elapsedMs,sample.label,
      sample.code])).digest('hex');
    const entry=this.entries.get(key) ?? {main:0,side:0,choices:[]};
    const index=entry[source]++, old=entry.choices[index];
    if (old && ((old.data.method && data.method && old.data.method!==data.method) ||
        (old.data.url && data.url && old.data.url!==data.url) ||
        (old.data.requestBody!==null && data.requestBody!==null && old.data.requestBody!==data.requestBody) ||
        (old.data.responseBody!==null && data.responseBody!==null && old.data.responseBody!==data.responseBody))) {
      throw new Error('Conflicting JMeter exchange in paired XML');
    }
    // Prefer a complete pair, then a response payload, then additional request/response metadata.
    const retainedBodies=Number(data.requestBody!==null)+Number(data.responseBody!==null);
    const rank=retainedBodies*16+Number(data.responseBody!==null)*8+Number(!!data.method)+Number(!!data.url)+
      Number(Object.keys(data.requestHeaders).length>0)+Number(Object.keys(data.responseHeaders).length>0);
    if (old && (old.rank>rank || (old.rank===rank && source==='main'))) return;
    const bytes=Buffer.byteLength(JSON.stringify(data));
    if (this.bytes+bytes-(old?.bytes ?? 0)>64*1024*1024 || (!old && this.count>=100000)) throw new Error('Replay paired XML evidence capacity exceeded');
    this.bytes+=bytes-(old?.bytes ?? 0);
    entry.choices[index]={data,rank,bytes,order:old?.order ?? this.count++};
    this.entries.set(key,entry);
  }
  async flush(ctx:LifecycleContext,scope:ExchangeScope) {
    const choices=[...this.entries.values()].flatMap(entry=>entry.choices);
    choices.sort((a,b)=>a.data.timestamp-b.data.timestamp || a.order-b.order);
    this.entries.clear();this.bytes=0;this.count=0;
    for (const choice of choices) {ctx.signal.throwIfAborted();await emitFailedExchange(ctx,scope,choice.data);}
  }
}
function sideError(event:SampleEvent) {
  const error=mapping(event.error,'sidecar error'), timestamp=Math.floor(event.timestamp/1000), label=redactEvidenceText(String(event.label??'')), code=String(error.code??''),message=String(error.message??'');
  const row={schema_version:1,source_kind:'error',aggregation:'1s',timestamp,scenario_id:String(event.scenarioId),scenario_ref:redactEvidenceText(String(event.scenarioRef??event.scenarioId)),executor:String(event.executor),label,responseCode:code,responseMessage:message,errorType:event.outcome==='failed_assertion'?'assertion':'unknown',sample_count:1};
  const key=JSON.stringify([timestamp,row.scenario_id,row.scenario_ref,row.executor,label,code,message,row.errorType]);
  return {key,row};
}

const pluginOutcomes=['passed','failed_assertion','failed_error_code'];
const pluginNumbers=['bytes','latencyMs','connectMs','concurrency'];
// A plugin supplies measurements. The host owns identity and copies only known, redacted fields.
function pluginObservation(row:SampleEvent,scope:ExchangeScope):SampleEvent {
  const {timestamp,label,elapsedMs,outcome}=row;
  const sampleKind=row.sampleKind??'transaction';
  const count=(value:unknown)=>typeof value==='number' && Number.isFinite(value) && value>=0;
  if(row.kind!=='observation' || !Number.isFinite(timestamp) || timestamp<0 || timestamp>8640000000000000 ||
     typeof label!=='string' || !label || label.length>8192 || !(elapsedMs===null || count(elapsedMs)) ||
     typeof outcome!=='string' || !pluginOutcomes.includes(outcome) ||
     !['transaction','request','step'].includes(String(sampleKind)) ||
     pluginNumbers.some(key=>row[key]!==undefined && !count(row[key])))
    throw Error('Reader plugin emitted an invalid observation');
  const failure=row.error as {code?:unknown; message?:unknown}|undefined;
  return {kind:'observation',timestamp,timestampMs:timestamp,...scope,label:redactEvidenceText(label),sampleKind:String(sampleKind),
    outcome,elapsedMs,evidenceAvailability:'unavailable',
    ...Object.fromEntries(pluginNumbers.filter(key=>row[key]!==undefined).map(key=>[key,row[key]])),
    ...(typeof row.responseCode==='string' && {responseCode:redactEvidenceText(clip(row.responseCode,128))}),
    ...(failure && {error:{code:redactEvidenceText(clip(String(failure.code??''),128)),
      message:redactEvidenceText(clip(String(failure.message??''),8192))}})};
}

async function createPluginReader(id:string,settings:Obj,file:unknown,scope:ExchangeScope,context:LifecycleContext):Promise<LifecycleInstance> {
  const factory=(settings.readers as ReadonlyMap<string,LifecycleModule>|undefined)?.get(id);
  if(!factory)throw Error(`No reader registered for "${id}"`);
  if(typeof file!=='string'||!file.trim())throw Error('Reader plugins require data-file');
  const path=resolve(String(settings.projectDir??process.cwd()),file);
  if(!lstatSync(path,{throwIfNoEntry:false})?.isFile())throw Error('Reader plugins require a regular data-file, not a link');
  const modules=(settings.readerModules??{}) as Obj;
  let count=0;
  const config=modules[id]===undefined?{}:mapping(modules[id],id);
  const instance=await factory.create({...config,'data-file':path},context);
  const host=(inner:LifecycleContext):LifecycleContext=>({...inner,async emit(event){
    await inner.emit(pluginObservation(event,scope));count++;
  }});
  return {
    prepare:async ctx=>instance.prepare?.(host(ctx)),
    startup:async ctx=>instance.startup?.(host(ctx)),
    async check(ctx){
      const done=await instance.check(host(ctx));
      if(done && !count)throw Error('Reader plugin produced no measurements');
      return done;
    },
    shutdown:async ctx=>instance.shutdown?.(host(ctx)),
    postProcess:async ctx=>instance.postProcess?.(host(ctx)),
  };
}

/** How a built-in format is read, from its entry. A native report format answers with its own reader. */
const replayReader=(format:unknown)=>typeof format==='string'?hostPart<ReplayReader|Promise<unknown>|undefined>('readers',format):undefined;

export const replayExecutors: Record<string,LifecycleModule> = {
  'external-results-loader': {create(config,context) {
    const settings=mapping(config,'replay execution'), scenario=replayScenario(settings);
    const errorFile=settings['errors-file']??scenario['errors-file'];if(errorFile!==undefined && (typeof errorFile!=='string'||!errorFile))throw new Error('errors-file must be a nonempty path');
    const mainFile=settings['data-file']??scenario['data-file'];if(typeof errorFile==='string' && typeof mainFile==='string' && resolve(String(settings.projectDir??process.cwd()),errorFile)===resolve(String(settings.projectDir??process.cwd()),mainFile))throw new Error('errors-file must differ from data-file');
    const scope={scenarioId:String(settings.scenarioId),scenarioRef:typeof settings.scenarioName==='string' ? settings.scenarioName : undefined,executor:'external-results-loader'};
    const mode=gatlingGroups(settings,scenario);
    const format=settings['data-format']??scenario['data-format'],kind=replayReader(format);
    if(mode && kind==='phantom')throw Error('gatling-groups requires a Gatling report');
    if (kind === 'phantom') return createPhantomReplay(settings,scenario,scope);
    selectFormatVersion(format,settings['data-format-version']??scenario['data-format-version']);
    const pattern=settings['data-file-pattern']??scenario['data-file-pattern'];
    // A completed report format with a pattern imports every matching file, in name order, as separate workers.
    if(mainFile===undefined&&typeof pattern==='string'&&settings.tail!==true&&errorFile===undefined&&supportsPatternImport(format)){
      const manifest=patternManifest(String(settings.projectDir??process.cwd()),pattern,format as string);
      return createNativeImport('manifest-v1',settings,scenario,(name,data,ctx)=>
        createReplayReader({scenarioId:scope.scenarioId,scenarioName:scope.scenarioRef,scenario:{},'data-file':'.','data-format':name,
          ...(name==='gatling-text' && {'gatling-groups':mode}),functionalMode:settings.functionalMode===true},true).completed(data,ctx),undefined,{manifest});
    }
    const directory=typeof mainFile==='string' &&
      !!lstatSync(resolve(String(settings.projectDir??process.cwd()),mainFile),{throwIfNoEntry:false})?.isDirectory();
    if(typeof format==='string' && format.includes(':')){
      if(directory||settings.tail===true||errorFile!==undefined)throw Error('Reader plugins import one completed data-file without tail or sidecars');
      return createPluginReader(format,settings,mainFile,scope,context);
    }
    const native=directory||kind==='completed'?
      (directory?'manifest-v1':format as 'manifest-v1'):nativeReportFormats.find(name=>name===format);
    if(directory && format===undefined)throw Error('A result directory requires data-format naming one completed report format');
    if(native)return createNativeImport(native,settings,scenario,(name,data,ctx)=>
      createReplayReader({scenarioId:scope.scenarioId,scenarioName:scope.scenarioRef,scenario:{},'data-file':mainFile,'data-format':name,
        ...(name==='gatling-text' && {'gatling-groups':mode}),
        functionalMode:settings.functionalMode===true},true).completed(data,ctx),directory?String(format):undefined);
    const paired=new PairedJmeterEvidence();
    const record=(source:'main'|'side'):ExchangeConsumer=>async(ctx,sample,data)=>{
      const other=source==='main' ? side : reader;
      if (!other || (other.format && other.format!=='xml')) await emitFailedExchange(ctx,scope,data);
      else paired.add(source,sample,data);
    };
    const counts=new Map<string,{main:number; side:number; group?:Record<string,unknown>}>();
    const assertions=(source:'main'|'side'):AssertionConsumer=>(event,threadName)=>{
      const peer=source==='main' ? side : reader;
      if (!peer || (peer.format && peer.format!=='xml' && peer.format!=='csv')) return;
      const error=mapping(event.error,'assertion error');
      // Keep native occurrence identity at millisecond precision, before per-second error aggregation.
      const id=createHash('sha256').update(JSON.stringify([threadName,event.timestamp,event.elapsedMs,event.label,error.code,error.message])).digest('hex');
      let count=counts.get(id);
      if (!count) {
        if (counts.size>=100000) throw new Error('Replay paired assertion identity capacity exceeded');
        counts.set(id,count={main:0,side:0});
      }
      count[source]++;
      if (source==='side') count.group=groups.get(sideError(event).key);
    };
    let timing:JtlConsolidation|undefined;
    const ordered=typeof settings.jtlLabelFilter==='function' && !errorFile
      ? {queue:new JtlLabelOrder(),includes:settings.jtlLabelFilter as (label:string)=>boolean,tail:settings.tail===true,release:releaseBatch} : undefined;
    const track=(ordered || settings.tail===true) && !errorFile ? ()=>timing??=new JtlConsolidation(mapping(settings.consolidationSettings,'consolidation settings')) : undefined;
    const reader=createReplayReader(settings,true,record('main'),errorFile ? assertions('main') : undefined,track,ordered);
    const side=typeof errorFile==='string'?createReplayReader({...settings,'gatling-groups':undefined,gatlingGroups:undefined,'data-format':undefined,'data-file':errorFile,'data-file-pattern':undefined,'errors-file':undefined,scenario:{}},false,record('side'),assertions('side')):undefined;
    const groups=new Map<string,Record<string,unknown>>();let groupBytes=0;
    const tail=settings.tail===true, timeout=durationMs(settings['results-timeout']??'1s'), start=Date.now(), wait=durationMs(settings['wait-for-file']??'1s');let finished=false;
    const sideContext=(ctx:LifecycleContext):LifecycleContext=>({...ctx,async emit(event){
      if(side?.format==='k6-json') throw new Error('k6 JSON points cannot serve as an errors-file');
      if(event.kind==='replay-error' || event.kind==='failed-exchange'){await ctx.emit(event);return;}
      if(event.kind==='replay-aggregate')throw new Error('errors-file contains KPI rows');
      if(event.kind==='observation' && event.outcome==='passed')return;
      if(event.kind!=='observation' && event.kind!=='replay-unclassified')throw new Error('Unsupported errors-file event');
      if(event.kind==='replay-unclassified' && event.failureObserved!==true)return;
      const {key,row}=sideError(event);const old=groups.get(key);
      if(old){old.sample_count=Number(old.sample_count)+1;return;}
      const bytes=Buffer.byteLength(JSON.stringify(row));if(groups.size>=100000 || groupBytes+bytes>64*1024*1024)throw new Error('Replay error sidecar capacity exceeded');groupBytes+=bytes;groups.set(key,row);
    }});
    async function releaseBatch(ctx:LifecycleContext,final:boolean):Promise<void> {
      if(!timing) return;
      const cutoff=timing.endBatch(final);
      if(ordered) await ordered.queue.release(timing.releasedBefore,async event=>{
        ctx.signal.throwIfAborted();
        await ctx.emit(event);
      });
      if(cutoff!==undefined && typeof settings.onJtlWatermark==='function') await settings.onJtlWatermark(cutoff);
    }
    async function poll(ctx:LifecycleContext,final=false) {
      // Identify both inputs before buffering failures from a large file alongside a CSV or LDJSON peer.
      if (side && (!reader.format || !side.format)) {
        await reader.poll(ctx,false,true);await side.poll(sideContext(ctx),false,true);
        if ((reader.format && reader.format!=='xml') || (side.format && side.format!=='xml')) await paired.flush(ctx,scope);
      }
      await reader.poll(ctx,final);
      if(reader.format==='csv') await releaseBatch(ctx,final);
      if (side) await side.poll(sideContext(ctx),final);
      if (final) await paired.flush(ctx,scope);
    }
    async function finish(ctx:LifecycleContext) {
      await poll(ctx,true);
      // The main observation already contributes one named error and its COMBINED rollup.
      for (const {main,side,group} of counts.values()) {
        if (group) group.sample_count=Number(group.sample_count)-Math.min(main,side);
      }
      counts.clear();
      for (const row of groups.values()) if (Number(row.sample_count)>0) {
        await ctx.emit({kind:'replay-error',timestamp:Number(row.timestamp)*1000,evidenceAvailability:'unavailable',row});
      }
      groups.clear();finished=true;
    }
    return { pause(){reader.pause();side?.pause();}, resume(){reader.resume();side?.resume();}, setPace(ms:number){reader.setPace(ms);side?.setPace(ms);}, async check(ctx) {if(reader.paused)return false;await poll(ctx);if(!tail){await finish(ctx);if(!reader.format)throw new Error('Replay input is empty');if(!reader.seen)throw new Error('Replay input contains no measurements');return true;}if(!reader.seen&&Date.now()-start>wait)throw new Error('Replay has no observed data before wait-for-file timeout');if(reader.seen&&Date.now()-Math.max(reader.lastChange,side?.lastChange??0)>=timeout){await finish(ctx);return true;}return false;}, async postProcess(ctx){try{if(!finished&&!ctx.signal.aborted)await finish(ctx);}finally{await ordered?.queue.close();}} };
  }},
};
