import {isScalar, LineCounter, parseDocument, stringify, visit} from 'yaml';
import {childSlots,controlTree} from './control.js';
import {resolveFlows, type FlowOptions} from './flows.js';
import {checkSourceActions} from './source-actions.js';
import {fields, list, only, type Fields} from './project.js';
import {expandShortForms,normalizeProjectKeys,projectBaseURL,withBaseURL} from './yaml-keys.js';
import {isObject} from '../plan.js';
import {readBundleFile} from './bundle.js';
import {parseDatasetCsv} from './variables.js';

type NativeFlowOptions=Pick<FlowOptions,'pins'|'frozen'>;
// Expanded plans go through source validation again. Encode every flow name
// together so generated locals cannot collide with an authored destination.
export function scopeNativeDecision(step:Fields,inFlow:boolean){
  if(step.decide!==undefined&&typeof step.save==='string')
    step.save=step.save.replace(/^flow\./,'flow.native.');
  function reference(value:string){
    if(!inFlow&&/^\s*\$\{flow\._\d+\./.test(value))throw Error('Cannot read a generated flow destination');
    return value.replace(/^(\s*\$\{)flow\./,'$1flow.native.');
  }
  if(typeof step.if==='string')step.if=reference(step.if);
  else if(isObject(step.if)){
    const key=step.if.expression!==undefined?'expression':'actual';
    const value=step.if[key];
    if(typeof value==='string')step.if={...step.if,[key]:reference(value)};
  }
}

const guidanceKeys=['directives','instructions'];
const guidance=(obj:Fields)=>guidanceKeys.some(key=>Object.hasOwn(obj,key));
const needsExpansion=(step:unknown):boolean=>typeof step==='string'||isObject(step)&&(
  'use' in step||('mode' in step&&('ai' in step||['if','switch','decide','waitFor','while','until'].some(key=>key in step)))||guidance(step)||isObject(step.ai)&&(guidance(step.ai)||'mode' in step.ai)||
  ['if','switch','decide','waitFor','while','until'].some(key=>key in step)||
  typeof step.ai==='string'&&/^\s*use\s+/i.test(step.ai)||childSlots(step).some(slot=>slot.steps.some(needsExpansion)));

// Inline dataset files so the parser and the emitters stay file-free.
function inlineDatasets(project:Fields,root:string):boolean {
  if(!isObject(project.datasets))return false;
  let remaining=16*1024*1024,changed=false;
  for(const spec of Object.values(project.datasets)){
    if(!isObject(spec)||spec.file===undefined)continue;
    const {file}=spec;
    if(spec.rows!==undefined||typeof file!=='string'||!file.endsWith('.csv')||file.includes('${'))
      throw Error('Native datasets require one literal .csv file or inline rows');
    const bytes=readBundleFile(root,file,remaining);
    remaining-=bytes.length;
    spec.rows=parseDatasetCsv(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    delete spec.file;
    changed=true;
  }
  return changed;
}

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
  const short=expandShortForms(project);
  const baseURL=projectBaseURL(project.baseURL);
  delete project.baseURL;
  const addressed=(items:unknown[])=>baseURL===undefined?items:withBaseURL(items,baseURL);
  const data=inlineDatasets(project,root);
  const scenarios=fields(project.scenarios,'scenarios');
  const names=Object.keys(scenarios);
  if(names.length!==1)throw Error('Define one literal scenario for native API export');
  const name=names[0];
  const scenario=fields(scenarios[name],'scenario');
  const steps=list(scenario.steps,'scenario.steps');
  if(!guidance(project)&&!guidance(scenario)&&!('ai' in project)&&!('ai' in scenario)&&!steps.some(needsExpansion)){
    // Everything behind this reader sees only the long form.
    const rewritten=data||short||baseURL!==undefined;
    scenario.steps=addressed(steps);
    return {yaml:rewritten?stringify(project,{lineWidth:0}):yaml,pins:{},sources:{},hasControls:controlTree(steps,'http').length>0};
  }
  only(project,['version','execution','scenarios','headers','datasets','tools','mcp','ai',...guidanceKeys],'project');
  only(scenario,['steps','headers','thinkTime','think-time','ai',...guidanceKeys],'scenario');
  const projectAI=fields(project.ai??{},'project.ai');
  const scenarioAI=fields(scenario.ai??{},'scenario.ai');
  only(projectAI,['mode'],'project.ai');
  only(scenarioAI,['mode'],'scenario.ai');
  checkSourceActions(doc,'API plan',lines,name);
  const expanded=resolveFlows(steps,root,{
    nativeApi:true,pins:options.pins,frozen:options.frozen,mode:projectAI.mode as FlowOptions['mode'],
    instructions:project.instructions as FlowOptions['instructions'],
    directives:project.directives as FlowOptions['directives'],scenario:{...scenario,mode:scenarioAI.mode as FlowOptions['mode']},
  });
  expanded.steps=addressed(expanded.steps);
  const resolutions=new Map(expanded.resolution.map(row=>[row.path,row]));
  let remaining=16*1024*1024;
  const controls=controlTree(expanded.steps,'http',expanded.sources);
  function applyGuidance(steps:unknown[],base:string){
    for(const [i,raw] of steps.entries()){
      const path=base+'['+i+']';
      const step=fields(raw,path);
      if(controls.length)scopeNativeDecision(step,!!expanded.sources[path]?.calls.length);
      if(base==='steps'&&(remaining-=Buffer.byteLength(JSON.stringify(step)))<0)
        throw Error('Expanded native API project exceeds 16 MiB');
      for(const slot of childSlots(step))applyGuidance(slot.steps,path+'.'+slot.key);
      const entry=resolutions.get(path);
      if(!entry||typeof step.ai==='string'&&!entry.guidance.length)continue;
      const ai=typeof step.ai==='string'?{instruction:step.ai}:fields(step.ai,'ai');
      const mode=ai.mode??step.mode??'auto';
      const request=ai.action==='request'||!ai.action&&mode!=='runtime'&&typeof ai.instruction==='string'&&
        /^(GET|HEAD|POST|PUT|PATCH|DELETE) +https?:\/\//i.test(ai.instruction.trim());
      const compiledCheck=(!ai.action||ai.action==='assert')&&['compiled','compile-on-run','auto'].includes(String(mode));
      for(const key of guidanceKeys){delete step[key];delete ai[key];}
      if(entry.guidance.length){
        if(typeof ai.instruction!=='string'||!ai.instruction.trim()||entry.guidance.some(g=>!g.text.trim()))
          throw Error('Native HTTP instructions and directives must contain text');
        const guidance=entry.guidance.map(g=>g.text);
        if(request||compiledCheck){
          if(request)ai.action='request';
          ai.directives=guidance;
        }else ai.instruction=[...guidance,ai.instruction].join('\n');
      }
      step.ai=ai;
    }
  }
  applyGuidance(expanded.steps,'steps');
  scenario.steps=expanded.steps;
  for(const key of [...guidanceKeys,'ai']){delete project[key];delete scenario[key];}
  const text=stringify(project,{lineWidth:0});
  if(Buffer.byteLength(text)>16*1024*1024)throw Error('Expanded native API project exceeds 16 MiB');
  return {yaml:text,pins:expanded.pins,sources:expanded.sources,hasControls:controls.length>0};
}
