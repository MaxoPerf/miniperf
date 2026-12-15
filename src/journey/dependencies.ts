import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {isNode,LineCounter,parseDocument} from 'yaml';
import {basename,isAbsolute,relative,resolve,sep} from 'node:path';
import {fields,type Project,type Journey} from './project.js';
import {authoredInputs} from './authored-inputs.js';
import {toolPins} from './tool-pins.js';

export function localFile(root:string,name:string) {
  const base=realpathSync(root);
  const file=resolve(base,name);
  const key=relative(base,file);
  if(!key||isAbsolute(name)||isAbsolute(key)||key==='..'||key.startsWith('..'+sep)||realpathSync(file)!==file)
    throw Error('Expected a project-local dependency');
  return file;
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
  for(const [key,value] of Object.entries(toolPins(root,project,plan.scenario,plan.steps,use))) pin(key,value);
  function uploads(steps:unknown[],parent:string){
    for(const [index,entry] of steps.entries()) {
      const path=parent+'['+index+']';
      const row=fields(entry,'step');
      for(const file of [...uploadFiles(row)??[],...protoFiles(row)??[]]){
        const pair=filePin(root,file);
        pin(...pair);
        use?.(pair[0],path);
      }
      for(const key of ['steps','do','then','else']) if(Array.isArray(row[key])) uploads(row[key],path+'.'+key);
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

// Resolve line numbers only on a failed check, from the exact source already read.
// The expanded path distinguishes repeated calls of the same authored step.
function locations(plan:Journey,file:string,project:string,paths:Set<string>){
  const docs=new Map<string,{doc:ReturnType<typeof parseDocument>;lines:LineCounter}>();
  const result=[];
  for(const path of paths){
    const source=plan.sources?.[path];
    if(!source)continue;
    const label=source.file||basename(file);
    const location=plan.name+'.'+path+' ('+label+':'+source.path+')';
    if(!docs.has(source.file)){
      const lines=new LineCounter();
      const text=source.file?plan.flowPins[source.file].content:project;
      docs.set(source.file,{doc:parseDocument(text,{lineCounter:lines,prettyErrors:false}),lines});
    }
    const {doc,lines}=docs.get(source.file)!;
    const keys=source.path.match(/\w+/g)??[];
    const step=doc.getIn(source.file?keys:['scenarios',plan.name,...keys],true);
    if(isNode(step)&&step.range){
      const {line,col}=lines.linePos(step.range[0]);
      result.push(location+' at '+label+':'+line+':'+col);
    }else result.push(location);
    if(result.length===16)break;
  }
  return result.length?' Stale steps: '+result.join(', ')+(paths.size>result.length?' …':'')+'.':'';
}

// Keep the lock fingerprint for the historical iteration default.
export function compilationInputs(bundle:Project,plan:Journey){
  const lifetime=plan.scenario.variablesLifetime??bundle.project.variablesLifetime;
  const variables=lifetime==='virtualUser'?{variablesLifetime:lifetime}:undefined;
  const {global,stepInputs}=authoredInputs(bundle,plan);
  const base=plan.driver?{
    ...variables,driver:plan.driver,users:plan.concurrency,iterations:plan.pacing.iterations,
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
  const locate=(paths:Set<string>,project:string)=>locations(plan,bundle.file,project,paths);
  return {dependencyHashes:pins,dependencies,stepInputs,dependencyTrace:{uses,locate}};
}

/** Identical bytes for independent supervisor inspection and worker admission. */
export function coordinationDigest(bundle:Project){
  return createHash('sha256').update(JSON.stringify([bundle.project,bundle.plans.map(plan=>[
    plan.scenarioId,plan.steps,dependencyHashes(bundle,plan)
  ])])).digest('hex');
}
