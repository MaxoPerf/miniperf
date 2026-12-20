import {csvWindow,elementSelectors} from './data-loop.js';
import {setImmediate as yieldLoop} from 'node:timers/promises';
import {fields,list,only,type Fields,type Journey} from './project.js';
import {assign,interpolate,resetNames} from './variables.js';
import type {launchBrowser} from './browser.js';

function repeatCount(value:unknown) {
  if(typeof value!=='number' || !Number.isSafeInteger(value) || value<0) throw Error('repeat requires a nonnegative integer');
  return value;
}

// A counter is a normal variable write, unlike the temporary zero-based index.
// Compute endpoints exactly so a large stride cannot silently round the last value.
function repeatCounter(row:Fields){
  if(row.counter===undefined)return;
  const spec=fields(row.counter,'counter');
  only(spec,['name','start','step'],'counter');
  const [name]=resetNames([spec.name]);
  const start=spec.start,step=spec.step===undefined?1:spec.step;
  if(row.index===name||typeof start!=='number'||typeof step!=='number'||
     !Number.isSafeInteger(start)||!Number.isSafeInteger(step)||step===0)
    throw Error('Expected a distinct counter with integer start and nonzero integer step');
  const count=repeatCount(row.repeat);
  const last=BigInt(start)+BigInt(step)*BigInt(Math.max(0,count-1));
  if(!Number.isSafeInteger(Number(last)))throw Error('Unsafe counter range');
  return {name,start:BigInt(start),step:BigInt(step)};
}

function loopAliases(step:Fields) {
  const aliases = step['for-each']!==undefined ? [step.as??'item',step.index] : [undefined,step.index];
  const names = aliases.map(key=>{
    if (key===undefined) return;
    if (typeof key!=='string'|| !/^[a-zA-Z_]\w*$/.test(key) ||
        ['__proto__','prototype','constructor','loop','step','run','user','iteration','scenario','shared','config','data','flow','secret','env','tunnel'].includes(key))
      throw Error('Invalid loop binding');
    return key;
  });
  if(names[0] && names[0]===names[1]) throw Error('Duplicate loop binding');
  return names;
}

export function checkLoop(s:Fields,plan:Journey) {
  const reference=(v:unknown)=>typeof v==='string' && /^\$\{[^{}]+\}$/.test(v);
  const each=s['for-each']!==undefined;
  only(s,['id','label','hooks','steps','do','index',...(each?['for-each','as']:['repeat','counter'])],'loop');
  loopAliases(s);
  repeatCounter(s);
  if(!each && !reference(s.repeat)) repeatCount(s.repeat);
  if(each && !Array.isArray(s['for-each']) && !reference(s['for-each']) && !elementSelectors(s['for-each']) && !csvWindow(s['for-each'],plan.loopFiles)) throw Error('Expected array for for-each');
  if(s.steps!==undefined && s.do!==undefined) throw Error('Ambiguous loop body');
}

export async function withLoopScope<T>(scope:Fields,index:number,count:number,work:()=>Promise<T>){
  const parent=scope.loop,hadParent=Object.hasOwn(scope,'loop');
  scope.loop={index,number:index+1,count,first:index===0,last:index===count-1,parent};
  try{return await work();}
  finally{if(hadParent)scope.loop=parent;else delete scope.loop;}
}

export function createLoop(plan:Journey,signal:AbortSignal,session:()=>ReturnType<typeof launchBrowser>){
  let loopTicks=0;
  return async function loop(s:Fields,scope:Fields,walk:(body:unknown[])=>Promise<void>){
    const resolve=(value:unknown)=>interpolate(value,scope);
    const [alias,index]=loopAliases(s);
    const counter=repeatCounter(s);
    const csv=csvWindow(s['for-each'],plan.loopFiles);
    const selectors=elementSelectors(s['for-each']);
    const items=alias&&!csv&&!selectors?list(resolve(s['for-each']),'for-each'):undefined;
    const body=list(s.steps??s.do,'steps');
    const saved=new Map<string,unknown>();
    const keys=[csv||selectors?undefined:alias,index].filter((k):k is string=>k!==undefined);
    for(const key of keys) if(Object.hasOwn(scope,key)) saved.set(key,scope[key]);
    async function visit(i:number,count:number){
      signal.throwIfAborted();
      // Yield even for an empty body or nested, synchronous control steps.
      if(++loopTicks%256===0) await yieldLoop(undefined,{signal});
      if(counter)assign(scope,counter.name,String(counter.start+BigInt(i)*counter.step));
      if(alias && csv) assign(scope,alias,csv.rows[csv.start+i]);
      if(alias && items) scope[alias]=items[i];
      if(index) scope[index]=i;
      await withLoopScope(scope,i,count,()=>walk(body));
    }
    try {
      if(selectors && alias) {
        const active=await session();
        await active.eachElement(alias,selectors.map(resolve),visit);
        return;
      }
      const count=csv?.count??items?.length??repeatCount(resolve(s.repeat));
      for(let i=0;i<count;i++) await visit(i,count);
      // File readers bind a row before checking the inclusive upper bound.
      if(alias && csv && (csv.end<csv.rows.length||!count) && csv.rows.length)
        assign(scope,alias,csv.rows[Math.min(csv.end,csv.rows.length-1)]);
    } finally {
      for(const key of keys) {
        if(saved.has(key)) scope[key]=saved.get(key);
        else delete scope[key];
      }
    }
  }
}
