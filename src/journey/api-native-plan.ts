import {LineCounter,parseDocument} from 'yaml';
import {redactProviderText} from '../assistant/provider.js';
import {redactEvidenceText} from '../evidence.js';
import {startURL} from './starter.js';
import {aiJson} from './ai-json.js';
import {parsePacing} from './pacing.js';
import {fields,list,only,positive,type Fields} from './project.js';
import {checkSourceActions} from './source-actions.js';
import {runtimeAction} from './twin.js';
import {normalizeProjectKeys} from './yaml-keys.js';

export interface ApiNativePlan {
  scenario:string;
  users:number;
  iterations:number;
  steps:Array<{
    id:string;
    method:string;
    url:string;
    status:number;
    assertions:Array<{id:string;instruction:string}>;
  }>;
}

function request(value:unknown,where:string) {
  const spec=fields(value,where);
  only(spec,['method','url','status','followRedirects'],where);
  if(spec.followRedirects!==undefined&&spec.followRedirects!==false)
    throw Error(where+'.followRedirects must be false. Native API exports check the direct response.');
  const {method='GET',url,status}=spec;
  if(typeof method!=='string'||!/^(GET|POST|PUT|DELETE)$/i.test(method))
    throw Error(where+'.method must be GET, POST, PUT or DELETE');
  if(typeof url!=='string'||!/^https?:\/\/[^/]/i.test(url)||/[\s\\#\x00-\x1f\x7f]/.test(url)||
      url.includes('${')||/^https?:\/\/[^/?]*@/i.test(url))
    throw Error(where+'.url must be a literal HTTP(S) URL without credentials or fragments');
  try {startURL(url);}
  catch {throw Error(where+'.url must be a public HTTP(S) URL without sensitive parameters');}
  // Omitting status in the journey engine accepts a range of responses. An
  // emitter enforcing a single code must never silently narrow that to 200.
  if(typeof status!=='number'||!Number.isInteger(status)||status<100||status>599)
    throw Error(where+'.status must be an explicit integer from 100 to 599');
  return {method:method.toUpperCase(),url,status};
}

function assertion(step:Fields,where:string) {
  only(step,['id','mode','ai'],where);
  if(typeof step.ai==='string'&&/^\s*use\s+/i.test(step.ai))
    throw Error(where+': flow shorthand is unsupported. Use ai.instruction for literal text.');
  const ai=typeof step.ai==='string'?{instruction:step.ai}:fields(step.ai,where+'.ai');
  only(ai,['mode','action','instruction'],where+'.ai');
  if((step.mode!==undefined&&step.mode!=='runtime')||
     (ai.mode===undefined?step.mode:ai.mode)!=='runtime')
    throw Error(where+': set mode: runtime for an API assertion');
  if(runtimeAction(ai,where)!=='assert')throw Error(where+': API runtime requires action: assert');
  const {instruction}=ai;
  if(typeof instruction!=='string'||!instruction.trim()||instruction.length>2000||
     instruction.includes('${')||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(instruction))
    throw Error(where+'.ai.instruction must be literal, non-empty text of at most 2000 characters');
  try {
    if(redactProviderText(redactEvidenceText(instruction))!==instruction)throw Error();
    aiJson(instruction,new Set(),65536);
  }
  catch {throw Error(where+'.ai.instruction must contain only public text');}
  return instruction;
}

/** Validate the complete source before any native emitter runs. Do not expand
 * flows or load referenced files while parsing untrusted project text. */
export function apiNativePlan(yaml:string):ApiNativePlan {
  const lines=new LineCounter();
  const doc=parseDocument(yaml,{prettyErrors:false,lineCounter:lines});
  const issue=doc.errors[0]??doc.warnings[0];
  if(issue){
    const {line,col}=lines.linePos(issue.pos[0]);
    throw Error('API plan:'+line+':'+col+' '+issue.code);
  }
  const project=fields(normalizeProjectKeys(doc.toJS({maxAliasCount:50})),'project');
  only(project,['version','execution','scenarios'],'project');
  if(project.version!==1)throw Error('API plan requires version: 1');
  const execution=list(project.execution,'execution');
  if(execution.length!==1)throw Error('API plan requires exactly one execution');
  const row=fields(execution[0],'execution[0]');
  only(row,['executor','scenario','concurrency','iterations'],'execution[0]');
  if(row.executor!=='http')throw Error('API plan requires executor: http');
  const users=positive(row.concurrency===undefined?1:row.concurrency,'concurrency',10000);
  const iterations=parsePacing(row).iterations??1;
  const {scenario}=row;
  const scenarios=fields(project.scenarios,'scenarios');
  if(typeof scenario!=='string'||!scenario.trim()||scenario.length>128||/[\x00-\x1f\x7f]/.test(scenario)||
     scenario.includes('${')||Object.keys(scenarios).length!==1||!Object.hasOwn(scenarios,scenario))
    throw Error('Define one literal scenario matching execution[0].scenario (1–128 characters)');
  checkSourceActions(doc,'API plan',lines,scenario);
  const source=fields(scenarios[scenario],'scenario');
  only(source,['steps'],'scenario');
  const actions=list(source.steps,'scenario.steps');
  if(!actions.length||actions.length>10000)throw Error('API plan requires 1–10000 steps');
  if(!Number.isSafeInteger(users*iterations*actions.length))
    throw Error('Total step count must be a safe integer');
  const steps:ApiNativePlan['steps']=[];
  const ids=new Set<string>();
  for(const [index,item] of actions.entries()){
    const where='steps['+index+']';
    const step=fields(item,where);
    const {id='step-'+(index+1)}=step;
    if(typeof id!=='string'||!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(id)||ids.has(id))
      throw Error(where+': invalid or duplicate step id');
    ids.add(id);
    if(step.ai!==undefined){
      const latest=steps.at(-1);
      if(!latest)throw Error(where+': API assertions require a preceding request');
      latest.assertions.push({id,instruction:assertion(step,where)});
    }else{
      only(step,['id','request'],where);
      steps.push({id,...request(step.request,where+'.request'),assertions:[]});
    }
  }
  return {scenario,users,iterations,steps};
}
