import {parseStrictJson} from './strict-json.js';
import {apiNativePlan,type ApiNativePlan} from './api-native-plan.js';

export interface Drift {
  step:string;
  variable:string;
  selector:string;
  reason:'missing'|'malformed'|'unchecked';
  /** A candidate for review. Nothing here ever edits a project or a running workload. */
  repair?:{selector:string;diff:string};
}

type Step=ApiNativePlan['steps'][number];
const render=(path:(string|number)[])=>'$'+path.map(key=>typeof key==='number'?'['+key+']':'.'+key).join('');
const fold=(key:string)=>key.toLowerCase().replace(/[^a-z0-9]/g,'');

function invalid():never {throw Error('Invalid API drift recording. Supply one complete run of the approved project.');}

/** Compare one fresh run with the approved bindings. Reports names and paths only, never values. */
export function detectCorrelationDrift(yaml:string,run:unknown):{version:1;drifted:Drift[]} {
  const steps=apiNativePlan(yaml).steps;
  if(!Array.isArray(run)||run.length!==steps.length)invalid();
  const drifted:Drift[]=[];
  for(const [i,step] of steps.entries()){
    const entry=run[i] as {id?:unknown;status?:unknown;body?:unknown;responseHeaders?:unknown}|null;
    if(!entry||typeof entry!=='object'||entry.id!==step.id||entry.status!==step.status||typeof entry.body!=='string')invalid();
    for(const [variable,selector] of Object.entries(step.extract??{}))
      check(step,variable,selector,entry,drifted);
  }
  return {version:1,drifted};
}

function check(step:Step,variable:string,selector:NonNullable<Step['extract']>[string],
    entry:{body?:unknown;responseHeaders?:unknown},drifted:Drift[]) {
  const record=(reason:Drift['reason'],label:string,repair?:Drift['repair'])=>
    drifted.push({step:step.id,variable,selector:label,reason,...(repair&&{repair})});
  if(!Array.isArray(selector)){
    if('header' in selector){
      const headers=entry.responseHeaders;
      const present=headers&&typeof headers==='object'&&
        Object.keys(headers).some(name=>name.toLowerCase()===selector.header.toLowerCase());
      if(!present)record('missing','header:'+selector.header.toLowerCase());
      return;
    }
    const [kind,value]=Object.entries(selector)[0];
    record('unchecked',kind+':'+value);
    return;
  }
  let data:unknown;
  try {data=parseStrictJson(entry.body as string);} catch {record('malformed',render(selector));return;}
  let value=data;
  for(const key of selector){
    const has=value!==null&&typeof value==='object'&&Object.hasOwn(value,key)&&
      (Array.isArray(value)===(typeof key==='number'));
    if(!has){record('missing',render(selector),repair(step,variable,selector,key,value));return;}
    value=(value as Record<string|number,unknown>)[key];
  }
  if(typeof value!=='string'&&typeof value!=='number')record('missing',render(selector));
}

// Propose a rename only when exactly one scalar key of the parent plausibly replaces the missing one.
function repair(step:Step,variable:string,selector:(string|number)[],missing:string|number,parent:unknown):Drift['repair']|undefined {
  const at=selector.indexOf(missing);
  if(typeof missing!=='string'||at!==selector.length-1||!parent||typeof parent!=='object'||Array.isArray(parent))return;
  const used=new Set(Object.entries(step.extract??{}).filter(([name,s])=>name!==variable&&Array.isArray(s)&&s.length===selector.length&&
    s.slice(0,-1).every((key,i)=>key===selector[i])).map(([,s])=>(s as (string|number)[]).at(-1)));
  const old=fold(missing);
  const near=Object.entries(parent).filter(([key,value])=>(typeof value==='string'||typeof value==='number')&&
    !used.has(key)&&(fold(key).includes(old)||old.includes(fold(key))));
  if(near.length!==1)return;
  const to=render([...selector.slice(0,-1),near[0][0]]);
  return {selector:to,diff:'-      '+variable+': '+render(selector)+'\n+      '+variable+': '+to};
}
