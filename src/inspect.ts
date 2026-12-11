import { isUntimedMarker, readUntimedSidecar, reconcileUntimed, type UntimedMarker } from './untimed.js';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ResultAggregator, type HistoricalErrorRow } from './results.js';
import type { HistoricalKpiRow } from './kpi-rows.js';
import { inferVersion, validate, type ErrorBodyItem } from './schemas/index.js';
import { attachTerminal, type TerminalFilter } from './terminal/index.js';

const filters: TerminalFilter[]=['all','passed','failed_error_code','failed_assertion'];
const MAX=64*1024*1024;
async function readBounded(path:string):Promise<string> {
  const info=await lstat(path);if(!info.isFile()||info.size>MAX)throw new Error('Artifact must be a regular file no larger than 64 MiB');const bytes=await readFile(path);if(bytes.length>MAX)throw new Error('Artifact exceeds 64 MiB');try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw new Error('Artifact is not valid UTF-8');}
}
function records(text:string,kind:'kpi'|'error'):Record<string,unknown>[] {
  if(text && !text.endsWith('\n'))throw new Error('Artifact has an incomplete final line');
  return text.split('\n').filter(Boolean).map((line,index)=>{
    let value:unknown;try{value=JSON.parse(line);}catch{throw new Error(`Invalid ${kind} JSON at line ${index+1}`);}
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error(`Invalid ${kind} row at line ${index+1}`);
    const id=kind==='kpi'?'scenario-kpi':'scenario-error';const problems=validate(id,inferVersion(id,value),value);
    if(problems.length)throw new Error(`Invalid ${kind} row at line ${index+1}: ${problems.join('; ')}`);
    const row=value as Record<string,unknown>;
    if(row.source_kind!==kind)throw new Error(`Unexpected ${kind} source kind`);
    const timestamp=typeof row.timestamp==='number'?row.timestamp:Date.parse(String(row.timestamp))/1000;
    if(!Number.isSafeInteger(timestamp)||timestamp<0)throw new Error('Artifact timestamp must be whole epoch seconds');
    return {...row,timestamp};
  });
}
/** Read a single retained artifact set without creating or changing files. */
export async function loadInspection(directory:string):Promise<{aggregate:ResultAggregator;evidence:ErrorBodyItem[]; evidenceRetained:boolean}> {
  const root=resolve(directory), info=await lstat(root);if(!info.isDirectory())throw new Error('Artifact path must be a directory');
  const names=await readdir(root);const find=(pattern:RegExp)=>names.filter(name=>pattern.test(name)).sort();
  const untimed=find(/^miniperf-untimed(?:\.\d+)?\.ldjson$/);
  const kpis=find(/^maxoperf-kpis(?:\.\d+)?\.ldjson$/), errors=find(/^maxoperf-errors(?:\.\d+)?\.ldjson$/), evidenceFiles=find(/^maxoperf-error-bodies\.[A-Za-z0-9-]+\.json$/);
  if(kpis.length!==1||errors.length>1||evidenceFiles.length>1||untimed.length>1)throw new Error('Expected exactly one KPI file and at most one error and evidence file; this directory may contain multiple runs');
  const kpiRows=records(await readBounded(join(root,kpis[0])),'kpi');
  const errorRows=errors.length?records(await readBounded(join(root,errors[0])),'error'):[];
  const rows = kpiRows as unknown as (HistoricalKpiRow|UntimedMarker)[];
  const sidecar = rows.some(isUntimedMarker) || untimed.length ? await readUntimedSidecar(join(root,kpis[0])) : [];
  const aggregate = new ResultAggregator();
  aggregate.addHistoricalRows(reconcileUntimed(rows,sidecar),errorRows as unknown as HistoricalErrorRow[]);
  aggregate.addUntimedRows(sidecar);
  let evidence:ErrorBodyItem[]=[];if(evidenceFiles.length){
    let value:unknown;try{value=JSON.parse(await readBounded(join(root,evidenceFiles[0])));}catch{throw new Error('Invalid evidence artifact');}
    if(!Array.isArray(value))throw new Error('Invalid evidence artifact');
    for(const item of value){const problems=validate('error-body-item',inferVersion('error-body-item',item),item);if(problems.length)throw new Error(`Invalid evidence: ${problems.join('; ')}`);}
    evidence=value as ErrorBodyItem[];
  }
  return {aggregate,evidence,evidenceRetained:evidenceFiles.length>0};
}
export async function runInspect(args:string[]):Promise<number> {
  const path=args[0];if(!path||path.startsWith('-'))throw new Error('Usage: miniperf inspect <artifact-dir> [--filter=all|passed|failed_error_code|failed_assertion] [--show-evidence]');
  let filter:TerminalFilter='all',showEvidence=false,seenFilter=false;
  for(const arg of args.slice(1)){
    if(arg==='--show-evidence'&&!showEvidence){showEvidence=true;continue;}
    if(arg.startsWith('--filter=')&&!seenFilter){const value=arg.slice(9) as TerminalFilter;if(!filters.includes(value))throw new Error('Invalid inspect filter');filter=value;seenFilter=true;continue;}
    throw new Error(`Unknown inspect option: ${arg}`);
  }
  const saved=await loadInspection(path);
  if(!process.stdin.isTTY||!process.stdout.isTTY){
    process.stdout.write(JSON.stringify({schema_version:'1.0.0',filter,summary:saved.aggregate.snapshot({outcome:filter}),evidence_retained:saved.evidenceRetained,...(showEvidence?{evidence:saved.evidence}:{})})+'\n');return 0;
  }
  let exitCode=0;let exit!:()=>void;const finished=new Promise<void>(resolveExit=>{exit=resolveExit;});
  const terminal=attachTerminal({aggregator:saved.aggregate,initialFilter:filter,evidence:()=>saved.evidence,evidenceEnabled:showEvidence&&saved.evidenceRetained,evidenceNotice:!showEvidence?'Exchange details hidden; reopen with --show-evidence.':!saved.evidenceRetained?'No captured exchange artifact retained.':undefined,onExit:reason=>{if(reason==='interrupt')exitCode=130;exit();}});
  const interrupt=()=>{exitCode=130;exit();},terminate=()=>{exitCode=143;exit();};process.once('SIGINT',interrupt);process.once('SIGTERM',terminate);
  try{terminal.finish('saved');await finished;return exitCode;}finally{process.off('SIGINT',interrupt);process.off('SIGTERM',terminate);terminal.dispose();}
}
