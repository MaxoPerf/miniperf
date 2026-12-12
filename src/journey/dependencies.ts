import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {isAbsolute,relative,resolve,sep} from 'node:path';
import {fields,type Project,type Journey} from './project.js';
import {toolPins} from './tool-pins.js';

function filePin(root:string,name:string) {
  const base=realpathSync(root);
  const file=resolve(base,name);
  const key=relative(base,file);
  if(!key||isAbsolute(name)||isAbsolute(key)||key==='..'||key.startsWith('..'+sep)||realpathSync(file)!==file)
    throw Error('Expected a project-local dependency');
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

export function dependencyHashes(bundle:Project,plan:Journey) {
  const {root,project}=bundle;
  const pins:Record<string,string>=Object.create(null);
  function pin(key:string,value:string){
    if(Object.hasOwn(pins,key)&&pins[key]!==value) throw Error('Dependency identity conflict for '+key);
    pins[key]=value;
  }
  for(const [key,value] of Object.entries(plan.flowHashes)) pin(key,value);
  for(const [key,value] of Object.entries(toolPins(root,project,plan.scenario,plan.steps))) pin(key,value);
  for(const dataset of Object.values(fields(project.datasets??{},'datasets'))){
    if(!dataset||Array.isArray(dataset)||typeof dataset!=='object') continue;
    const file=fields(dataset,'dataset').file;
    if(typeof file==='string') pin(...filePin(root,file));
  }
  return Object.fromEntries(Object.entries(pins).sort(([a],[b])=>a<b?-1:a>b?1:0));
}
