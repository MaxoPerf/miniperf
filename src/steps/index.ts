import {stepCatalog,type StepEntry} from './catalog.js';

export * from './catalog.js';
export {filesOfStep} from './files.js';
export * from './names.js';

const entries=new Map(stepCatalog.flatMap(entry=>[entry.key,...entry.aliases??[]].map(key=>[key,entry] as const)));
/** The entry of a key, also by another spelling of it. */
export const stepEntry=(key:string):StepEntry|undefined=>entries.get(key);

const commonKeys=['id','label','save','timeout'] as const;
// Keys beside an action that are never the action.
const modifiers=new Set<string>([...commonKeys,'headers','hooks','sensitive','mode','ai_fallback','heal','intent','visualIgnore','then','else','steps','do','with']);

/** The action of a step, what is written under it and the keys that every step can have. `key` is as written. */
export function readStep(row:Record<string,unknown>):{key:string;entry?:StepEntry;spec:unknown;common:{id?:string;label?:string;save?:string;timeout?:string}} {
  const common:{id?:string;label?:string;save?:string;timeout?:string}={};
  for(const name of commonKeys){
    const value=row[name];
    if(typeof value==='string')common[name]=value;
    // A written number of a timeout is a number of milliseconds.
    else if(typeof value==='number')common[name]=name==='timeout'?value+'ms':String(value);
  }
  if(typeof row.action==='string'){
    const spec=Object.fromEntries(Object.entries(row).filter(([name])=>name!=='action'&&!(commonKeys as readonly string[]).includes(name)));
    return {key:row.action,entry:stepEntry(row.action),spec,common};
  }
  const keys=Object.keys(row);
  const key=keys.find(name=>entries.has(name))??keys.find(name=>!modifiers.has(name))??'';
  return {key,entry:stepEntry(key),spec:row[key],common};
}
