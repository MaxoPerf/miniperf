import { isUntimedMarker, readUntimedSidecar } from '../untimed.js';
import { globSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { LifecycleContext, LifecycleModule, SampleEvent } from '@maxoperf/miniperf-sdk';
import { mapping, durationMs } from '../plan.js';
import { inferVersion, validate } from '../schemas/index.js';

type Obj = Record<string,unknown>;
export type ReplayEvent = SampleEvent & { evidenceAvailability: 'unavailable'; [key:string]: unknown };
type Format = 'csv'|'xml'|'ab'|'gatling'|'ldjson';
const MAX_PENDING = 8 * 1024 * 1024;
function numeric(value: string | undefined, field: string): number {
  if (value === undefined || value.trim() === '' || !Number.isFinite(Number(value)) || Number(value) < 0) throw new Error(`Invalid replay ${field}`);
  return Number(value);
}
function entity(s: string): string {
  return s.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, v:string) => {
    if (v[0] === '#') { const n = v[1].toLowerCase() === 'x' ? parseInt(v.slice(2),16) : parseInt(v.slice(1),10); return String.fromCodePoint(n); }
    return ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"} as Record<string,string>)[v.toLowerCase()];
  });
}
function splitCsv(s:string):string[] {
  const fields:string[]=[]; let value='',quoted=false;
  for(let i=0;i<s.length;i++) { const c=s[i]; if(quoted) {if(c==='"' && s[i+1]==='"'){value+='"';i++;} else if(c==='"') quoted=false; else value+=c;}
    else if(c==='"' && !value) quoted=true; else if(c===','){fields.push(value);value='';} else value+=c; }
  if(quoted) throw new Error('Incomplete CSV row'); fields.push(value.replace(/\r$/, '')); return fields;
}
function csvEnd(s:string):number {let quoted=false;for(let i=0;i<s.length;i++){if(s[i]==='"'){if(quoted && s[i+1]==='"')i++;else quoted=!quoted;}else if(s[i]==='\n'&&!quoted)return i;}return -1;}
function attrs(text:string):Record<string,string> {
  const out:Record<string,string>={}; for(const m of text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]]=entity(m[2]??m[3]); return out;
}
function xmlSample(text:string): {attrs:Record<string,string>; failure:string|null} {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('DTD is not supported in replay XML');
  const tag=/^<(?:httpSample|sample)\b([^>]*)>/i.exec(text); if(!tag) throw new Error('Invalid XML sample');
  const assertion=/<assertionResult\b[^>]*>([\s\S]*?)<\/assertionResult>/gi; let match; let failure:string|null=null;
  while((match=assertion.exec(text))) if (/<(?:failure|error)>\s*true\s*<\/(?:failure|error)>/i.test(match[1])) failure=entity(/<failureMessage[^>]*>([\s\S]*?)<\/failureMessage>/i.exec(match[1])?.[1]??'Assertion failed');
  return {attrs:attrs(tag[1]),failure};
}
// Identify original reader events without adding provenance or a synthetic timing to the SDK event.
const replayedWithoutConnect = new WeakSet<SampleEvent>();
export function countsUnmeasuredReplayConnect(event: SampleEvent): boolean { return replayedWithoutConnect.has(event); }

export function createReplayReader(config: Obj, externalReplayCriteria = false) {
  const scenario=mapping(config.scenario,'scenario');
  const file=config['data-file']??scenario['data-file']; const pattern=config['data-file-pattern']??scenario['data-file-pattern'];
  if (typeof file !== 'string' && typeof pattern !== 'string') throw new Error('Replay requires data-file or data-file-pattern');
  if(typeof config.scenarioId !== 'string' || !config.scenarioId) throw new Error('Replay requires scenarioId');
  const project=typeof config.projectDir === 'string'?config.projectDir:process.cwd();
  const scenarioId=config.scenarioId, scenarioRef=typeof config.scenarioName==='string'?config.scenarioName:undefined;
  let path:string|undefined, identity='', offset=0, pending='', format:Format|undefined, header:string[]|undefined, decoder=new StringDecoder('utf8'), seen=0, lastChange=Date.now(), gatlingLegacy=false, paused=false, paceMs=0;
  let needsSidecar = false;
  let countOmittedConnect = false;
  const identify=(first:string):Format=> { const trimmed=first.trimStart(); if(trimmed.startsWith('<?xml')||trimmed.startsWith('<testResults'))return 'xml'; if(first.startsWith('starttime\tseconds\tctime\tdtime\tttime\twait'))return 'ab'; if(first.startsWith('RUN\t')||first.includes('\tRUN\t'))return 'gatling'; if(trimmed.startsWith('{'))return 'ldjson';if(/timestamp/i.test(first)&&/elapsed/i.test(first))return 'csv'; if(/^\d+\.\d{3}\t/.test(first))throw new Error('PBench replay is unavailable: native column semantics not qualified');throw new Error('Unsupported replay format'); };
  const event=(timestamp:number,label:string,elapsed:number|null,outcome:string,extra:Obj={}):ReplayEvent=>({kind:outcome==='unknown'?'replay-unclassified':'observation', timestamp, timestampMs:timestamp,scenarioId, ...(scenarioRef?{scenarioRef}:{}),executor:'external-results-loader',label,sampleKind:'transaction',...(outcome==='unknown'?{outcomeAvailability:'unavailable'}:{outcome}),elapsedMs:elapsed,evidenceAvailability:'unavailable',...extra});
  async function send(ctx:LifecycleContext,e:ReplayEvent){ if(ctx.signal.aborted)throw ctx.signal.reason??new Error('Replay aborted');
    if(paceMs>0) await new Promise<void>((resolveDelay,reject) => {const timer=setTimeout(()=>{ctx.signal.removeEventListener('abort',cancel);resolveDelay();},paceMs);const cancel=()=>{clearTimeout(timer);reject(ctx.signal.reason??new Error('Replay aborted'));};ctx.signal.addEventListener('abort',cancel,{once:true});if(ctx.signal.aborted)cancel();});
    await ctx.emit(e); seen++; }
  async function processRecord(line:string,ctx:LifecycleContext) {
    if(!format) format=identify(line);
    if(format==='csv') {
      const fields=splitCsv(line); if(!header){header=fields.map(v=>v.trim().toLowerCase()); for(const required of ['timestamp','elapsed','label'])if(!header.includes(required))throw new Error(`Missing JTL column ${required}`);
        countOmittedConnect = externalReplayCriteria && !header.includes('connect') &&
          ['timeStamp','elapsed','label','allThreads','Latency','responseCode','responseMessage','success'].every(key => fields.includes(key));
        return;}
      if(fields.length!==header.length)throw new Error('Invalid JTL column count');const r=Object.fromEntries(header.map((h,i)=>[h,fields[i]]));
      const timestamp=numeric(r.timestamp,'timestamp'), elapsed=numeric(r.elapsed,'elapsed'); const code=r.responsecode??''; const marker=r.success?.toLowerCase(); const failed=marker==='false';
      if(marker !== undefined && marker !== '' && !['true','false'].includes(marker))throw new Error('Invalid JTL success');
      const assertion=failed && !!r.failuremessage; const message=r.failuremessage||r.responsemessage||'unknown error';
      const sample = event(timestamp,r.label,elapsed,failed?(assertion?'failed_assertion':'unknown'):(marker==='true'?'passed':'unknown'), {...(failed?{failureObserved:true}:{}), ...(code?{responseCode:code}:{}), ...(failed?{error:{code,message}}:{}), ...(r.bytes?{bytes:numeric(r.bytes,'bytes')}:{}), ...(r.latency?{latencyMs:numeric(r.latency,'latency')}:{}), ...(r.connect?{connectMs:numeric(r.connect,'connect')}:{})});
      if (countOmittedConnect && [r.timestamp,r.elapsed,r.latency,r.allthreads,r.bytes ?? '0'].every(value => /^\d+$/.test(value))) {
        replayedWithoutConnect.add(sample);
      }
      await send(ctx,sample); return;
    }
    if(format==='ab') {if(!header){header=[];return;} const f=line.split('\t'); if(f.length<6)throw new Error('Invalid AB row');await send(ctx,event(numeric(f[1],'seconds')*1000,'N/A',numeric(f[4],'duration'),'unknown',{connectMs:numeric(f[2],'connect'),latencyMs:numeric(f[5],'latency')}));return;}
    if (format === 'gatling') {
      const fields = line.split('\t');
      if (fields[0] === 'RUN') {
        const version = fields.at(-1) ?? '';
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (!match) throw new Error('Unknown Gatling log version');
        const major = Number(match[1]), minor = Number(match[2]);
        gatlingLegacy = major < 3 || (major === 3 && minor < 4);
        // The text reader recognizes these v3 layouts and includes their requests in avg-ct.
        // Version 3.10 has no layout in the reference reader.
        countOmittedConnect = externalReplayCriteria && /^3\.\d+(?:\.\d+)?$/.test(version) && minor >= 1 && minor !== 10;
        return;
      }
      if (fields[0] !== 'REQUEST') return;
      const request = gatlingLegacy ? fields.slice(2) : fields.slice(1);
      if (request.length < 5) throw new Error('Invalid Gatling request');
      const [group, label, from, to, status, message = 'request failed'] = request;
      if (group) return;
      const start = numeric(from,'start'), end = numeric(to,'end');
      if (end < start) throw new Error('Invalid Gatling request duration');
      const failed = status !== 'OK';
      const code = /\b(?:found|actually)\s+(\d{3})\b/i.exec(message)?.[1];
      const sample = event(end,label,end-start,failed ? 'unknown' : 'passed',failed ? {
        failureObserved:true, error:{code:code ?? 'N/A',message}, ...(code ? {responseCode:code} : {}),
      } : {});
      if (countOmittedConnect && /^\d+$/.test(from) && /^\d+$/.test(to) && (status === 'OK' || status === 'KO')) {
        replayedWithoutConnect.add(sample);
      }
      await send(ctx,sample);
      return;
    }
    if(format==='ldjson') {let value:unknown;try{value=JSON.parse(line);}catch{throw new Error('Invalid replay LDJSON');} const row=mapping(value,'replay row'); if(isUntimedMarker(row)) needsSidecar = true; if(row.source_kind!=='kpi' && row.source_kind!=='error')throw new Error('Unsupported replay LDJSON record'); const id=row.source_kind==='kpi'?'scenario-kpi':'scenario-error';const errors=validate(id,inferVersion(id,row),row);if(errors.length)throw new Error(`Invalid replay record: ${errors.join('; ')}`); const ts=typeof row.timestamp==='number'?row.timestamp*1000:Date.parse(String(row.timestamp));if(!Number.isFinite(ts))throw new Error('Invalid replay timestamp'); await send(ctx,{kind:row.source_kind==='kpi'?'replay-aggregate':'replay-error',timestamp:ts,evidenceAvailability:'unavailable',row});}
  }
  async function drain(ctx:LifecycleContext,final:boolean) {
    if(!format) {const nl=pending.indexOf('\n'); if(nl<0&&!final && !pending.trimStart().startsWith('<?xml')&&!pending.trimStart().startsWith('<testResults'))return; const first=nl<0?pending:pending.slice(0,nl);if(!first.trim())return;format=identify(first);}
    if(format==='xml') {
      if(/<!DOCTYPE|<!ENTITY/i.test(pending))throw new Error('DTD is not supported in replay XML');
      while(true){ const start=pending.search(/<(?:httpSample|sample)\b/i); if(start<0){if(final && /<(?:httpSample|sample)\b/i.test(pending))throw new Error('Incomplete XML'); if(pending.length>MAX_PENDING)throw new Error('Replay buffer limit exceeded');return;}
        const source=pending.slice(start); const tags=/<\/?(?:httpSample|sample)\b[^>]*>/gi; let depth=0, end=-1, tag:RegExpExecArray|null;
        while((tag=tags.exec(source))) {if(tag[0].startsWith('</'))depth--;else if(!tag[0].endsWith('/>'))depth++;if(depth===0){end=tags.lastIndex;break;}}
        if(end<0){pending=source;if(final)throw new Error('Incomplete XML sample');return;}const fragment=source.slice(0,end);pending=source.slice(end);const parsed=xmlSample(fragment);const a=parsed.attrs;const failed=a.s==='false';if(!['true','false'].includes(a.s))throw new Error('Invalid XML sample success'); const code=a.rc??'';const assertion=failed && parsed.failure!==null; await send(ctx,event(numeric(a.ts,'timestamp'),a.lb||'N/A',numeric(a.t,'elapsed'),failed?(assertion?'failed_assertion':'unknown'):'passed',{...(failed?{failureObserved:true}:{}),...(code?{responseCode:code}:{}),...(failed?{error:{code,message:parsed.failure??a.rm??'unknown error'}}:{})})); }
    }
    while(true){const end=format==='csv'?csvEnd(pending):pending.indexOf('\n');if(end<0)break;const line=pending.slice(0,end).replace(/\r$/,'');pending=pending.slice(end+1);if(line.trim())await processRecord(line,ctx);}
    if(final&&pending.trim()){const line=pending.replace(/\r$/,'');pending='';await processRecord(line,ctx);}
  }
  return {
    get seen(){return seen;},get lastChange(){return lastChange;},get paused(){return paused;},
    pause(){paused=true;}, resume(){paused=false;lastChange=Date.now();}, setPace(ms:number){if(!Number.isFinite(ms)||ms<0)throw new RangeError('Replay pace must be nonnegative');paceMs=ms;},
    async poll(ctx:LifecycleContext,final=false):Promise<void> {
      if(ctx.signal.aborted)throw ctx.signal.reason??new Error('Replay aborted');
      if(paused)return;
      if(!path){ if(typeof file==='string')path=resolve(project,file); else {const matches=globSync(resolve(project,pattern as string)).sort();if(matches.length){const latest=matches.at(-1)!;if((await stat(latest)).size>0)path=latest;}} }
      if(!path){if(final)throw new Error('Replay input pattern matched no nonempty file');return;}
      let st;try{st=await stat(path);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT'&&!final)return;throw e;}
      if(!st.isFile())throw new Error('Replay input must be a file');
      const id=`${st.dev}:${st.ino}`;if(identity && (identity!==id||st.size<offset)){offset=0;pending='';format=undefined;header=undefined;countOmittedConnect=false;gatlingLegacy=false;decoder=new StringDecoder('utf8');}identity=id;
      if(st.size>offset){lastChange=Date.now(); const handle=await open(path,'r');try {const buffer=Buffer.alloc(65536);while(offset<st.size){if(ctx.signal.aborted)throw ctx.signal.reason??new Error('Replay aborted');const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,st.size-offset),offset);if(!bytesRead)break;offset+=bytesRead;pending+=decoder.write(buffer.subarray(0,bytesRead));if(Buffer.byteLength(pending)>MAX_PENDING)throw new Error('Replay buffer limit exceeded');await drain(ctx,false);}}finally{await handle.close();}}
      if (final) {
        pending+=decoder.end();
        await drain(ctx,true);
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
export const replayExecutors: Record<string,LifecycleModule> = {
  'external-results-loader': {create(config) {
    const settings=mapping(config,'replay execution'), scenario=mapping(settings.scenario,'scenario'), reader=createReplayReader(settings,true);
    const errorFile=settings['errors-file']??scenario['errors-file'];if(errorFile!==undefined && (typeof errorFile!=='string'||!errorFile))throw new Error('errors-file must be a nonempty path');
    const mainFile=settings['data-file']??scenario['data-file'];if(typeof errorFile==='string' && typeof mainFile==='string' && resolve(String(settings.projectDir??process.cwd()),errorFile)===resolve(String(settings.projectDir??process.cwd()),mainFile))throw new Error('errors-file must differ from data-file');
    const side=typeof errorFile==='string'?createReplayReader({...settings,'data-file':errorFile,'data-file-pattern':undefined,scenario:{}}):undefined;
    const groups=new Map<string,Record<string,unknown>>();let groupBytes=0;
    const tail=settings.tail===true, timeout=durationMs(settings['results-timeout']??'1s'), start=Date.now(), wait=durationMs(settings['wait-for-file']??'1s');let finished=false;
    const sideContext=(ctx:LifecycleContext):LifecycleContext=>({...ctx,async emit(event){
      if(event.kind==='replay-error'){await ctx.emit(event);return;}
      if(event.kind==='replay-aggregate')throw new Error('errors-file contains KPI rows');
      if(event.kind==='observation' && event.outcome==='passed')return;
      if(event.kind!=='observation' && event.kind!=='replay-unclassified')throw new Error('Unsupported errors-file event');
      if(event.kind==='replay-unclassified' && event.failureObserved!==true)return;
      const error=mapping(event.error,'sidecar error'), timestamp=Math.floor(event.timestamp/1000), label=String(event.label??''), code=String(error.code??''),message=String(error.message??'');
      const row={schema_version:1,source_kind:'error',aggregation:'1s',timestamp,scenario_id:String(event.scenarioId),scenario_ref:String(event.scenarioRef??event.scenarioId),executor:String(event.executor),label,responseCode:code,responseMessage:message,errorType:event.outcome==='failed_assertion'?'assertion':'unknown',sample_count:1};
      const key=JSON.stringify([timestamp,row.scenario_id,row.scenario_ref,row.executor,label,code,message,row.errorType]);const old=groups.get(key);
      if(old){old.sample_count=Number(old.sample_count)+1;return;}
      const bytes=Buffer.byteLength(JSON.stringify(row));if(groups.size>=100000 || groupBytes+bytes>64*1024*1024)throw new Error('Replay error sidecar capacity exceeded');groupBytes+=bytes;groups.set(key,row);
    }});
    async function poll(ctx:LifecycleContext,final=false){await reader.poll(ctx,final);if(side)await side.poll(sideContext(ctx),final);}
    async function finish(ctx:LifecycleContext){await poll(ctx,true);for(const row of groups.values())await ctx.emit({kind:'replay-error',timestamp:Number(row.timestamp)*1000,evidenceAvailability:'unavailable',row});groups.clear();finished=true;}
    return { pause(){reader.pause();side?.pause();}, resume(){reader.resume();side?.resume();}, setPace(ms:number){reader.setPace(ms);side?.setPace(ms);}, async check(ctx) {if(reader.paused)return false;await poll(ctx);if(!tail){await finish(ctx);return true;}if(!reader.seen&&Date.now()-start>wait)throw new Error('Replay has no observed data before wait-for-file timeout');if(reader.seen&&Date.now()-Math.max(reader.lastChange,side?.lastChange??0)>=timeout){await finish(ctx);return true;}return false;}, async postProcess(ctx){if(!finished&&!ctx.signal.aborted)await finish(ctx);} };
  }},
};
