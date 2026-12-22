// Node side of the editor service: the packaged schema, flow files on disk and
// the same project checks that planning runs. Nothing here executes a step.
import {readdirSync,readFileSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {catalog} from '../schemas/index.js';
import {parseProject,summarizeControls} from '../journey/project.js';
import {reviewOfflinePlan} from '../journey/api.js';
import {blocking,type Problem} from '../journey/validate.js';
import {isMap,isNode,isScalar,parseDocument} from 'yaml';
import {aliasFor} from '../journey/yaml-keys.js';
import {estimateBillable,decisionsPerRun} from '../journey/decision-budget.js';
import {describeAction,describeControl} from '../terminal/plan.js';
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

function reviewDocument(text:string,file:string){
  const project=parseProject(text,file);
  reviewOfflinePlan(project,true);
  return project.plans.map(plan=>({plan,controls:summarizeControls(plan),peak:estimateBillable(plan).peakDemand}));
}

/** The shared project check first, so every command reports the same thing; then the schema and planner. */
export function diagnoseProject(text:string,file:string):Diagnostic[]{
  let problems:Problem[]=[];
  try{problems=parseProject(text,file).problems;}
  catch(error){problems=(error as {problems?:Problem[]}).problems??[];} // Reported below.
  const found=problems.map((problem):Diagnostic=>{
    // A flow position belongs to another document, so keep its file in the message.
    const start=problem.file?{line:0,character:0}:{line:problem.line-1,character:problem.column-1};
    return {range:{start,end:{...start,character:start.character+1}},
      ...(problem.file&&{at:{file:problem.file,line:problem.line,column:problem.column,message:problem.message}}),
      message:(problem.file?problem.file+':'+problem.line+':'+problem.column+' ':'')+problem.message,
      ...(!blocking(problem)&&{severity:2 as const})};
  });
  return problems.some(blocking)?found:[...schemaAndPlan(text,file),...found];
}

function schemaAndPlan(text:string,file:string):Diagnostic[]{
  const found=projectEditor().diagnostics(text);
  if(found.length)return found;
  try{reviewDocument(text,file);return [];}
  catch(error){
    const message=(error as Error).message;
    // Planner errors name a source position, a flow or a scenario when they can.
    const at=/^(.*?):(\d+):(\d+) (.*)$/s.exec(message);
    if(at&&at[1]===file){
      const position={line:Number(at[2])-1,character:Number(at[3])-1};
      return [{range:{start:position,end:{...position,character:position.character+1}},message:at[4]}];
    }
    if(at&&/\.ya?ml$/.test(at[1]))return [{range:{start:{line:0,character:0},end:{line:0,character:1}},message,
      at:{file:at[1],line:Number(at[2]),column:Number(at[3]),message:at[4]}}];
    const location=/ at ([^()\n]+):(\d+):(\d+)\)?(?:$|: )/.exec(message);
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
  let plans:ReturnType<typeof reviewDocument>;
  try{plans=reviewDocument(text,file);}
  catch{return null;} // Diagnostics cover incomplete or invalid documents.
  const doc=parseDocument(text);
  const offset=text.split('\n',at.line).reduce((sum,line)=>sum+line.length+1,at.character);
  for(const {plan,controls,peak} of plans)for(const item of [...controls,...plan.resolution]){
    const source='kind' in item?plan.sources?.[item.path]:item.source;
    if(!source||source.file)continue;
    const step=doc.getIn(['scenarios',plan.name,...source.path.match(/[\w-]+/g)??[]],true);
    const keys='kind' in item?[item.kind,aliasFor(item.kind)]:['ai','assert'];
    keys.push('mode','directives','instructions');
    const selected=isScalar(step)?step.range&&offset>=step.range[0]&&offset<step.range[1]:
      isMap(step)&&step.items.some(({key,value})=>isScalar(key)&&typeof key.value==='string'&&keys.includes(key.value)&&
        isNode(value)&&key.range&&value.range&&offset>=key.range[0]&&offset<value.range[1]);
    if(selected){
      const description='kind' in item?describeControl(item):describeAction(item);
      return {contents:{kind:'plaintext',value:description+'\nScenario peak demand '+(peak??'unknown')+
        ' live decision'+(peak===1?'':'s')+' · shared run limit '+decisionsPerRun+'.'}};
    }
  }
  return null;
}
