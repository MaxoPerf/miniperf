import type {Frame} from 'playwright-core';
import {isObject} from '../plan.js';
import {noteFailure} from './failures.js';
import {assign,resetNames,resetVariables,scriptInputs,unsetVariable} from './variables.js';

type Fields=Record<string,unknown>;
type Access={read:string[];write:string[];reset:string[]};
const actions=['scriptEval','storeEval','assertEval'];

/** Whether a step runs a script in the page, with or without the variables it names. */
export const runsScript=(step:Fields)=>['scriptEval','storeEval','assertEval'].some(kind=>step.action===kind||Object.hasOwn(step,kind));
export function scriptAccess(step:Fields):Access|undefined {
  const action=typeof step.action==='string'?step.action:actions.find(key=>Object.hasOwn(step,key));
  if(!action||!actions.includes(action))return;
  const spec=step.action===undefined?step[action]:step;
  if(!isObject(spec)||!Object.hasOwn(spec,'vars'))return;
  const vars=spec.vars;
  try {
    if(!isObject(vars)||Object.keys(vars).some(key=>!['read','write','reset'].includes(key)))throw Error();
    const names=(key:string)=>{
      const list=Object.hasOwn(vars,key)?resetNames(vars[key]):[];
      if(list.includes('reset')||new Set(list).size!==list.length)throw Error();
      return list;
    };
    return {read:names('read'),write:names('write'),reset:names('reset')};
  }catch{throw Error('Script variables require read, write and reset lists of distinct ordinary names');}
}

/** The thrown text travels beside the message, never in it: only `rowMessage` and the failure list show it, masked. */
export const scriptThrew=(thrown:unknown)=>noteFailure(Error('the page script threw'),{thrown:String(thrown)});
export class UnknownScriptVariable extends Error {}
/** Names come from the script as it is written, never from the page. */
function unknownVariable(code:string,access:Access,scope:Fields){
  const used=new Set([...code.matchAll(/\bvars\.([A-Za-z_]\w*)/g)].map(match=>match[1]));
  const list=(names:string[])=>names.join(', ');
  const missing=[...used].filter(name=>access.read.includes(name)?!Object.hasOwn(scope,name):
    name!=='reset'&&!access.write.includes(name)&&!Object.hasOwn(scope,name));
  const unlisted=[...used].filter(name=>!access.read.includes(name)&&!access.write.includes(name)&&Object.hasOwn(scope,name));
  const text=missing.length?'unknown variable: '+list(missing):unlisted.length?'vars.read does not list '+list(unlisted):
    'the script reads a variable that has no value or is not in vars.read';
  return noteFailure(new UnknownScriptVariable(text),{reason:text});
}

/** The page was replaced below a call into it. */
export const leftPage=(error:unknown)=>error instanceof Error&&error.message.includes('Execution context was destroyed');

export async function pageScript(frame:Frame,action:string,code:string,access:Access,scope:Fields,
  until:number,opened:(until:number)=>Promise<boolean>){
  const source=action==='scriptEval'?code:'return ('+code.replace(/[;\s]+$/,'')+'\n);';
  // Only Playwright's page context compiles the source. Never concatenate
  // resolved variable values into code, including strings containing quotes.
  const compile=()=>frame.evaluateHandle('(function(vars){'+source+'\n})').catch(error=>{if(leftPage(error))return undefined;throw error;});
  // The browser drops a call that it gets while the next page is on its way. Compiling runs nothing, so it may be repeated in that page.
  // The call below runs the script and is never repeated.
  let fn=await compile();
  while(performance.now()<until&&(await opened(until)||!fn)){
    await fn?.dispose().catch(()=>{});
    await frame.waitForLoadState('load',{timeout:Math.max(1,until-performance.now())});
    fn=await compile();
  }
  if(!fn)throw Error('Execution context was destroyed');
  try {
    const payload={...scriptInputs(scope,access.read,access.reset),write:access.write,reset:access.reset};
    const result=await fn.evaluate(async (run,arg)=>{
      const data:Record<string,string>=Object.assign(Object.create(null),arg.values);
      const changes=new Map<string,string|null|false>();
      const encode=(value:unknown)=>typeof value==='string'?value:JSON.stringify(value);
      function reset(...keys:string[]){
        for(const key of keys.length?keys:arg.reset){
          if(!arg.reset.includes(key))throw Error('Unknown reset variable');
          if(Object.hasOwn(arg.start,key))data[key]=arg.start[key];else delete data[key];
          changes.set(key,false);
        }
      }
      function set(key:string|symbol,value:unknown){
        if(typeof key!=='string'||!arg.write.includes(key))throw Error('Undeclared variable write');
        const text=encode(value);
        if(text===undefined)delete data[key];else data[key]=text;
        changes.set(key,text??null);
        return true;
      }
      const vars=new Proxy(data,{
        get(target,key){
          if(key==='reset')return reset;
          if(typeof key!=='string'||!Object.hasOwn(target,key))throw Error('Unknown script variable');
          return target[key];
        },
        set:(_,key,value)=>set(key,value),
        deleteProperty:(_,key)=>set(key,undefined),
        defineProperty:()=>false,setPrototypeOf:()=>false,
      });
      let value:unknown;
      try{value=await (run as (vars:unknown)=>unknown)(vars);}
      catch(error){
        // Only the script runs inside this block, so this text is never one of Playwright's.
        let thrown='';
        try{thrown=String((error as Error|undefined)?.message??error).slice(0,10_000);}catch{/* a value with no text */}
        if(thrown.includes('Unknown script variable'))throw error;
        return {thrown};
      }
      return {ok:!!value,value:encode(value)??null,changes:[...changes]};
    },payload).catch(error=>{
      throw error instanceof Error&&error.message.includes('Unknown script variable')?unknownVariable(code,access,scope):error;
    });
    if('thrown' in result)throw scriptThrew(result.thrown);
    // Treat everything returned by the page as untrusted, even Proxy effects.
    if(typeof result.ok!=='boolean'||(result.value!==null&&typeof result.value!=='string')||
      !Array.isArray(result.changes)||result.changes.some(change=>{
        if(!Array.isArray(change)||change.length!==2)return true;
        const [name,value]=change;
        return value===false ? !access.reset.includes(name)
          : !access.write.includes(name)||(value!==null&&typeof value!=='string');
      }))
      throw Error('Invalid script variable changes');
    return {ok:result.ok,value:result.value,commit(){
      for(const [name,value] of result.changes){
        if(value===false)resetVariables(scope,[name]);
        else if(value===null)unsetVariable(scope,name);
        else assign(scope,name,value);
      }
    }};
  } finally {await fn.dispose();}
}
