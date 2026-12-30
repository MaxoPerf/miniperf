import {spawn,type ChildProcess} from 'node:child_process';
import {readFileSync,watch} from 'node:fs';
import {missingProject} from '../journey/quick.js';
import {dirname,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {CliArgumentError} from '../arguments.js';
import {noteStopped} from '../usage.js';
import {parseArgs} from '../cli-options.js';

const help=(usage:string)=>{process.stdout.write('Usage: '+usage+'\n');return 0;};
const wantsHelp=(argv:string[])=>argv.length===1&&['--help','-help','-h'].includes(argv[0]);

export async function checkCommand(argv:string[]):Promise<number>{
  const usage='miniperf check [project.yaml] [--json]';
  if(wantsHelp(argv))return help(usage);
  const {values,positionals}=parseArgs({args:argv,allowPositionals:true,options:{json:{type:'boolean'}}});
  if(positionals.length>1)throw new CliArgumentError('Usage: '+usage);
  const file=resolve(positionals[0]??'miniperf.yaml');
  const {diagnoseProject}=await import('./project.js');
  const missing=missingProject(positionals[0]);
  if(missing)throw missing;
  const source=readFileSync(file,'utf8');
  const workload=await workloadCheck(source,file,!!values.json);
  if(workload!==undefined)return workload;
  const list=await requestListCheck(source,file,!!values.json);
  if(list!==undefined)return list;
  const diagnosed=diagnoseProject(source,file);
  const place=(item:(typeof diagnosed)[number]):{line:number;column:number;message:string;file?:string}=>
    item.at??{line:item.range.start.line+1,column:item.range.start.character+1,message:item.message};
  const found=diagnosed.filter(item=>item.severity!==2).map(place),warnings=diagnosed.filter(item=>item.severity===2).map(place);
  // Dataset capacity, as `project_validate` checks it. The LSP does not.
  if(!found.length)try{
    const {parseProject}=await import('../journey/project.js');
    const {prepareDatasets}=await import('../journey/variables.js');
    const bundle=parseProject(source,file);
    prepareDatasets(bundle.project,bundle.root,bundle.plans);
  }catch(error){found.push({line:1,column:1,message:(error as Error).message});}
  // Only a report that holds a warning or a flow position needs the newer shape, so other output stays readable by 1.0.0 consumers.
  const report=warnings.length||found.some(item=>item.file)?{schemaVersion:'1.1.0',diagnostics:[
    ...found.map(item=>({...item,severity:'error'})),...warnings.map(item=>({...item,severity:'warning'}))]}:
    {schemaVersion:'1.0.0',diagnostics:found};
  if(values.json)console.log(JSON.stringify((await import('../schemas/index.js')).published('editor-check',
    {file,valid:!found.length,...report})));
  else{
    if(!found.length)console.log('OK '+file);
    if(found.length||warnings.length){
      const {checkReport}=await import('../terminal/check.js');
      const {detectLook}=await import('../terminal/chart.js');
      process.stdout.write(checkReport(file,source,[...found,...warnings],detectLook(process.stdout),found.length?'problem':'warning'));
    }
  }
  return found.length?1:0;
}

/** A workload file has no journey schema, so it gets the workload lint. Undefined for a journey. */
async function workloadCheck(source:string,file:string,json:boolean):Promise<number|undefined>{
  const {projectKind}=await import('../journey/dispatch.js');
  if(projectKind(source)!=='workload')return;
  const {LineCounter,parseDocument}=await import('yaml');
  const lines=new LineCounter(),doc=parseDocument(source,{lineCounter:lines,prettyErrors:false});
  const {loadConfig}=await import('../config.js');
  const {lintConfig}=await import('../lint.js');
  const {locate}=await import('../journey/validate.js');
  let found:{line:number;column:number;message:string;severity:string}[];
  try{
    found=lintConfig(await loadConfig([file])).problems.map(item=>({...locate(doc,lines,item.path),
      message:item.identifier+' '+item.path.join('.')+': '+item.message,severity:item.severity.toLowerCase()}));
  }catch(error){found=[{line:1,column:1,message:(error as Error).message,severity:'error'}];}
  return reportWorkload(file,found,json,'a workload file. Checked with the workload lint.');
}

type Finding={line:number;column:number;message:string;severity:string};
async function reportWorkload(file:string,found:Finding[],json:boolean,what:string){
  // The linter's own exit code is set only on request, so the findings decide.
  const valid=!found.some(item=>item.severity==='error');
  if(json)console.log(JSON.stringify((await import('../schemas/index.js')).published('editor-check',
    {schemaVersion:found.length?'1.1.0':'1.0.0',file,valid,diagnostics:found})));
  else{
    console.log((valid?'OK ':'')+file+' is '+what);
    for(const item of found)console.log(file+':'+item.line+':'+item.column+' '+item.message);
  }
  return valid?0:1;
}

/** A request list that runs on the MiniPerf engine has no journey schema either: the converted steps are checked. Undefined for any other file. */
async function requestListCheck(source:string,file:string,json:boolean):Promise<number|undefined>{
  const {selectsMiniPerf}=await import('../journey/dispatch.js');
  const {parse}=await import('yaml');
  let root:unknown;
  try{root=parse(source,{maxAliasCount:50,logLevel:'error'});}catch{return;}
  if(!selectsMiniPerf(root))return;
  const found:Finding[]=[];
  try{
    const {projectSource}=await import('../journey/request-list.js');
    const {parseProject}=await import('../journey/project.js');
    parseProject(projectSource(file),file);
  }catch(error){found.push({line:1,column:1,message:(error as Error).message,severity:'error'});}
  return reportWorkload(file,found,json,'a list of requests for the MiniPerf engine. Checked as steps.');
}

export async function watchCommand(argv:string[]):Promise<number>{
  const usage='miniperf watch [check|plan] [project.yaml] [--json] [plan: --scenario NAME --profile NAME'+
    ' --directive TEXT --browsers LIST --executor ENGINE --portable --explain --show-guidance --plain]';
  if(wantsHelp(argv))return help(usage);
  const command=argv[0]==='plan'||argv[0]==='check'?argv[0]:'check';
  // Only offline options: saving a file must never send traffic or spend budget.
  const str={type:'string'} as const,flag={type:'boolean'} as const;
  let parsed;
  try {
    parsed=parseArgs({args:command===argv[0]?argv.slice(1):argv,allowPositionals:true,options:command==='check'?{json:flag}:{
      json:flag,plain:flag,explain:flag,'show-guidance':flag,portable:flag,scenario:str,profile:str,browsers:str,executor:str,
      directive:{...str,multiple:true}}});
  }catch(error){throw new CliArgumentError((error as Error).message+'\nUsage: '+usage);}
  const {values,positionals}=parsed;
  if(positionals.length>1)throw new CliArgumentError('Usage: '+usage);
  const file=resolve(positionals[0]??'miniperf.yaml');
  const json=!!values.json;
  const options=Object.entries(values).flatMap(([name,value])=>(
    [value].flat().map(item=>item===true?'--'+name:'--'+name+'='+item)));
  const args=[fileURLToPath(new URL('../cli.js',import.meta.url)),command,file,...options];
  readFileSync(file);
  let child:ChildProcess|undefined,pending:NodeJS.Timeout|undefined,again=false;
  function run(){
    if(child){again=true;return;}
    if(!json)console.log('--- miniperf '+command+' · '+new Date().toISOString().slice(11,19)+' UTC ---');
    child=spawn(process.execPath,args,{stdio:['ignore','inherit','inherit'],env:{...process.env,MINIPERF_TELEMETRY:'0'}});
    child.on('exit',()=>{child=undefined;if(again){again=false;run();}});
  }
  const watcher=watch(dirname(file),{recursive:true},(_,name)=>{
    const changed=String(name??'');
    if(changed.split(sep).some(part=>part==='node_modules'||part.startsWith('.'))||!/\.(ya?ml|json|md|txt|csv)$/i.test(changed))return;
    clearTimeout(pending);
    pending=setTimeout(run,150);
  });
  run();
  return new Promise<number>((done,failed)=>{
    const stop=()=>{
      noteStopped();clearTimeout(pending);watcher.close();child?.kill();
      process.off('SIGINT',stop);process.off('SIGTERM',stop);
      done(0);
    };
    process.on('SIGINT',stop);process.on('SIGTERM',stop);
    watcher.on('error',error=>{stop();failed(error);});
  });
}

export async function flowCommand(argv:string[]):Promise<number>{
  const usage='miniperf flow extract project.yaml --scenario NAME --steps FROM-TO --name FLOW [--write] [--json]';
  if(wantsHelp(argv)||argv.length===2&&argv[0]==='extract'&&wantsHelp(argv.slice(1)))return help(usage);
  const {values,positionals}=parseArgs({args:argv,allowPositionals:true,options:{
    scenario:{type:'string'},steps:{type:'string'},name:{type:'string'},write:{type:'boolean'},json:{type:'boolean'}}});
  const range=/^([1-9]\d{0,5})(?:-([1-9]\d{0,5}))?$/.exec(values.steps??'');
  if(positionals.length!==2||positionals[0]!=='extract'||!values.scenario||!values.name||!range)
    throw new CliArgumentError('Usage: '+usage);
  const {extractFlow}=await import('./extract.js');
  const change=extractFlow(resolve(positionals[1]),{scenario:values.scenario,name:values.name,
    from:Number(range[1]),to:Number(range[2]??range[1])});
  if(values.write)change.write();
  console.log(values.json?JSON.stringify((await import('../schemas/index.js')).published('editor-flow-extract',{schemaVersion:'1.0.0',written:!!values.write,
    flow:change.flow,content:change.content,project:change.project})):
    (values.write?'Wrote ':'Preview. Add --write to save ')+change.flow+'\n'+change.content);
  return 0;
}
