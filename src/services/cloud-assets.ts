import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {basename,dirname,extname,isAbsolute,relative,resolve,sep} from 'node:path';
import {isObject,mapping,type RunPlan} from '../plan.js';
import {flattenJmx} from './cloud-jmx.js';

/** Name of the generated entrypoint; a project file cannot take it. */
const entrypointFilename='miniperf-cloud.yml';

type Row=Record<string,unknown>;
export type CloudWorkload={config:Row;plan:RunPlan;projectDir:string};
type Api={read:(path:string)=>Promise<Row>;write:(path:string,method:string,body?:unknown)=>Promise<Row>};
const list=(v:unknown)=>Array.isArray(v)?v:v===undefined?[]:[v];

const mediaTypes:Record<string,string>={
  '.js':'text/javascript','.mjs':'text/javascript','.csv':'text/csv','.txt':'text/plain',
  '.json':'application/json','.xml':'application/xml','.yaml':'application/yaml','.yml':'application/yaml',
  '.zip':'application/zip','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.pdf':'application/pdf',
};

function resourcePaths(plan:RunPlan,config:Row,anyExecutor=false) {
  const scripts=new Set<string>();
  const paths=new Set<string>(), catalog=mapping(config.scenarios,'scenarios'), visited=new Set<string>();
  function add(value:unknown) {
    if(typeof value!=='string' || !value || value.includes('\0') || /\$\{/.test(value)) throw Error('Cloud resources require literal local file paths');
    paths.add(value);
  }
  function visit(value:unknown,ancestors=new Set<string>()) {
    if(Array.isArray(value)) {for(const item of value) visit(item,ancestors);return;}
    if(!isObject(value)) return;
    if(value.protocol!==undefined && value.protocol!=='http') throw Error('Cloud generated JMeter upload supports the HTTP protocol');
    if(value['body-file']!==undefined) add(value['body-file']);
    for(const field of ['upload-files','data-sources']) for(const item of list(value[field])) add(isObject(item)?item.path:item);
    for(const jsr of list(value.jsr223)) if(isObject(jsr) && jsr['script-file']!==undefined) add(jsr['script-file']);
    if(value['include-scenario']!==undefined) {
      const name=value['include-scenario'];
      if(typeof name!=='string' || !isObject(catalog[name])) throw Error('Missing included cloud scenario');
      if(ancestors.has(name)) throw Error('Recursive cloud scenario inclusion');
      if(!visited.has(name)) {visit(catalog[name],new Set([...ancestors,name]));visited.add(name);}
    }
    for(const key of ['requests','do','then','else']) visit(value[key],ancestors);
  }
  for(const entry of plan.executions) {
    if(entry.settings.executor!==undefined && entry.settings.executor!==entry.executor) throw Error('Cloud workload upload requires canonical executor names');
    if(!anyExecutor && !['k6','jmeter'].includes(entry.executor)) throw Error('Cloud workload upload supports k6 and JMeter scenarios');
    if(entry.executor==='k6') {
      if(entry.scenario.script===undefined) throw Error('A k6 scenario in the cloud needs a script file. Add script: file.js to the scenario. A requests list runs locally only.');
      add(entry.scenario.script);
    }
    else if(entry.executor!=='jmeter') {
      if(entry.scenario.script!==undefined) add(entry.scenario.script);
      visit(entry.scenario);
    }
    else if(entry.scenario.script!==undefined) {
      const script=entry.scenario.script;
      if(typeof script!=='string' || extname(script).toLowerCase()!=='.jmx') throw Error('Cloud JMeter scripts must be JMX files');
      add(script);scripts.add(script);visit(entry.scenario);
    } else {
      if(!Array.isArray(entry.scenario.requests)) throw Error('Cloud JMeter upload requires a generated requests scenario');
      visit(entry.scenario,new Set(typeof entry.settings.scenario==='string' ? [entry.settings.scenario] : []));
    }
    if(entry.settings.files!==undefined && !Array.isArray(entry.settings.files)) throw Error('Cloud execution.files must list file paths');
    for(const item of list(entry.settings.files)) add(item);
  }
  return {paths,scripts};
}
export async function collect(work:CloudWorkload,anyExecutor=false) {
  const root=await realpath(work.projectDir), filenames=new Map<string,string>(), replacements=new Map<string,string>(), parts=new Map<string,Blob>();
  const {paths,scripts}=resourcePaths(work.plan,work.config,anyExecutor);
  const discovered=new Map<string,string[]>(), scanned=new Map<string,string[]>();
  const rawInputs=new Set<string>(), rewrittenPlans=new Set<string>();
  let total=0;
  function inside(path:string) {
    const rel=relative(root,path);
    return !isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep);
  }
  async function load(path:string,owner?:string) {
    if(!path || /[\x00-\x1f\x7f\\]/.test(path) || /^[a-z][a-z0-9+.-]*:\/\//i.test(path)) throw Error('Cloud resources require literal local file paths');
    const candidates=[resolve(root,path)];
    if(owner) candidates.push(resolve(dirname(owner),path));
    let real:string|undefined, local:string|undefined;
    for(const candidate of new Set(candidates)) {
      if(!inside(candidate)) continue;
      try {real=await realpath(candidate);} catch(e) {if((e as NodeJS.ErrnoException).code==='ENOENT') continue; throw e;}
      if(!inside(real)) throw Error('Cloud resource is outside the project directory');
      local=candidate;break;
    }
    if(!real || !local) {
      if(!candidates.some(inside)) throw Error('Cloud resource is outside the project directory');
      throw Error('Cloud resource file not found: '+path);
    }
    const name=basename(local);
    if(name===entrypointFilename || /[\x00-\x1f\x7f"\\]/.test(name) || filenames.has(name) && filenames.get(name)!==real) throw Error('Reserved or conflicting cloud resource basename');
    filenames.set(name,real);
    if(parts.has(name)) return {real,name};
    const file=await open(real,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
    try {
      const info=await file.stat();
      if(!info.isFile() || info.size>64*1024*1024 || (total+=info.size)>128*1024*1024 || parts.size>=10000) throw Error('Cloud resource must be a regular file within the upload limits');
      const data=Buffer.alloc(info.size);
      let offset=0;
      while(offset<data.length) {const {bytesRead}=await file.read(data,offset,data.length-offset,offset);if(!bytesRead) throw Error('Cloud resource changed during preparation');offset+=bytesRead;}
      const after=await file.stat();
      if(after.size!==info.size || after.mtimeMs!==info.mtimeMs) throw Error('Cloud resource changed during preparation');
      parts.set(name,new Blob([data],{type:mediaTypes[extname(name).toLowerCase()] ?? 'application/octet-stream'}));
    } finally {await file.close();}
    return {real,name};
  }
  async function scan(file:Awaited<ReturnType<typeof load>>,active:Set<string>):Promise<string[]> {
    if(active.has(file.real)) throw Error('Recursive JMeter Include Controller');
    const cached=scanned.get(file.name);
    if(cached) return cached;
    if(active.size>=64) throw Error('JMeter Include Controller nesting exceeds 64 plans');
    active.add(file.real);
    const names=new Set<string>();
    const original=parts.get(file.name)!;
    const document=await flattenJmx(original,async(path,include)=>{
      const child=await load(path,file.real);
      names.add(child.name);
      if(include) {
        for(const dep of await scan(child,active)) names.add(dep);
      } else {
        if(rewrittenPlans.has(child.name)) throw Error('A cloud resource cannot be both an unchanged file input and a rewritten JMeter plan');
        rawInputs.add(child.name);
      }
      return child.name;
    });
    active.delete(file.real);
    if(document!==original) {
      if(rawInputs.has(file.name)) throw Error('A cloud resource cannot be both an unchanged file input and a rewritten JMeter plan');
      rewrittenPlans.add(file.name);
      parts.set(file.name,document);
    }
    const files=[...names];
    scanned.set(file.name,files);
    return files;
  }
  for(const path of paths) {
    const file=await load(path);
    replacements.set(path,file.name);
    if(scripts.has(path)) discovered.set(path,await scan(file,new Set()));
  }
  return {parts,replacements,discovered};
}
export function replacePaths(value:unknown,paths:Map<string,string>):unknown {
  if(typeof value==='string') return paths.get(value) ?? value;
  if(Array.isArray(value)) return value.map(item=>replacePaths(item,paths));
  if(isObject(value)) return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,replacePaths(v,paths)]));
  return value;
}
