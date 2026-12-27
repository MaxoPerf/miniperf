// Which names a step can read with ${…}. It reads the text only and never decides whether a file is valid.
import {type StepEntry,type StepField} from './catalog.js';
import {readStep} from './index.js';

/** A step by its place, counted from the list of steps: `[2, 'then', 0]`. */
export type StepPath=readonly (string|number)[];
/** What the engine gives to every step. */
export const builtInNames:readonly {name:string;help:string}[]=[
  {name:'run.id',help:'The id of the run'},
  {name:'user.id',help:'The number of the virtual user'},
  {name:'iteration.id',help:'The number of the pass of this user through the steps'},
];

type Row=Record<string,unknown>;
type Flows=Record<string,{outputs?:readonly string[]}>;
type Names=Map<string,{from:StepPath;maybe?:true}>;
/** `kept`: the name stays after the step, also when the step holds the steps that see it. */
type Defined={name:string;kept:boolean};
const mapping=(value:unknown):value is Row=>!!value&&typeof value==='object'&&!Array.isArray(value);

function defined(fields:readonly StepField[],holder:Row,flows:Flows,save:unknown,inGroup=false):Defined[] {
  return fields.flatMap(field=>{
    const written=[field.name,...field.aliases??[]].map(name=>holder[name]);
    const value=written.find(entry=>entry!==undefined);
    if(field.defines){
      const names=Array.isArray(value)?value:[value??field.default];
      return names.filter(name=>typeof name==='string').map(name=>({name,kept:inGroup}));
    }
    if(field.kind==='group')return mapping(value)?defined(field.fields??[],value,flows,save,true):[];
    if(field.item?.[0].defines)return written.flatMap(entry=>mapping(entry)?Object.keys(entry).map(name=>({name,kept:true})):[]);
    if(field.kind==='flow'&&typeof value==='string'){
      const outputs=flows[value]?.outputs??[];
      // An output that is not mapped keeps its own name. A flow with one output may be saved under one name.
      const names=typeof save==='string'?[save]:mapping(save)?
        [...outputs.filter(output=>!Object.hasOwn(save,output)),...Object.values(save)]:outputs;
      return names.filter(name=>typeof name==='string').map(name=>({name,kept:true}));
    }
    return [];
  });
}

function own(row:Row,entry:StepEntry|undefined,spec:unknown,flows:Flows):Defined[] {
  // A field named like the step is the value of its key, so the other fields are beside the key.
  const holder=entry?.fields.some(field=>field.name===entry.key)?row:spec;
  const found=entry&&mapping(holder)?defined(entry.fields,holder,flows,row.save):[];
  const flow=entry?.fields.some(field=>field.kind==='flow');
  if(!flow&&typeof row.save==='string')found.push({name:row.save,kept:true});
  // The engine binds the row of a data file as a variable, which stays after the loop.
  const items=row['for-each']??row.forEach;
  return mapping(items)&&typeof items.file==='string'?found.map(item=>item.name===(row.as??'item')?{...item,kept:true}:item):found;
}

/** The step lists of a step, with their place under it. */
function branches(row:Row,entry:StepEntry) {
  return (entry.slots??[]).flatMap(slot=>{
    if(slot==='cases.*')return mapping(row.cases)?Object.entries(row.cases).map(([key,steps])=>({at:['cases',key],steps})):[];
    const key=slot==='steps'&&row.steps===undefined?'do':slot;
    return [{at:[key],steps:row[key]}];
  });
}

/** Whether one of the step lists certainly runs. */
function certain(row:Row,entry:StepEntry) {
  // Of several lists one runs, when none of them is left out.
  if((entry.slots?.length??0)>1)return branches(row,entry).every(branch=>Array.isArray(branch.steps))&&
    (!entry.slots!.includes('cases.*')||mapping(row.cases));
  const value=row[entry.key]??row.forEach;
  if(typeof value==='number')return value>0;
  if(Array.isArray(value))return value.length>0;
  // A question for AI is text too, and its answer may be no.
  return entry.group!=='ai'&&entry.fields.some(field=>field.name===entry.key&&field.kind==='text');
}

function walk(steps:unknown,prefix:StepPath,target:StepPath|undefined,names:Names,flows:Flows) {
  if(!Array.isArray(steps))return;
  for(const [index,row] of steps.entries()){
    if(target&&target[0]===index){
      if(target.length>1&&mapping(row))visit(row,[...prefix,index],target.slice(1),names,flows);
      return;
    }
    if(mapping(row))visit(row,[...prefix,index],undefined,names,flows);
  }
}

/** Adds what `row` leaves behind, or with a `target` inside it what exists there. */
function visit(row:Row,at:StepPath,target:StepPath|undefined,names:Names,flows:Flows) {
  const {entry,spec}=readStep(row);
  const compiled=mapping(row.ai)?row.ai.compiled:undefined;
  if(target?.[0]==='ai')return walk(compiled,[...at,'ai','compiled'],target.slice(2),names,flows);
  const mine=own(row,entry,spec,flows);
  if(!entry?.slots){
    walk(compiled,[...at,'ai','compiled'],undefined,names,flows);
    for(const {name} of mine)names.set(name,{from:at});
    return;
  }
  const lists=branches(row,entry);
  if(target){
    for(const {name} of mine)names.set(name,{from:at});
    const list=lists.find(list=>list.at.every((part,i)=>target[i]===part));
    if(list)walk(list.steps,[...at,...list.at],target.slice(list.at.length),names,flows);
    return;
  }
  const after=lists.map(list=>{
    const inside:Names=new Map(names);
    for(const {name} of mine)inside.set(name,{from:at});
    walk(list.steps,[...at,...list.at],undefined,inside,flows);
    return inside;
  });
  const local=new Set(mine.filter(item=>!item.kept).map(item=>item.name));
  const runs=certain(row,entry);
  for(const name of new Set(after.flatMap(inside=>[...inside.keys()]))){
    const before=names.get(name);
    const changed=after.map(inside=>inside.get(name)).filter(found=>found&&found!==before);
    if(local.has(name)||!changed.length)continue;
    const sure=before&&!before.maybe||runs&&after.every(inside=>inside.has(name)&&!inside.get(name)!.maybe);
    names.set(name,{from:changed.at(-1)!.from,...(!sure&&{maybe:true as const})});
  }
}

/** The names that exist when the step at `path` starts, each with the last step that gave it. `maybe` marks a name that only some runs have. */
export function namesBefore(steps:readonly unknown[],path:StepPath,flows:Flows={}):{name:string;from:StepPath;maybe?:true}[] {
  const names:Names=new Map();
  walk(steps,[],path,names,flows);
  return [...names].map(([name,found])=>({name,...found}));
}
