// Node side of the editor service: the packaged schema, flow files on disk and
// the same project checks that planning runs. Nothing here executes a step.
import {readdirSync,readFileSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {catalog} from '../schemas/index.js';
import {parseProject} from '../journey/project.js';
import {isMap,isNode,isScalar,parseDocument} from 'yaml';
import {aliasFor} from '../journey/yaml-keys.js';
import {estimateRuntime,decisionsPerRun} from '../journey/decision-budget.js';
import {describeControl} from '../terminal/plan.js';
import {createEditor,symbols,type Diagnostic,type Position} from './service.js';

let editor:ReturnType<typeof createEditor>|undefined;
export function projectEditor(){
  const versions=catalog.filter(entry=>entry.id==='journey-project')
    .sort((a,b)=>b.version.localeCompare(a.version,undefined,{numeric:true}));
  return editor??=createEditor(versions[0].schema as Record<string,unknown>);
}

export function flowNames(file:string){
  try{return readdirSync(join(dirname(file),'flows')).filter(name=>name.endsWith('.yaml')).map(name=>name.slice(0,-5)).sort();}
  catch{return [];}
}

export const flowPath=(file:string,name:string)=>join(dirname(file),/^[\w -]+$/.test(name)?join('flows',name+'.yaml'):name);

/** Text of every flow the document uses, directly or through another flow. */
export function usedFlows(text:string,file:string){
  const found:Record<string,string>=Object.create(null);
  const pending=[text];
  for(let source=pending.pop();source!==undefined;source=pending.pop())
    for(const {kind,name} of symbols(source)){
      if(kind!=='flow'||name in found)continue;
      try{pending.push(found[name]=readFileSync(flowPath(file,name),'utf8'));}
      catch{/* rename refuses a flow it cannot read */}
    }
  return found;
}

export function diagnoseProject(text:string,file:string):Diagnostic[]{
  const found=projectEditor().diagnostics(text);
  if(found.length)return found;
  try{parseProject(text,file);return [];}
  catch(error){
    const message=(error as Error).message;
    // Planner errors name a source position, a flow or a scenario when they can.
    const at=/^(.*?):(\d+):(\d+) (.*)$/s.exec(message);
    if(at&&at[1]===file){
      const position={line:Number(at[2])-1,character:Number(at[3])-1};
      return [{range:{start:position,end:{...position,character:position.character+1}},message:at[4]}];
    }
    const location=/ at ([^()\n]+):(\d+):(\d+)\)$/.exec(message);
    if(location?.[1]===basename(file)){
      const position={line:Number(location[2])-1,character:Number(location[3])-1};
      return [{range:{start:position,end:{...position,character:position.character+1}},message}];
    }
    const named=symbols(text).find(item=>item.name.length>2&&message.includes(item.name));
    const origin={line:0,character:0};
    return [{range:named?.range??{start:origin,end:origin},message}];
  }
}

// Use the expanded plan for costs, but map the cursor back to the authored predicate.
export function controlHover(text:string,file:string,at:Position){
  let project:ReturnType<typeof parseProject>;
  try{project=parseProject(text,file);}
  catch{return null;} // Diagnostics cover incomplete or invalid documents.
  const doc=parseDocument(text);
  const offset=text.split('\n',at.line).reduce((sum,line)=>sum+line.length+1,at.character);
  for(const plan of project.plans)for(const control of plan.controls??[]){
    const source=plan.sources?.[control.path];
    if(!source||source.file)continue;
    const step=doc.getIn(['scenarios',plan.name,...source.path.match(/[\w-]+/g)??[]],true);
    if(!isMap(step))continue;
    const pair=step.items.find(({key})=>isScalar(key)&&(key.value===control.kind||key.value===aliasFor(control.kind)));
    if(pair&&isNode(pair.key)&&isNode(pair.value)&&pair.key.range&&pair.value.range&&
        offset>=pair.key.range[0]&&offset<pair.value.range[1]){
      const peak=estimateRuntime(plan).peakDemand;
      return {contents:{kind:'plaintext',value:describeControl(control)+'\nScenario peak demand '+(peak??'unknown')+
        ' decisions · shared run limit '+decisionsPerRun+'. Frozen runs still evaluate this question.'}};
    }
  }
  return null;
}
