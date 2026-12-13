import {isScalar, LineCounter, parseDocument, stringify, visit} from 'yaml';
import {resolveFlows, type FlowOptions} from './flows.js';
import {checkSourceActions} from './source-actions.js';
import {fields, list, only, type Fields} from './project.js';
import {normalizeProjectKeys} from './yaml-keys.js';
import {isObject} from '../plan.js';

type NativeFlowOptions=Pick<FlowOptions,'pins'|'frozen'>;
const guidanceKeys=['directives','instructions'];
const guidance=(obj:Fields)=>guidanceKeys.some(key=>Object.hasOwn(obj,key));
const needsExpansion=(step:unknown)=>typeof step==='string'||isObject(step)&&(
  'use' in step||guidance(step)||isObject(step.ai)&&guidance(step.ai)||
  typeof step.ai==='string'&&/^\s*use\s+/i.test(step.ai));

/** Explicit file-aware boundary. The raw plan/parser and emitters never read dependencies. */
export function expandNativeApi(yaml:string, root:string, options:NativeFlowOptions={}){
  if(Buffer.byteLength(yaml)>16*1024*1024)throw Error('Native API project exceeds 16 MiB');
  const lines=new LineCounter();
  const doc=parseDocument(yaml,{lineCounter:lines,prettyErrors:false});
  const issue=doc.errors[0]??doc.warnings[0];
  if(issue){
    const {line,col}=lines.linePos(issue.pos[0]);
    throw Error('API plan:'+line+':'+col+' '+issue.code);
  }
  visit(doc,{Pair(_,pair){
    if(!isScalar(pair.key)||typeof pair.key.value!=='string')throw Error('API plan requires string mapping keys');
  }});
  const project=fields(normalizeProjectKeys(doc.toJS({maxAliasCount:50})),'project');
  const scenarios=fields(project.scenarios,'scenarios');
  const names=Object.keys(scenarios);
  if(names.length!==1)throw Error('Define one literal scenario for native API export');
  const name=names[0];
  const scenario=fields(scenarios[name],'scenario');
  const steps=list(scenario.steps,'scenario.steps');
  if(!guidance(project)&&!guidance(scenario)&&!steps.some(needsExpansion))
    return {yaml,pins:{},sources:{}};
  only(project,['version','execution','scenarios','headers',...guidanceKeys],'project');
  only(scenario,['steps','headers',...guidanceKeys],'scenario');
  checkSourceActions(doc,'API plan',lines,name);
  const expanded=resolveFlows(steps,root,{
    nativeApi:true,pins:options.pins,frozen:options.frozen,
    instructions:project.instructions as FlowOptions['instructions'],
    directives:project.directives as FlowOptions['directives'],scenario,
  });
  const resolutions=new Map(expanded.resolution.map(row=>[row.path,row]));
  let remaining=16*1024*1024;
  scenario.steps=expanded.steps.map((raw,i)=>{
    const step=fields(raw,'steps['+i+']');
    const entry=resolutions.get('steps['+i+']');
    remaining-=Buffer.byteLength(JSON.stringify(step));
    if(remaining<0)throw Error('Expanded native API project exceeds 16 MiB');
    if(!entry||typeof step.ai==='string'&&!entry.guidance.length)return step;
    const ai=typeof step.ai==='string'?{instruction:step.ai}:fields(step.ai,'ai');
    if(entry.guidance.length){
      if(ai.action==='request')throw Error('Use directives on response assertions only for native HTTP compilation');
      if(typeof ai.instruction!=='string'||!ai.instruction.trim()||entry.guidance.some(g=>!g.text.trim()))
        throw Error('Native HTTP instructions and directives must contain text');
      ai.instruction=[...entry.guidance.map(g=>g.text),ai.instruction].join('\n');
    }
    for(const key of guidanceKeys){delete step[key];delete ai[key];}
    step.ai=ai;
    return step;
  });
  for(const key of guidanceKeys){delete project[key];delete scenario[key];}
  const text=stringify(project,{lineWidth:0});
  if(Buffer.byteLength(text)>16*1024*1024)throw Error('Expanded native API project exceeds 16 MiB');
  return {yaml:text,pins:expanded.pins,sources:expanded.sources};
}
