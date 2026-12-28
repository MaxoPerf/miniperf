import {childSlots} from './control.js';
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,openSync,readSync,realpathSync,statSync} from 'node:fs';
import {isAbsolute,relative,resolve,sep} from 'node:path';
import {fields,stepLocations,type Project,type Journey} from './project.js';
import {authoredInputs} from './authored-inputs.js';
import {toolPins,isPluginFile} from './tool-pins.js';
import {projectBaseURL} from './yaml-keys.js';

export function localFile(root:string,name:string) {
  const base=realpathSync(root);
  const file=resolve(base,name);
  const key=relative(base,file);
  if(!key||isAbsolute(name)||isAbsolute(key)||key==='..'||key.startsWith('..'+sep)||realpathSync(file)!==file)
    throw Error('Expected a project-local dependency');
  return file;
}

/** The regular file inside the project that a relative or absolute name means, else false. */
export function projectFile(root:string,name:string):string|false {
  // An empty file. It holds nothing of the machine.
  if(name==='/dev/null')return name;
  try {
    const file=localFile(root,isAbsolute(name) ? relative(realpathSync(root),realpathSync(name)) : name);
    return statSync(file).isFile()&&file;
  } catch { return false; }
}

function filePin(root:string,name:string) {
  const file=localFile(root,name);
  const key=relative(realpathSync(root),file);
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=fstatSync(fd);
    if(!stat.isFile()) throw Error('Expected regular dependency file');
    const hash=createHash('sha256');
    const block=Buffer.alloc(64*1024);
    let remaining=stat.size;
    while(remaining>0){
      const size=readSync(fd,block,0,Math.min(block.length,remaining),null);
      if(!size) throw Error('Dependency changed during hashing');
      hash.update(block.subarray(0,size));
      remaining-=size;
    }
    const after=fstatSync(fd);
    if(stat.size!==after.size||stat.mtimeMs!==after.mtimeMs) throw Error('Dependency changed during hashing');
    return [key.split(sep).join('/'),hash.digest('hex')] as const;
  } finally {closeSync(fd);}
}

export function uploadFiles(step:Record<string,unknown>) {
  if(step.action!=='upload' && !Object.hasOwn(step,'upload')) return;
  const spec=step.action==='upload'?step:fields(step.upload,'upload');
  const files=spec.files??[spec.file??spec.path];
  if(!Array.isArray(files)||files.some(file=>typeof file!=='string'||!file||file.includes('${')))
    throw Error('Use literal project file names for uploads');
  return files as string[];
}

/** File names in a sentence, such as "upload avatar.png as my picture". */
export const namedFiles=(line:string)=>[...new Set([...line.match(/(?<![\p{L}\p{N}_./:@-])[\p{L}\p{N}_-][\p{L}\p{N}_./-]*\.[a-z]\w{0,11}(?![\p{L}\p{N}_/@-]|\.[\p{L}\p{N}_])/giu)??[],
  ...[...line.matchAll(/(["'`])((?:(?!\1)[^\n\\]){1,200})\1|[\u201c\u201e]([^\n\u201c\u201d\\]{1,200})[\u201c\u201d]/gu)].map(row=>(row[2]??row[3]).trim()).filter(name=>/^[\p{L}\p{N}_][^:]*\.\w{1,12}$/u.test(name))])];
export const unnamedFile='The line has to name the file with its ending. A name with spaces needs quotes, such as "my photo.png"';
function sentenceFiles(step:Record<string,unknown>) {
  const line=typeof step.ai==='string'?step.ai:(step.ai as {instruction?:unknown}|null|undefined)?.instruction;
  return typeof line==='string'&&line.length<=2000?namedFiles(line):[];
}

export function protoFiles(step:Record<string,unknown>):string[]|undefined {
  if(!Object.hasOwn(step,'grpc'))return;
  const proto=(step.grpc as {proto?:unknown}|null)?.proto;
  const files=Array.isArray(proto)?proto:[proto];
  if(!files.length||files.some(file=>typeof file!=='string'||!file||file.includes('${')))
    throw Error('Use literal project file names for grpc proto');
  return files as string[];
}

export function dependencyHashes(bundle:Project,plan:Journey,use?:(key:string,path:string)=>void) {
  const {root,project}=bundle;
  const pins:Record<string,string>=Object.create(null);
  function pin(key:string,value:string){
    if(Object.hasOwn(pins,key)&&pins[key]!==value) throw Error('Dependency identity conflict for '+key);
    pins[key]=value;
  }
  for(const [key,value] of Object.entries(plan.flowHashes)) pin(key,value);
  if(use){
    for(const [path,source] of Object.entries(plan.sources??{}))
      for(const file of source.calls)use(file,path);
    for(const {path,guidance} of plan.resolution)
      for(const item of guidance)if(item.file)use(item.file,path);
    for(const {file,path} of plan.pageUses??[])use(file,path.replace(/\.ai\.compiled\[\d+\]$/,''));
  }
  for(const [key,value] of Object.entries(toolPins(root,project,plan.scenario,plan.steps,use,
    ((project.plugins??[]) as string[]).filter(isPluginFile)))) pin(key,value);
  function uploads(steps:unknown[],parent:string){
    for(const [index,entry] of steps.entries()) {
      const path=parent+'['+index+']';
      const row=fields(entry,'step');
      for(const file of [...uploadFiles(row)??[],...protoFiles(row)??[],...sentenceFiles(row).filter(file=>{try{localFile(root,file);return true;}catch{return false;}})]){
        const pair=filePin(root,file);
        pin(...pair);
        use?.(pair[0],path);
      }
      for(const slot of childSlots(row)) uploads(slot.steps,path+'.'+slot.key);
    }
  }
  uploads(plan.steps,'steps');
  for(const [name,data] of plan.loopFiles??[]) {
    pin(name,data.digest);
    const pair=filePin(root,name);
    pin(...pair);
    use?.(name,'');
    use?.(pair[0],'');
  }
  for(const dataset of Object.values(fields(project.datasets??{},'datasets'))){
    if(!dataset||Array.isArray(dataset)||typeof dataset!=='object') continue;
    const file=fields(dataset,'dataset').file;
    if(typeof file==='string'){
      const pair=filePin(root,file);
      pin(...pair);
      use?.(pair[0],'');
    }
  }
  return Object.fromEntries(Object.entries(pins).sort(([a],[b])=>a<b?-1:a>b?1:0));
}

// Keep the lock fingerprint for the historical iteration default.
export function compilationInputs(bundle:Project,plan:Journey){
  const lifetime=plan.scenario.variablesLifetime??bundle.project.variablesLifetime;
  const variables=lifetime==='virtualUser'?{variablesLifetime:lifetime}:undefined;
  const {global,stepInputs}=authoredInputs(bundle,plan);
  const base=plan.browserDriver?{
    ...variables,browserDriver:plan.browserDriver,browsers:plan.browsers,users:plan.concurrency,iterations:plan.pacing.iterations,
  }:plan.driver?{
    ...variables,driver:plan.driver,users:plan.concurrency,iterations:plan.pacing.iterations,
    ...(plan.controls?.length&&plan.pacing.rampMs?{rampMs:plan.pacing.rampMs}:{}),
    headers:bundle.project.headers,scenarioHeaders:plan.scenario.headers,
  }:variables;
  const dependencies=global?{...base,authored:global}:base;
  // Empty path means scenario-wide. Missing paths (including old snapshot
  // identities) must be treated conservatively by the compiler as well.
  const uses=new Map<string,Set<string>>();
  const pins=dependencyHashes(bundle,plan,(file,path)=>{
    if(!uses.has(file))uses.set(file,new Set());
    uses.get(file)!.add(path);
  });
  const locate=(paths:Set<string>,project:string)=>{
    const result=stepLocations(plan,bundle.file,project,paths);
    return result.length?' Stale steps: '+result.join(', ')+(paths.size>result.length?' …':'')+'.':'';
  };
  return {dependencyHashes:pins,dependencies,stepInputs,dependencyTrace:{uses,locate},written:writtenAddresses(bundle.project,plan)};
}

/** The origins of baseURL and of the URLs the project writes. */
function writtenOrigins(project:Project['project'],steps:unknown[],env:Record<string,string>){
  const found=new Set<string>();
  const add=(value:unknown)=>{
    if(typeof value!=='string')return;
    const url=URL.parse(value.replace(/\$\{env\.(\w+)\}/g,(all,name)=>env[name]??all));
    if(url&&['http:','https:'].includes(url.protocol)&&!url.username&&!url.host.includes('$'))found.add(url.origin);
  };
  const walk=(node:unknown)=>{
    if(!node||typeof node!=='object')return;
    for(const [key,value] of Object.entries(node)){if(key==='url')add(value);walk(value);}
  };
  add(projectBaseURL(project.baseURL));
  walk(steps);
  return [...found].slice(0,16);
}
/** The written requests before a step. The AI may name their addresses and saved values, never a value. */
function writtenRequests(steps:unknown[],line:unknown,env:Record<string,string>){
  const found:{method:string;url:string;saves:string[]}[]=[];
  const walk=(node:unknown):boolean=>{
    if(node===line)return true;
    if(!node||typeof node!=='object')return false;
    const request=(node as {request?:Record<string,unknown>}).request;
    if(typeof request?.url==='string')found.push({method:String(request.method??'GET'),
      url:request.url.replace(/\$\{env\.(\w+)\}/g,(all,name)=>env[name]??all),
      saves:Object.keys({...request.extract as object,...request['extract-jsonpath'] as object})});
    return Object.values(node).some(walk);
  };
  walk(steps);
  return found;
}
/** What the project itself says about addresses: a plain HTTP sentence may use these and no others. */
export function writtenAddresses(project:Project['project'],plan:Journey,env:Record<string,string>={}){
  return plan.executor!=='http'?undefined:{origins:writtenOrigins(project,plan.steps,env),home:writtenOrigins({baseURL:project.baseURL} as Project['project'],[],env)[0],
    earlier:(step:unknown)=>writtenRequests(plan.steps,step,env)};
}

/** Identical bytes for independent supervisor inspection and worker admission. */
export function coordinationDigest(bundle:Project){
  return createHash('sha256').update(JSON.stringify([bundle.project,bundle.plans.map(plan=>[
    plan.scenarioId,plan.steps,dependencyHashes(bundle,plan)
  ])])).digest('hex');
}
