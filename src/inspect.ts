import {longOption} from './cli-options.js';
import {createHash,randomUUID} from 'node:crypto';
import {readSavedVerdict,readSourceVerdict,sourceVerdictLines,verdictLines} from './saved-verdict.js';
import type {RunVerdict} from './schemas/run-verdict.js';
import type {InspectionVerdict,StreamHashes} from './schemas/run-verdict.js';
import {rampDuration} from './consolidator-filter.js';
import { redactStoredItem } from './evidence.js';
import { evidenceStream,isScopedEvidence } from './evidence-streams.js';
import { parseScenarioManifest, type ScenarioManifestEntry } from './scenario-manifest.js';
import { isUntimedMarker, parseUntimedSidecar, reconcileUntimed, type UntimedMarker } from './untimed.js';
import { constants } from 'node:fs';
import { lstat, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ResultAggregator, sampleKinds, type HistoricalErrorRow, type SampleKind } from './results.js';
import type { HistoricalKpiRow } from './kpi-rows.js';
import { inferVersion, validate, type ErrorBodyItem } from './schemas/index.js';
import type { RunSummary } from './journey/failures.js';
import { attachTerminal, terminalFilters, type TerminalFilter } from './terminal/index.js';
import { selectScopedEvidence } from './selected-evidence.js';
import { plainActivity, plainScenarios, plainSummary } from './terminal/plain.js';

const MIB = 1024*1024;
const streamLimit = 64*MIB;
// A retained sample can occupy first, last and last_n. The extra MiB covers role fields and JSON punctuation.
const snapshotLimit = 3*64*MIB + MIB;
type Budget = {remaining:number};
async function readBounded(path:string, budget:Budget, observe?:(bytes:Buffer)=>void):Promise<string> {
  const fd = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > budget.remaining) throw new Error('Artifact exceeds the retained stream size limit or is not a regular file');
    budget.remaining -= stat.size;
    const bytes = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const {bytesRead} = await fd.read(bytes,offset,bytes.length-offset,offset);
      if (!bytesRead) throw new Error('Retained artifact changed while reading');
      offset += bytesRead;
    }
    const after = await fd.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new Error('Retained artifact changed while reading');
    observe?.(bytes);
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  } finally { await fd.close(); }
}

type ArtifactSet = {kpi:string; error?:string; sidecar?:string; scenario?:ScenarioManifestEntry};
function artifactSets(names:string[], scenarios?:Map<string,ScenarioManifestEntry>):ArtifactSet[] {
  const files = new Set(names.filter(name=>/^(?:maxoperf-(?:kpis|errors)|miniperf-untimed)(?:\..+)?\.ldjson$/.test(name)));
  const sets:ArtifactSet[] = [];
  function consume(suffix:string,scenario?:ScenarioManifestEntry) {
    const kpi = 'maxoperf-kpis'+suffix, error = 'maxoperf-errors'+suffix, sidecar = 'miniperf-untimed'+suffix;
    if (!files.delete(kpi)) throw new Error(`Missing KPI stream ${kpi}`);
    sets.push({kpi,scenario,...(files.delete(error) && {error}),...(files.delete(sidecar) && {sidecar})});
  }
  const local = [...files].filter(name=>/^maxoperf-kpis(?:\.\d+)?\.ldjson$/.test(name));
  if (local.length > 1) throw new Error('Multiple retained KPI files; this directory may contain multiple runs');
  if (local.length) consume(local[0].slice('maxoperf-kpis'.length));
  else if (scenarios?.size) {
    for (const scenario of scenarios.values()) {
      if (!/^scn-[a-f0-9]{10}$/.test(scenario.scenarioId) ||
          scenario.artifactStem !== String(scenario.executionIndex).padStart(2,'0')+'-'+scenario.scenarioId) {
        throw new Error('Invalid managed scenario manifest identity');
      }
      consume('.'+scenario.artifactStem+'.ldjson',scenario);
    }
  }
  else throw new Error('Expected one local KPI file or a scenario manifest for per-scenario streams');
  if (files.size) throw new Error(`Conflicting or undeclared retained stream: ${files.values().next().value}`);
  return sets;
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
export async function loadInspection(directory:string):Promise<{aggregate:ResultAggregator;evidence:ErrorBodyItem[]; evidenceRetained:boolean;runVerdict:InspectionVerdict;sourceVerdict?:RunVerdict}> {
  const root=resolve(directory), info=await lstat(root);if(!info.isDirectory())throw new Error('Artifact path must be a directory');
  const names = await readdir(root);
  if (names.some(name=>/^maxoperf-scenarios\..+\.json$/.test(name))) throw new Error('Ambiguous retained scenario manifest');
  const entries = names.includes('maxoperf-scenarios.json')
    ? parseScenarioManifest(await readBounded(join(root,'maxoperf-scenarios.json'),{remaining:MIB})) : undefined;
  if (entries?.length === 0) throw new Error('Empty retained scenario manifest');
  const manifest = entries && new Map(entries.map(entry=>[entry.scenarioId,entry]));
  const sets = artifactSets(names,manifest);
  let runId:string|undefined;
  function verifyIdentity(row:Record<string,unknown>, scoped?:ScenarioManifestEntry) {
    if (row.run_id !== undefined) {
      if (typeof row.run_id !== 'string' || !row.run_id || (runId !== undefined && runId !== row.run_id)) throw new Error('Conflicting retained run IDs');
      runId = row.run_id;
    }
    if (!manifest) return;
    const scenario = manifest.get(String(row.scenario_id));
    if (!scenario || (scoped && scoped !== scenario) || row.scenario_ref !== scenario.scenarioRef || row.executor !== scenario.executor) {
      throw new Error('Retained artifact conflicts with scenario manifest');
    }
  }
  const kpiBudget = {remaining:streamLimit}, errorBudget = {remaining:streamLimit}, sideBudget = {remaining:streamLimit};
  const timed:HistoricalKpiRow[] = [], errors:HistoricalErrorRow[] = [];
  const allUntimed:ReturnType<typeof parseUntimedSidecar> = [];
  const kpiKeys = new Set<string>(), errorKeys = new Set<string>();
  const streams:Partial<StreamHashes> = {};
  const singleLocal = sets.length === 1 && !sets[0]!.scenario;
  function readStream(role:keyof StreamHashes,name:string,budget:Budget) {
    return readBounded(join(root,name),budget,singleLocal
      ? bytes=>{ streams[role]=createHash('sha256').update(bytes).digest('hex'); } : undefined);
  }
  for (const set of sets) {
    const kpis = records(await readStream('kpi',set.kpi,kpiBudget),'kpi');
    for (const row of kpis) {
      verifyIdentity(row,set.scenario);
      const key = JSON.stringify([row.runner_id,row.timestamp,row.scenario_id,row.scenario_ref,row.executor,row.label,
        row.sample_kind ?? 'transaction',row.step_label || '',row.outcome || 'all']);
      if (kpiKeys.has(key)) throw new Error('Duplicate retained KPI population');
      kpiKeys.add(key);
    }
    if (kpis.some(isUntimedMarker) && !set.sidecar) throw new Error('Untimed sidecar required for timing-unavailable KPI counts');
    const untimed = set.sidecar ? parseUntimedSidecar(await readStream('untimed',set.sidecar,sideBudget)) : [];
    for (const row of untimed) verifyIdentity(row,set.scenario);
    for (const row of reconcileUntimed(kpis as unknown as (HistoricalKpiRow|UntimedMarker)[],untimed)) timed.push(row);
    for (const row of untimed) allUntimed.push(row);
    if (set.error) for (const row of records(await readStream('error',set.error,errorBudget),'error')) {
      verifyIdentity(row,set.scenario);
      const key = JSON.stringify([row.runner_id,row.timestamp,row.scenario_id,row.scenario_ref,row.executor,row.label,
        row.sample_kind ?? 'transaction',row.step_label ?? '',row.responseCode,row.responseMessage,row.errorType]);
      if (errorKeys.has(key)) throw new Error('Duplicate retained error population');
      errorKeys.add(key);
      errors.push(row as unknown as HistoricalErrorRow);
    }
  }
  const aggregate = new ResultAggregator();
  if (names.includes('effective.json')) {
    const config:unknown=JSON.parse(await readBounded(join(root,'effective.json'),{remaining:streamLimit}));
    if (config && typeof config==='object' && !Array.isArray(config)) aggregate.rampDurationMs=rampDuration(config as Record<string,unknown>);
  }
  aggregate.addHistoricalRows(timed,errors);
  aggregate.addUntimedRows(allUntimed);
  const evidence:ErrorBodyItem[] = [];
  const evidenceFiles = names.flatMap(name => {
    const stream = evidenceStream(name);
    return stream ? [{name,...stream}] : [];
  });
  const historicalStems = new Set(evidenceFiles.filter(file => !file.scoped).map(file => file.stem));
  const evidenceBudget = {remaining:snapshotLimit};
  const slots = new Set<string>();
  const byStem = new Map(entries?.map(entry=>[entry.artifactStem,entry]));
  for (const {name,stem,scoped} of evidenceFiles) {
    if (scoped && !historicalStems.has(stem)) throw new Error('Scoped evidence snapshot has no matching historical stream');
    const scenario = byStem.get(stem);
    if (!scenario && (historicalStems.size > 1 || /^\d+-scn-/.test(stem))) throw new Error('Ambiguous or undeclared retained evidence snapshot');
    const items:unknown = JSON.parse(await readBounded(join(root,name),evidenceBudget));
    if (!Array.isArray(items)) throw new Error('Invalid evidence artifact');
    for (const item of items) {
      const problems = validate('error-body-item',inferVersion('error-body-item',item),item);
      if (problems.length) throw new Error(`Invalid evidence: ${problems.join('; ')}`);
      if (isScopedEvidence(item) !== scoped) throw new Error('Evidence tier conflicts with its snapshot stream');
      verifyIdentity(item,scenario);
      const key = JSON.stringify([item.scenario_id,item.label_id,item.error_key,item.sample_kind ?? 'transaction',item.step_label ?? '',item.role,item.role_index]);
      if (slots.has(key)) throw new Error('Duplicate retained evidence slot');
      slots.add(key);
      evidence.push(redactStoredItem(item));
    }
  }
  const runVerdict = singleLocal
    ? await readSavedVerdict(sets[0]!.kpi,streams,names,name=>readBounded(join(root,name),{remaining:4096}))
    : {status:'unavailable'} as const;
  const sourceVerdict = singleLocal
    ? await readSourceVerdict(sets[0]!.kpi,names,name=>readBounded(join(root,name),{remaining:4096}))
    : undefined;
  return {aggregate,evidence,evidenceRetained:evidenceFiles.length>0,runVerdict,...(sourceVerdict&&{sourceVerdict})};
}
type PolicyRow={scenario:string;path:string;mode:string;modeSource:string;aiFallback:boolean;heal:unknown};
function confine(root:string,rel:string){
  if(!rel||isAbsolute(rel))throw new Error('A workspace-relative path is required');
  const full=resolve(root,rel),back=relative(root,full);
  if(back==='..'||back.startsWith('..'+sep)||isAbsolute(back))throw new Error('Path is outside workspace');
  return full;
}
/** Effective step policy with its override source. Reads the project only; runs nothing. */
export async function policyRows(file:string):Promise<PolicyRow[]> {
  const {planJourney}=await import('./journey/api.js');
  const {explainPolicy}=await import('./journey/twin.js');
  return (planJourney(file,{explain:true,lenient:true}) as any[]).flatMap(plan=>(plan.resolution??[]).map((r:any)=>({
    scenario:String(plan.name??plan.scenario??''),path:String(r.path),...explainPolicy(r)})));
}
const healText=(heal:unknown)=>heal==='forbidden'||heal===undefined?String(heal??'default'):
  Object.entries(heal as object).map(([k,v])=>k+':'+v).join(',');
/** Heal events a run recorded in its `<run>.ai.ldjson` receipts. */
export async function healRows(dir:string):Promise<Record<string,unknown>[]> {
  const out:Record<string,unknown>[]=[];
  for(const name of (await readdir(dir)).filter(n=>n.endsWith('.ai.ldjson')).sort()){
    const handle=await open(join(dir,name),constants.O_RDONLY|constants.O_NOFOLLOW);
    try{
      for(const line of (await handle.readFile('utf8')).split('\n')){
        if(!line)continue;
        let row:any;try{row=JSON.parse(line);}catch{throw new Error('Invalid receipt row in '+name);}
        if(row&&typeof row==='object'&&row.heal)out.push({stepId:row.stepId,scenario:row.scenario,iteration:row.iteration,...row.heal});
      }
    }finally{await handle.close();}
  }
  return out;
}
async function inspectPolicyHeal(kind:'policy'|'heal',args:string[]):Promise<number> {
  const json=args.includes('--json'),rest=args.filter(a=>a!=='--json');
  if(rest.length!==1||rest[0].startsWith('-'))throw new Error('Usage: miniperf inspect '+kind+' <'+(kind==='policy'?'project.yaml':'run-dir')+'> [--json]');
  const rows=kind==='policy'?await policyRows(resolve(rest[0])):await healRows(resolve(rest[0]));
  if(json){process.stdout.write(JSON.stringify(rows)+'\n');return 0;}
  for(const r of rows as any[])process.stdout.write((kind==='policy'
    ?`${r.scenario} / ${r.path}  mode=${r.mode} (${r.modeSource})  ai_fallback=${r.aiFallback}  heal=${healText(r.heal)}`
    :`stepId=${r.stepId}  axis=${r.axis}  attempt=${r.attempt}  confidence=${r.confidence}  from=${JSON.stringify(r.from)}  to=${JSON.stringify(r.to)}  reason=${r.reason}`)+'\n');
  return 0;
}
export {confine as confineToWorkspace};

/** The saved summary of a run, when the folder has one that can be read. */
async function readSummary(directory:string):Promise<RunSummary|undefined> {
  try{
    const value:unknown=JSON.parse(await readBounded(join(directory,'run-summary.json'),{remaining:streamLimit}));
    if(!validate('run-summary','1.0.0',value).length)return value as RunSummary;
  }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;}
  process.stderr.write('The run summary could not be read.\n');
}
/** Writes the whole report or nothing, and replaces a file only when asked to. */
async function writeReport(file:string,content:string,force:boolean) {
  if(!force){
    const {outputExists,publish}=await import('./journey/starter.js');
    try{return await publish(file,content);}
    catch(error){
      if((error as Error).message===outputExists().message)throw new Error(file+' exists. Use --force to replace it.');
      throw error;
    }
  }
  const temporary=file+'.'+randomUUID()+'.tmp';
  try{await writeFile(temporary,content,{flag:'wx',mode:0o600});await rename(temporary,file);}
  finally{await rm(temporary,{force:true});}
}

export async function runInspect(args:string[]):Promise<number> {
  if(args[0]==='policy'||args[0]==='heal')return inspectPolicyHeal(args[0],args.slice(1));
  if(args[0]&&longOption(args[0])==='--formats'){
    const options=args.slice(1).map(longOption);
    if(options.length>1||options.some(arg=>!['--plain','--json'].includes(arg)))
      throw Error('Usage: miniperf inspect --formats [--plain|--json]');
    const {replayFormats}=await import('./executors/import-snapshot.js');
    const formats=replayFormats();
    const plain=options[0]==='--plain'||(!options.length&&process.stdout.isTTY);
    const section=(title:string,names:readonly string[])=>{
      const width=Math.min(88,process.stdout.columns||80);
      const lines=[title];
      for(const name of [...names].sort()){
        const last=lines.length-1;
        if(!last||lines[last].length+name.length+2>width)lines.push('  '+name);
        else lines[last]+=', '+name;
      }
      return lines.join('\n');
    };
    const completed=new Set<string>(formats.snapshots.formats);
    const explicit=formats.explicit.filter(name=>!completed.has(name)&&name!==formats.manifest.format);
    console.log(plain?[
      'external-results-loader · dataFormat',
      'manifest-v1 · up to '+formats.manifest.maxWorkers+' workers · '+formats.manifest.formats.length+' formats\n  Worker input: '+formats.manifest.sources.join(' or ')+' (up to '+formats.manifest.maxParts+' total parts)',
      section('Manifest streams · 4 GiB input · 64 MiB event data · 100,000 events overall',formats.manifest.streaming.formats),
      section('Detected automatically for a single file · also valid in a manifest',formats.detected),
      section('Specify explicitly · also valid in a manifest',explicit),
      section('Completed snapshots · also valid in a manifest · 16 MiB · 100,000 events',formats.snapshots.formats),
      section('Aggregate manifests · whole-second offsets · keep apart from raw samples',formats.manifest.aggregateFormats),
      'Remote journals require one cases.ndjson file and its final report.',
    ].join('\n\n'):JSON.stringify(formats));
    return 0;
  }
  const usage='Usage: miniperf inspect <artifact-dir> [--plain] [--tier=transaction|step|request] [--exclude-failed-transactions] [--filter=all|passed|failed_error_code|failed_assertion] [--show-evidence]\n       miniperf inspect <artifact-dir> --html FILE [--force]\n       miniperf inspect RUN.ai.ldjson [--plain|--json]';
  if(args[0]&&['--help','-help','-h'].includes(args[0])){process.stdout.write(usage+'\n');return 0;}
  const path=args[0];if(!path||path.startsWith('-'))throw new Error(usage);
  if(path.endsWith('.ai.ldjson')){
    const options=args.slice(1).map(longOption);
    if(options.length>1||options.some(arg=>!['--plain','--json'].includes(arg)))throw new Error(usage);
    const {inspectControlReceipts}=await import('./journey/local-report.js');
    const report=inspectControlReceipts(await readBounded(path,{remaining:streamLimit}));
    if(options[0]==='--plain'||(!options.length&&process.stdout.isTTY)){
      const {describeReceipt}=await import('./terminal/report.js');
      console.log(report.receipts.map(describeReceipt).join('\n'));
    }else console.log(JSON.stringify(report));
    return 0;
  }
  let filter:TerminalFilter='all',showEvidence=false,seenFilter=false,plain=false;
  let explicitTier: SampleKind | undefined;
  let html:string|undefined,force=false;
  const names=args.slice(1).map(arg=>longOption(arg).split('=')[0]);
  if(names.includes('--html')&&names.includes('--compare')){
    process.stderr.write('Use --compare or --html, not both.\n');
    return 2;
  }
  for (let i = 1; i < args.length; i++) {
    const arg = longOption(args[i]);
    if (arg === '--tier' || arg.startsWith('--tier=')) {
      if (explicitTier) throw new Error('Duplicate inspect --tier option');
      const value = arg === '--tier' ? args[++i] : arg.slice('--tier='.length);
      explicitTier = sampleKinds.find(kind => kind === value);
      if (!explicitTier) throw new Error('Invalid inspect tier. Choose '+sampleKinds.join(', ')+'.');
      continue;
    }
    if ((arg === '--html' || arg.startsWith('--html=')) && html === undefined) {
      html = arg === '--html' ? args[++i] : arg.slice('--html='.length);
      if (!html || html.startsWith('-')) throw new Error('--html needs a file name');
      continue;
    }
    if(arg==='--force'&&!force){force=true;continue;}
    if(arg==='--plain'&&!plain){plain=true;continue;}
    if(arg==='--show-evidence'&&!showEvidence){showEvidence=true;continue;}
    if(arg==='--exclude-failed-transactions'&&!seenFilter){filter='passed';seenFilter=true;continue;}
    if(arg.startsWith('--filter=')&&!seenFilter){const value=arg.slice(9) as TerminalFilter;if(!terminalFilters.includes(value))throw new Error('Invalid inspect filter');filter=value;seenFilter=true;continue;}
    throw new Error(`Unknown inspect option: ${arg}`);
  }
  if(force&&html===undefined)throw new Error('--force needs --html');
  if(html!==undefined&&(plain||showEvidence||seenFilter||explicitTier))
    throw new Error('--html writes the whole run. Use it with --force only.');
  const saved=await loadInspection(path);
  if(html!==undefined){
    const {renderReport}=await import('./inspect-html.js');
    await writeReport(html,renderReport({folder:basename(resolve(path)),aggregate:saved.aggregate,verdict:saved.runVerdict,
      summary:await readSummary(path)}),force);
    process.stdout.write('Report: '+html+'\n');
    return 0;
  }
  const tier = explicitTier ?? 'transaction';
  const selectedEvidence = () => selectScopedEvidence(saved.aggregate, saved.evidence, tier, filter);
  if(plain){
    process.stdout.write([...verdictLines(saved.runVerdict),...sourceVerdictLines(saved.sourceVerdict),plainSummary(saved.aggregate,filter,tier),
      ...(tier==='transaction'?[plainActivity(saved.aggregate,filter)]:[]),...plainScenarios(saved.aggregate,filter,tier)].join('\n')+'\n');
    if(showEvidence) for(const item of selectedEvidence()) process.stdout.write(JSON.stringify(item)+'\n');
    return 0;
  }
  if(!process.stdin.isTTY||!process.stdout.isTTY){
    const result = {
      schema_version: '1.0.0',
      filter,
      run_verdict:saved.runVerdict,
      ...(explicitTier && {tier}),
      summary: saved.aggregate.snapshot({outcome:filter, sampleKind:tier}),
      evidence_retained: saved.evidenceRetained,
      ...(showEvidence && {evidence:selectedEvidence()}),
    };
    process.stdout.write(JSON.stringify(result)+'\n');
    return 0;
  }
  let exitCode=0;let exit!:()=>void;const finished=new Promise<void>(resolveExit=>{exit=resolveExit;});
  const terminal=attachTerminal({handoff:{results:path},aggregator:saved.aggregate,runVerdict:saved.runVerdict,initialFilter:filter,initialTier:tier,evidence:()=>saved.evidence,evidenceEnabled:showEvidence&&saved.evidenceRetained,evidenceNotice:!showEvidence?'Exchange details hidden; reopen with --show-evidence.':!saved.evidenceRetained?'No captured exchange artifact retained.':undefined,onExit:reason=>{if(reason==='interrupt')exitCode=130;exit();}});
  const interrupt=()=>{exitCode=130;exit();},terminate=()=>{exitCode=143;exit();};process.once('SIGINT',interrupt);process.once('SIGTERM',terminate);
  try{terminal.finish('saved');await finished;return exitCode;}finally{process.off('SIGINT',interrupt);process.off('SIGTERM',terminate);terminal.dispose();}
}
