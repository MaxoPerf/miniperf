import {existsSync,globSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {CliArgumentError} from '../arguments.js';
import type {Problem} from './validate.js';
import {miniperf} from '../command.js';

export interface CiSelection { selected: string[]; skipped: {file:string; reason:string}[]; fullRun: boolean; reason?: string }
export interface CiFileResult { file:string; exitCode:0|1|2|3|4; journeys: {id:string; passed:boolean; quarantined?:string}[]
  /** The results folder of this file's run: it holds the run summary when traffic was possible. */
  results?:string;
  /** Why the run threw. A position is relative to the project folder. */
  refused?:{message:string; file?:string; line?:number; column?:number} }
export interface CiResult { exitCode:0|1|2|3|4; selection: CiSelection; perFile: CiFileResult[] }
type Code=CiFileResult['exitCode'];

const ignored=/(^|\/)(\.miniperf|node_modules|\.git)(\/|$)|\.lock\.ya?ml$/;
const posix=(path:string)=>path.split(sep).join('/');

async function discover(root:string,tests:string){
  const {projectKind}=await import('./dispatch.js');
  const files:string[]=[],workloads:CiSelection['skipped']=[];
  for(const file of globSync(tests,{cwd:root}).map(posix).filter(file=>!ignored.test(file)).sort()){
    if(!/\.(?:ya?ml|json)$/i.test(file)||!statSync(resolve(root,file)).isFile())continue;
    const kind=projectKind(readFileSync(resolve(root,file),'utf8'));
    if(kind==='journey')files.push(file);
    else if(kind==='workload')workloads.push({file,reason:'workload file'});
  }
  if(!files.length) throw new CliArgumentError('No MiniPerf project files match --tests '+tests+(workloads.length?
    '. Left out as workload files, which ci does not run: '+workloads.map(row=>row.file).join(', ')+'. Run one with '+miniperf+' run FILE.':''));
  return {files,workloads};
}

function changedPaths(root:string,since:string){
  const git=spawnSync('git',['diff','--name-only','--relative',since+'...HEAD'],{cwd:root,encoding:'utf8'});
  if(git.status!==0) throw Error('Cannot diff against '+since+': '+(git.stderr||'git failed').trim()+' (fetch the base ref, or run without --since)');
  return git.stdout.split('\n').filter(Boolean);
}

/** Which project files could a commit affect? Anything we cannot attribute forces a full run. Git names the changed `paths` when absent. */
export async function selectCiFiles(options:{root:string;tests:string;since?:string},paths?:string[]):Promise<CiSelection>{
  const {root,tests,since}=options;
  const {files,workloads}=await discover(root,tests);
  if(since===undefined) return {selected:files,skipped:workloads,fullRun:true,reason:'no --since given'};
  const changed=(paths??changedPaths(root,since)).filter(path=>!path.startsWith('.miniperf/'));
  const {readProject}=await import('./project.js');
  const {compilationInputs}=await import('./dependencies.js');
  const real=realpathSync(root);
  const owners=new Map<string,Set<string>>();
  const always=new Set<string>();
  const own=(path:string,file:string)=>{if(!owners.has(path))owners.set(path,new Set());owners.get(path)!.add(file);};
  for(const file of files){
    own(file,file);
    own(file.replace(/\.ya?ml$/,'.lock.yaml'),file);
    try{
      const bundle=readProject(resolve(root,file));
      for(const plan of bundle.plans)
        for(const key of compilationInputs(bundle,plan).dependencyTrace.uses.keys())
          own(posix(relative(real,isAbsolute(key)?key:resolve(bundle.root,key))),file);
    }catch{always.add(file);}
  }
  const unattributed=changed.filter(path=>!owners.has(path));
  if(unattributed.length) return {selected:files,skipped:workloads,fullRun:true,reason:'unattributable change: '+unattributed.join(', ')};
  const hit=new Set(always);
  for(const path of changed)for(const file of owners.get(path)!)hit.add(file);
  return {
    selected:files.filter(file=>hit.has(file)),fullRun:false,
    skipped:[...files.filter(file=>!hit.has(file)).map(file=>({file,reason:'no change since '+since+' reaches it'})),...workloads],
  };
}

function exitCodeOf(error:unknown):Code{
  const code=(error as {exitCode?:unknown})?.exitCode;
  if(code===3||code===4) return code;
  // `run --frozen` keeps its published exit 1; only `ci` reports lock drift as 4.
  if(/frozen compilation lock/.test(String((error as {message?:unknown})?.message))) return 4;
  return error instanceof CliArgumentError||String((error as {code?:unknown})?.code).startsWith('ERR_PARSE_ARGS')?2:1;
}

export async function runCi(options:{root:string;tests:string;since?:string;frozen?:boolean;env?:string[];secret?:string[]}):Promise<CiResult>{
  const selection=await selectCiFiles(options);
  const {journeyCommand}=await import('./cli.js');
  const flags=[...options.frozen?['--frozen']:[],...(options.env??[]).flatMap(name=>['--env',name]),...(options.secret??[]).flatMap(name=>['--secret',name])];
  const perFile:CiFileResult[]=[];
  for(const file of selection.selected){
    let exitCode:Code,refused:CiFileResult['refused'];
    // A chosen folder makes the run print `inspect` with its path: the last run may not be the failed one.
    const project=resolve(options.root,file),output=join(dirname(project),'.miniperf','results',randomUUID());
    try{const code=await journeyCommand('run',[project,'--output',output,...flags],{interactive:false});exitCode=code===0?0:exitCodeOf({exitCode:code});}
    catch(error){
      process.stderr.write(`miniperf: ${file}: ${error instanceof Error?error.message:String(error)}\n`);
      exitCode=exitCodeOf(error);
      const problem=(error as {problems?:Problem[]}).problems?.find(found=>found.severity==='error');
      refused={message:error instanceof Error?error.message:String(error),
        ...(problem&&{file:problem.file??basename(file),line:problem.line,column:problem.column})};
    }
    // A run exposes a verdict per project, not per journey, so the file is the test case.
    perFile.push({file,exitCode,journeys:[{id:file,passed:exitCode===0}],results:output,...(refused&&{refused})});
  }
  return {exitCode:Math.max(0,...perFile.map(f=>f.exitCode)) as Code,selection,perFile};
}

export const ciUsage='miniperf ci [--tests GLOB] [--since REF] [--frozen] [--env NAME]... [--secret NAME]...\n    [--format junit,sarif] [--output DIR] [--baseline REF|FILE] [--quarantine FILE] [--no-quarantine]\n  miniperf ci --unquarantine ID --evidence N [--quarantine FILE]\n  Run the project files a change could affect. Exit 0 pass, 1 error, 2 usage, 3 criterion breach, 4 frozen lock drift.\n';

export async function ciCommand(args:string[]):Promise<number>{
  const {values:v,positionals}=parseArgs({args,allowPositionals:true,options:{
    tests:{type:'string'},since:{type:'string'},frozen:{type:'boolean'},env:{type:'string',multiple:true},secret:{type:'string',multiple:true},format:{type:'string'},output:{type:'string'},baseline:{type:'string'},quarantine:{type:'string'},
    'no-quarantine':{type:'boolean'},unquarantine:{type:'string'},evidence:{type:'string'},help:{type:'boolean',short:'h'},
  }});
  if(v.help){process.stdout.write(ciUsage);return 0;}
  if(positionals.length) throw new CliArgumentError('miniperf ci takes no project argument; use --tests GLOB');
  const root=process.cwd();
  const quarantinePath=resolve(root,v.quarantine??'.miniperf/quarantine.json');
  const historyPath=resolve(root,'.miniperf/ci-history.json'),baselinePath=resolve(root,'.miniperf/ci-baseline.json');
  const report=await import('./ci-report.js');
  if(v.unquarantine!==undefined){
    if(v.evidence===undefined||!/^\d+$/.test(v.evidence)) throw new CliArgumentError('--unquarantine requires --evidence N');
    await report.unquarantine(v.unquarantine,Number(v.evidence),historyPath,quarantinePath);
    process.stdout.write(`unquarantined ${v.unquarantine}\n`);
    return 0;
  }
  const formats=(v.format??'').split(',').filter(Boolean);
  for(const format of formats) if(format!=='junit'&&format!=='sarif') throw new CliArgumentError('--format accepts junit and sarif: '+format);
  if(formats.length&&!v.output) throw new CliArgumentError('--format requires --output DIR');
  for(const name of [...v.env??[],...v.secret??[]])
    if(!/^[a-zA-Z_]\w*$/.test(name)||process.env[name]===undefined) throw new CliArgumentError('Missing environment binding: '+name);
  const quarantine=v['no-quarantine']?[]:v.quarantine!==undefined||existsSync(quarantinePath)?report.readQuarantine(quarantinePath):[];
  const baseline=report.readBaseline(v.baseline,root,baselinePath);
  const raw=await runCi({root,tests:v.tests??'**/*.{yml,yaml}',since:v.since,frozen:v.frozen,env:v.env,secret:v.secret});
  const result=report.applyQuarantine(raw,quarantine);
  const {selection}=result;
  process.stdout.write(`ci: ${selection.selected.length} selected, ${selection.skipped.length} skipped${selection.reason?' ('+selection.reason+')':''}\n`);
  for(const skipped of selection.skipped) process.stdout.write(`  skipped ${skipped.file}: ${skipped.reason}\n`);
  for(const file of result.perFile) process.stdout.write(`  ${file.exitCode===0?'pass':file.journeys.some(j=>j.quarantined)?'quarantined':'fail('+file.exitCode+')'} ${file.file}\n`);
  for(const d of report.compareBaseline(result,baseline)) if(d.before!==undefined&&d.before!==d.after) process.stdout.write(`  baseline ${d.testId}: ${d.before} -> ${d.after}\n`);
  if(v.output){
    const out=resolve(root,v.output);
    if(formats.includes('junit')) await report.writeJunit(result,out);
    if(formats.includes('sarif')) await report.writeSarif(result,out);
    await report.writeAnnotations(result,out);
  }
  report.appendHistory(result,historyPath);
  if(result.exitCode===0) report.writeBaseline(result,baselinePath);
  return result.exitCode;
}
