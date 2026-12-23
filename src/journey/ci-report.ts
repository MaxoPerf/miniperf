import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,isAbsolute,join,posix,relative,resolve,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {XMLBuilder} from 'fast-xml-parser';
import {CliArgumentError} from '../arguments.js';
import {redactEvidenceText} from '../evidence.js';
import {readRunSummary} from '../inspect.js';
import {redactResultText} from '../ldjson.js';
import {measuredText} from './failures.js';
import {safe} from '../terminal/chart.js';
import type {CiFileResult,CiResult} from './ci.js';

export interface QuarantineEntry { id:string; reason:string; since:string }
export interface BaselineDelta { testId:string; before?:'pass'|'fail'; after:'pass'|'fail'; scoreDelta?:number }
export interface CiAnnotation { file:string; line?:number; column?:number; stepId?:string; severity:'error'|'warning'; message:string; evidenceUrl?:string; compiledDiff?:string }
interface HistoryRecord { id:string; outcome:'pass'|'fail'|'unquarantined'; at:string; evidence?:number }

// A run exposes one verdict per project file, so the exit code is the rule: these ids are the whole catalog.
const rules:Record<number,{id:string;text:string}>={
  1:{id:'miniperf/run-error',text:'The project could not run to completion'},
  2:{id:'miniperf/usage-error',text:'The project or its flags are invalid'},
  3:{id:'miniperf/criterion-breach',text:'A pass/fail criterion was breached'},
  4:{id:'miniperf/frozen-drift',text:'The compiled lock is stale or missing under --frozen'},
};
const failureText=(file:CiFileResult)=>`${rules[file.exitCode].text} (${rules[file.exitCode].id.split('/')[1].replace('-',' ')}, exit ${file.exitCode})`;
interface Reason { message:string; file:string; line?:number; column?:number; stepId?:string }
/** What failed, from the run summary of the file or from why it was refused. Never a value from a response. */
async function reasonsOf(file:CiFileResult):Promise<Reason[]> {
  if(file.exitCode===0) return [];
  const {run,runNote}=file.results?await readRunSummary(file.results):{} as Awaited<ReturnType<typeof readRunSummary>>;
  // A summary names files from the project folder; reports name them from the folder of the CI run.
  const inProject=(path:string)=>posix.join(posix.dirname(file.file),path);
  if(!run){
    const refused=file.refused;
    if(!refused||runNote) return [];
    const path=refused.file===undefined?undefined:isAbsolute(refused.file)?relative(process.cwd(),refused.file):inProject(refused.file);
    // Reports are uploaded: no folder names of this machine, and no control characters, which XML does not allow.
    const message=refused.message.replaceAll(process.cwd()+sep,'').split('\n').map(safe).join('\n');
    return [{message:redactEvidenceText(redactResultText(message)),file:path??file.file,
      ...(refused.line!==undefined&&{line:refused.line,column:refused.column})}];
  }
  return [
    ...(run.failures??[]).map(f=>({file:inProject(f.file),line:f.line,stepId:f.path,
      message:f.step+': '+f.reason+(f.subject===undefined||f.subject==='status'?'':' at '+f.subject)+
        (f.expected===undefined?'':' (expected '+JSON.stringify(f.expected)+')')})),
    ...run.criteria.filter(row=>row.status==='failed').map(row=>{
      const actual=measuredText(row);
      return {file:file.file,message:row.rule+(actual==='—'?'':': '+actual)};
    }),
  ];
}
/** One entry per reason; a file without any keeps the text of its exit code. */
const reported=async(file:CiFileResult):Promise<Reason[]>=>{
  const found=await reasonsOf(file);
  return found.length?found:[{file:file.file,message:failureText(file)}];
};
const located=(reason:Reason)=>reason.file+(reason.line===undefined?'':':'+reason.line+(reason.column===undefined?'':':'+reason.column));
const quarantinedOf=(file:CiFileResult)=>file.journeys.find(j=>j.quarantined)?.quarantined;
const outcomeOf=(file:CiFileResult)=>file.exitCode===0?'pass':'fail';
const failed=(result:CiResult)=>result.perFile.filter(f=>f.exitCode!==0);

function write(outDir:string,name:string,body:string){
  mkdirSync(outDir,{recursive:true});
  const path=join(outDir,name);
  writeFileSync(path,body);
  return path;
}

export async function writeJunit(result:CiResult,outDir:string):Promise<string[]>{
  const suites=await Promise.all(result.perFile.map(async file=>{
    const quarantine=quarantinedOf(file);
    const failure=file.exitCode!==0&&quarantine===undefined;
    const testcase:Record<string,unknown>={'@_name':file.file,'@_classname':file.file};
    const reasons=await reasonsOf(file);
    const detail=reasons.map(reason=>located(reason)+' '+reason.message).join('\n');
    if(quarantine!==undefined){testcase.skipped={'@_message':'quarantined'};testcase['system-err']=[`quarantined (${quarantine}): ${failureText(file)}`,detail].filter(Boolean).join('\n');}
    else if(failure) testcase[file.exitCode===3?'failure':'error']=reasons.length
      ?{'@_message':reasons.map(reason=>reason.message).join('; '),'#text':detail}:{'@_message':failureText(file)};
    return {'@_name':file.file,'@_tests':1,'@_failures':failure&&file.exitCode===3?1:0,'@_errors':failure&&file.exitCode!==3?1:0,'@_skipped':quarantine!==undefined?1:0,testcase};
  }));
  const xml=new XMLBuilder({ignoreAttributes:false,format:true,suppressEmptyNode:true}).build({'?xml':{'@_version':'1.0','@_encoding':'UTF-8'},testsuites:{testsuite:suites}});
  return [write(outDir,'ci.junit.xml',xml)];
}

export async function writeSarif(result:CiResult,outDir:string):Promise<string>{
  const used=failed(result);
  const version=(JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')) as {version:string}).version;
  const results=await Promise.all(used.map(async file=>(await reported(file)).map(reason=>({
    ruleId:rules[file.exitCode].id,level:quarantinedOf(file)!==undefined?'note':'error',
    message:{text:reason.message+(quarantinedOf(file)!==undefined?' [quarantined]':'')},
    // A location only for a known line: none is made up.
    ...(reason.line!==undefined&&{locations:[{physicalLocation:{
      artifactLocation:{uri:reason.file.split('/').map(encodeURIComponent).join('/')},
      region:{startLine:reason.line,...(reason.column!==undefined&&{startColumn:reason.column})}}}]}),
  }))));
  const sarif={version:'2.1.0',$schema:'https://json.schemastore.org/sarif-2.1.0.json',runs:[{
    tool:{driver:{name:'miniperf',version,rules:[...new Set(used.map(f=>f.exitCode))].map(code=>({id:rules[code].id,shortDescription:{text:rules[code].text}}))}},
    results:results.flat(),
  }]};
  return write(outDir,'sarif.json',JSON.stringify(sarif,null,2)+'\n');
}

export async function writeAnnotations(result:CiResult,outDir:string):Promise<string>{
  const items:CiAnnotation[]=(await Promise.all(failed(result).map(async file=>(await reported(file)).map(reason=>({
    ...reason,severity:quarantinedOf(file)!==undefined?'warning' as const:'error' as const,
    evidenceUrl:pathToFileURL(resolve(outDir)).href,
  }))))).flat();
  return write(outDir,'annotations.json',JSON.stringify(items,null,2)+'\n');
}

export function compareBaseline(result:CiResult,baseline?:unknown):BaselineDelta[]{
  const before=new Map<string,'pass'|'fail'>();
  const list=(baseline as {results?:unknown})?.results;
  if(Array.isArray(list)) for(const r of list as {id?:unknown;outcome?:unknown}[])
    if(typeof r?.id==='string'&&(r.outcome==='pass'||r.outcome==='fail')) before.set(r.id,r.outcome);
  return result.perFile.map(file=>({testId:file.file,before:before.get(file.file),after:outcomeOf(file)}));
}

export function applyQuarantine(result:CiResult,quarantine:QuarantineEntry[]):CiResult{
  const byId=new Map(quarantine.map(entry=>[entry.id,entry.reason]));
  // Frozen drift (4) is a stale lock, not a flake: it is never quarantinable.
  const perFile=result.perFile.map(file=>{
    const reason=byId.get(file.file);
    return file.exitCode===0||file.exitCode===4||reason===undefined?file:{...file,journeys:file.journeys.map(j=>({...j,quarantined:reason}))};
  });
  const blocking=perFile.filter(f=>quarantinedOf(f)===undefined).map(f=>f.exitCode);
  return {...result,perFile,exitCode:Math.max(0,...blocking) as CiResult['exitCode']};
}

function readJson(path:string,what:string):unknown{
  try{return JSON.parse(readFileSync(path,'utf8'));}
  catch(error){throw new CliArgumentError(`Cannot read ${what} ${path}: ${error instanceof Error?error.message:String(error)}`);}
}

export function readQuarantine(path:string):QuarantineEntry[]{
  const data=readJson(path,'quarantine file');
  if(!Array.isArray(data)||data.some(e=>typeof e?.id!=='string'||typeof e?.reason!=='string'||typeof e?.since!=='string'))
    throw new CliArgumentError(`Quarantine file ${path} must be a list of {id, reason, since}`);
  return data as QuarantineEntry[];
}

const readHistory=(path:string):HistoryRecord[]=>existsSync(path)?readJson(path,'history file') as HistoryRecord[]:[];

export async function unquarantine(id:string,evidenceNeeded:number,historyPath:string,quarantinePath:string):Promise<void>{
  if(!Number.isInteger(evidenceNeeded)||evidenceNeeded<1) throw new CliArgumentError('--evidence must be a positive integer');
  const entries=readQuarantine(quarantinePath);
  if(!entries.some(e=>e.id===id)) throw new CliArgumentError(`${id} is not quarantined in ${quarantinePath}`);
  const history=readHistory(historyPath);
  let green=0;
  for(const record of history.filter(r=>r.id===id&&(r.outcome==='pass'||r.outcome==='fail')).reverse()){if(record.outcome!=='pass')break;green++;}
  if(green<evidenceNeeded) throw new CliArgumentError(`${id} has ${green} consecutive green runs in ${historyPath}; ${evidenceNeeded} required`);
  mkdirSync(dirname(historyPath),{recursive:true});
  writeFileSync(historyPath,JSON.stringify([...history,{id,outcome:'unquarantined',at:new Date().toISOString(),evidence:evidenceNeeded}],null,2)+'\n');
  writeFileSync(quarantinePath,JSON.stringify(entries.filter(e=>e.id!==id),null,2)+'\n');
}

export function appendHistory(result:CiResult,historyPath:string){
  const at=new Date().toISOString();
  mkdirSync(dirname(historyPath),{recursive:true});
  writeFileSync(historyPath,JSON.stringify([...readHistory(historyPath),...result.perFile.map(f=>({id:f.file,outcome:outcomeOf(f),at}))],null,2)+'\n');
}

export function writeBaseline(result:CiResult,baselinePath:string){
  mkdirSync(dirname(baselinePath),{recursive:true});
  writeFileSync(baselinePath,JSON.stringify({results:result.perFile.map(f=>({id:f.file,outcome:outcomeOf(f)}))},null,2)+'\n');
}

/** A git ref names a baseline; it is passed as an argv element only after this shape check. */
export function readBaseline(spec:string|undefined,root:string,defaultPath:string):unknown{
  if(spec===undefined) return existsSync(defaultPath)?readJson(defaultPath,'baseline'):undefined;
  const file=resolve(root,spec);
  if(existsSync(file)) return readJson(file,'baseline');
  if(!/^[A-Za-z0-9_][A-Za-z0-9._\/@~^-]*$/.test(spec)||spec.includes('..')) throw new CliArgumentError('--baseline must be an existing file or a plain git ref: '+spec);
  try{return JSON.parse(execFileSync('git',['show',`${spec}:.miniperf/ci-baseline.json`],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}));}
  catch{return undefined;} // no baseline at that ref yet: comparison is informational, never an error
}
