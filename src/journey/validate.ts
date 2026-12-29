// The offline check of one project: unknown keys, request fields, profile keys and cut comments.
// parseProject collects the problems; `check`, `plan`, `compile`, `run` and `ci` decide what they stop.
import {basename} from 'node:path';
import {isAlias,isMap,isScalar,isSeq,LineCounter,parseDocument,type Document} from 'yaml';
import {near} from '../terminal/check.js';
import {isQuestion} from './control.js';
import {browserActions,browserSpecKeys,browserStepKeys,sharedFields,protocolFields} from './declarations.js';
import {providerKinds} from './gate.js';
import {checkRequest,requestKeys} from './http.js';
import {judgeBlock} from './judge-types.js';
import {InvalidJourney,parseProject,sharedAction,type ActionKind,type Fields,type Journey} from './project.js';
import {checkComments} from './source-actions.js';
import {aliasFor} from './yaml-keys.js';
import {miniperf} from '../command.js';

export interface Problem {
  line:number; column:number; message:string; severity:'error'|'warning'; code:string;
  /** Set when the position is in a flow file, not in the project. */
  file?:string;
}

/** `check`, `plan` and `compile` stop on everything except a comment that leaves a step of several words. */
export const blocking=(problem:Problem)=>problem.severity==='error'||problem.code!=='comment_cut';

export const describeProblem=(problem:Problem,file:string)=>
  (problem.file??file)+':'+problem.line+':'+problem.column+' '+problem.message;

/** A managed run must not print authored text, only where to look. */
export const problemPosition=({code,line,column,file}:Problem)=>
  'Project warning '+code+' at line '+line+', column '+column+(file?' of a flow':'')+'. Run '+miniperf+' check on this project.';

/** Position of a key or list item. A path that cannot be followed stops at the last part found. */
export function locate(doc:Document,lines:LineCounter,path:readonly (string|number)[]){
  let node:unknown=doc.contents,offset=(isMap(node)||isSeq(node))&&node.range?node.range[0]:0;
  for(const part of path){
    if(isAlias(node))node=node.resolve(doc);
    if(isMap(node)){
      const pair=node.items.find(({key})=>isScalar(key)&&(String(key.value)===String(part)||key.value===aliasFor(String(part))));
      if(!pair||!isScalar(pair.key))break;
      offset=pair.key.range?.[0]??offset;
      node=pair.value;
    }else if(isSeq(node)){
      node=node.items[Number(part)];
      if(isMap(node)||isSeq(node)||isScalar(node)||isAlias(node))offset=node.range?.[0]??offset;
      else break;
    }else break;
  }
  const {line,col}=lines.linePos(offset);
  return {line,column:col};
}

function hint(key:string){
  if(key==='vus'||key==='users')return 'Set concurrency in the execution list.';
  if(key==='url')return 'Put the address under request.url.';
  if(key==='thresholds'||key==='expect')return 'Use failure criteria: reporting with module passfail.';
}

function unknownMessage(key:string,allowed:readonly string[],where=''){
  // One spelling per key: the dashed alias of a listed name is not suggested.
  const choice=allowed.filter(name=>!name.includes('-')||!allowed.includes(aliasFor(name))).find(name=>near(key,name));
  const advice=hint(key)??(choice&&'Did you mean '+choice+'?');
  const page=key==='thresholds'||key==='expect'?'failure-criteria':'journey-syntax';
  return 'Unknown key '+key+where+'.'+(advice?' '+advice:'')+' See https://miniperf.io/library/docs-'+page+'.html';
}

/** Project, execution and scenario keys were always closed. This adds where each one is. */
export function unknownKeys(value:Fields,allowed:string[],where:string,file:string,at:(key:string)=>{line:number;column:number}){
  const unknown=Object.keys(value).filter(key=>!allowed.includes(key));
  const problems:Problem[]=unknown.map(key=>({...at(key),severity:'error',code:'unknown_key',
    message:unknownMessage(key,allowed,' in '+where)}));
  return Object.assign(new InvalidJourney(problems.map((problem,i)=>describeProblem(problem,file)+'\n'+
    where+': unsupported option '+unknown[i]+'. Supported here: '+allowed.join(', ')).join('\n')),{problems});
}

// Keys any step that does one thing may hold. compile writes mode, ai_fallback, heal, intent and visualIgnore.
const acting=['id','label','headers','hooks','save','sensitive','mode','ai_fallback','heal','intent','visualIgnore','directives','instructions'];
const container=['id','label','hooks'];

function allowedKeys(row:Fields,kind:ActionKind):readonly string[] {
  switch(kind){
    case 'transaction': return [...container,'headers','mode','directives','instructions','transaction','steps'];
    case 'loop': return [...container,'steps','do','index',...(row['for-each']!==undefined?['for-each','as']:['repeat','counter'])];
    case 'branch': return [...container,'if','then','else'];
    case 'assert': return [...container,'assert'];
    case 'resetVariables': return [...container,'resetVariables'];
    case 'shared': return [...container,'save','sensitive',sharedAction(row)!];
    case 'plugin': return [...container,'plugin','with','save','sensitive','timeout'];
    case 'call': return [...acting,'call','with'];
    case 'browser': return [...browserStepKeys,...browserActions,...(row.action===undefined?[]:browserSpecKeys)];
    default: return [...acting,kind];
  }
}

type StepProblem=Omit<Problem,'line'|'column'> & {at:(string|number)[]};

/** Parse time only. AI controls are not listed: controlTree already refuses their unknown keys. */
export function stepProblems(row:Fields,kind:ActionKind):StepProblem[] {
  if(kind==='choice'||kind==='decision'||isQuestion(row.if)||isQuestion(row.waitFor)||row.while!==undefined||row.until!==undefined)return [];
  const found:StepProblem[]=[];
  const unknown=(value:unknown,allowed:readonly string[],at:string[],where='')=>{
    if(!value||typeof value!=='object'||Array.isArray(value))return;
    for(const key of Object.keys(value))if(!allowed.includes(key))found.push({at:[...at,key],code:'unknown_key',severity:'error',
      message:!at.length&&kind==='request'&&requestKeys.includes(key)?
        'Unknown key '+key+'. Indent it under request. See https://miniperf.io/library/docs-journey-syntax.html':
        unknownMessage(key,allowed,where)});
  };
  unknown(row,allowedKeys(row,kind),[]);
  // `maxoperf` answers free runtime questions only, so it cannot judge.
  const judges=(row[kind] as {judge?:{judges?:{provider?:unknown}[]}}|undefined)?.judge?.judges;
  if(Array.isArray(judges))judges.forEach((entry,index)=>{
    const provider=entry?.provider;
    if(typeof provider==='string'&&!provider.includes('${')&&!provider.startsWith('plugin:')&&
        (provider==='maxoperf'||!providerKinds.includes(provider)))
      found.push({at:[kind,'judge','judges',String(index),'provider'],code:'invalid_request',severity:'error',
        message:'Unknown judge provider '+provider+'. Use one of '+providerKinds.filter(name=>name!=='maxoperf').join(', ')+' or plugin:PKG#ID'});
  });
  // A run reads this block after the answer arrived, so a mistake in it has to stop here.
  const judge=(row[kind] as Fields|undefined)?.judge;
  const templated=(value:unknown)=>JSON.stringify(value)?.includes('${')??false;
  if(['request','websocket','grpc'].includes(kind)&&judge!==undefined&&!(typeof judge==='string'&&templated(judge)))
    for(const issue of judgeBlock.safeParse(judge).error?.issues??[]){
      const path=issue.path.map(String),at=[kind,'judge',...path];
      if(issue.code==='unrecognized_keys')for(const key of issue.keys)
        found.push({at:[...at,key],code:'unknown_key',severity:'error',message:unknownMessage(key,path.length?[]:Object.keys(judgeBlock.shape),' in '+at.join('.'))});
      else if(!templated(path.reduce<any>((value,key)=>value?.[key],judge)))
        found.push({at,code:'invalid_request',severity:'error',message:'Invalid judge at '+at.join('.')+': '+issue.message});
    }
  if(kind==='shared'){
    const action=sharedAction(row)!;
    unknown(row[action],sharedFields[action],[action],' in '+action);
  }else if(kind==='browser'&&row.action===undefined){
    const action=Object.keys(row).find(key=>(browserActions as readonly string[]).includes(key));
    if(action)unknown(row[action],browserSpecKeys,[action],' in '+action);
  }else if(kind==='websocket'||kind==='grpc')unknown(row[kind],protocolFields[kind],[kind],' in '+kind);
  else if(kind==='request')for(const issue of checkRequest(row.request)){
    const where=['request',...issue.path.slice(0,-1)].join('.');
    found.push({at:['request',...issue.path],code:'invalid_request',severity:'error',
      message:issue.unknown?unknownMessage(issue.message,requestKeys,' in '+where):issue.message});
  }
  return found;
}

export function profileProblems(project:Fields,at:(path:string[])=>{line:number;column:number}):Problem[] {
  const profiles=project.profiles;
  if(!profiles||typeof profiles!=='object')return [];
  return Object.entries(profiles).flatMap(([name,profile])=>['execution','scenarios','reporting']
    .filter(key=>profile&&typeof profile==='object'&&Object.hasOwn(profile,key))
    .map(key=>({...at(['profiles',name,key]),severity:'error' as const,code:'invalid_profile',
      message:'Profiles set config values only. Move '+key+' out of the profile.'})));
}

const cut=(found:ReturnType<typeof checkComments>,flow?:string):Problem[]=>
  found.map(item=>({...item,code:'comment_cut',...(flow&&{file:flow})}));

export const commentProblems=(doc:Document,lines:LineCounter,text:string,file:string,scenario:string)=>
  cut(checkComments(doc,lines,text,file,scenario));

export function flowComments(plans:Journey[]):Problem[] {
  const flows=new Map(plans.flatMap(plan=>Object.entries(plan.flowPins)));
  return [...flows].flatMap(([flow,{content}])=>{
    const lines=new LineCounter();
    return cut(checkComments(parseDocument(content,{lineCounter:lines,prettyErrors:false}),lines,content,basename(flow)),flow);
  });
}

/** Text cut at `#` can leave a step that cannot load, such as `Click`. The load error then says why. */
export function explainCut(error:unknown,problems:Problem[],file:string){
  const found=sorted(problems.filter(problem=>problem.code==='comment_cut'));
  if(found.length&&error instanceof Error&&!('problems' in error))Object.assign(error,{problems:found,
    message:[...found.map(problem=>describeProblem(problem,basename(file))),error.message].join('\n')});
  return error;
}

/** The cut comment message quotes the step. A managed run's output is a saved log, so it keeps only the position. */
export function withoutAuthoredText(error:unknown){
  const {problems}=error as {problems?:Problem[]};
  if(error instanceof Error)for(const problem of problems??[])
    if(problem.code==='comment_cut')error.message=error.message.replace(/^.*Text after # is a comment\..*$/m,()=>problemPosition(problem));
  return error;
}

/** By file and position. A step repeated by several executions or flow calls is reported once. */
export function sorted(problems:Problem[]){
  const unique=new Map(problems.map(problem=>[JSON.stringify([problem.file,problem.line,problem.column,problem.message]),problem]));
  return [...unique.values()].sort((a,b)=>(a.file??'').localeCompare(b.file??'')||a.line-b.line||a.column-b.column);
}

/** Every problem of one project text. It throws only where loading the project already fails without a position. */
export function validateProject(text:string,file:string):Problem[] {
  try{return parseProject(text,file).problems;}
  catch(error){
    const {problems}=error as {problems?:Problem[]};
    if(problems)return problems;
    throw error;
  }
}
