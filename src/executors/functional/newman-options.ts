import {readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {durationMs} from '../../plan.js';

type Row = Record<string, unknown>;
function mapping(value:unknown):value is Row {
  return !!value && typeof value==='object' && !Array.isArray(value);
}

// Keep variable names literal. Newman receives only private file paths in argv.
// A file is a Postman export, while an inline map may itself have a "values" key.
async function scope(input:unknown, cwd:string, name:string) {
  const invalid=()=>new Error('Invalid Newman '+name+' variables');
  let values:unknown;
  if(typeof input==='string'){
    try {
      const file:unknown=JSON.parse(await readFile(resolve(cwd,input),'utf8'));
      if(!mapping(file))throw invalid();
      values=file.values;
    } catch {throw invalid();}
  } else if(Array.isArray(input))values=input;
  else if(mapping(input))values=Object.entries(input).map(([key,value])=>({key,value,type:'any',enabled:true}));
  if(!Array.isArray(values))throw invalid();
  const names=new Set<string>();
  for(const entry of values){
    if(!mapping(entry)||typeof entry.key!=='string'||!entry.key.trim()||names.has(entry.key)||
      !Object.hasOwn(entry,'value')||(entry.enabled!==undefined&&typeof entry.enabled!=='boolean'))throw invalid();
    names.add(entry.key);
  }
  return {values};
}

export async function newmanOptions(scenario:Row,iterations:unknown,cwd:string,dir:string) {
  const args:string[]=[];
  if(iterations!==undefined&&iterations!==null){
    if(typeof iterations!=='number'||!Number.isSafeInteger(iterations)||iterations<1)
      throw Error('Newman iterations must be a positive integer');
    args.push('--iteration-count',String(iterations));
  }
  for(const [key,flag] of [['timeout','--timeout-request'],['think-time','--delay-request']] as const){
    if(scenario[key]===undefined)continue;
    const ms=Math.floor(durationMs(scenario[key]));
    if(!Number.isSafeInteger(ms)||ms>2147483647||ms<0)throw Error('Invalid Newman '+key);
    args.push(flag,String(ms));
  }
  for(const name of ['environment','globals']){
    if(scenario[name]===undefined)continue;
    const variables=await scope(scenario[name],cwd,name);
    const path=join(dir,name+'.json');
    await writeFile(path,JSON.stringify(variables),{mode:0o600,flag:'wx'});
    args.push('--'+name,path);
  }
  return args;
}
