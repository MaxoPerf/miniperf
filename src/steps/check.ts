// Unknown keys of a project and of its steps: the names only, in modules that also load in a browser.
// The project check of the engine and a form in a browser use the same lists and the same words.
import {isAlias,isMap,isScalar,isSeq,LineCounter,parseDocument,type Document} from 'yaml';
import {browserActions,browserSpecKeys,browserStepKeys,childSlots,controlFields,projectKeys,protocolFields,requestKeys,
  sharedAction,sharedFields,stepHandlers,useKeys,type ActionKind} from '../journey/declarations.js';
import {judgeBlock} from '../journey/judge-types.js';
import {looksLikeQuestion} from '../journey/prompt-syntax.js';
import {normalizeProjectKeys} from '../journey/yaml-keys.js';
import {aliasFor} from '../yaml-spelling.js';

type Row=Record<string,unknown>;
/** `code` is absent when the text cannot be read at all. */
export interface NameProblem {line:number;column:number;severity:'error';code?:'unknown_key';message:string}

// One edit or swapped pair away, such as "lable" for "label", "goo" for "go" or "reqest" for "request".
export function near(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) ||
    a.length === b.length && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
}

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

export function unknownMessage(key:string,allowed:readonly string[],where=''){
  // One spelling per key: the dashed alias of a listed name is not suggested.
  const choice=allowed.filter(name=>!name.includes('-')||!allowed.includes(aliasFor(name))).find(name=>near(key,name));
  const advice=hint(key)??(choice&&'Did you mean '+choice+'?');
  const page=key==='thresholds'||key==='expect'?'failure-criteria':'journey-syntax';
  return 'Unknown key '+key+where+'.'+(advice?' '+advice:'')+' See https://miniperf.io/library/docs-'+page+'.html';
}

// Keys any step that does one thing may hold. compile writes mode, ai_fallback, heal, intent and visualIgnore.
const acting=['id','label','headers','hooks','save','sensitive','mode','ai_fallback','heal','intent','visualIgnore','directives','instructions'];
const container=['id','label','hooks'];

function allowedKeys(row:Row,kind:ActionKind):readonly string[] {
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

/** The unknown keys of a step that does one thing, of what is written under its action and of its judge. Not of a request: `checkRequest` reads that one. */
export function unknownStepKeys(row:Row,kind:ActionKind){
  const found:{at:string[];code:'unknown_key';severity:'error';message:string}[]=[];
  const unknown=(value:unknown,allowed:readonly string[],at:string[],where='')=>{
    if(!mapping(value))return;
    for(const key of Object.keys(value))if(!allowed.includes(key))found.push({at:[...at,key],code:'unknown_key',severity:'error',
      message:!at.length&&kind==='request'&&requestKeys.includes(key)?
        'Unknown key '+key+'. Indent it under request. See https://miniperf.io/library/docs-journey-syntax.html':
        unknownMessage(key,allowed,where)});
  };
  unknown(row,allowedKeys(row,kind),[]);
  const judge=(row[kind] as Row|undefined)?.judge;
  if(['request','websocket','grpc'].includes(kind)&&judge!==undefined&&!(typeof judge==='string'&&judge.includes('${')))
    for(const issue of judgeBlock.safeParse(judge).error?.issues??[])if(issue.code==='unrecognized_keys'){
      const path=issue.path.map(String),at=[kind,'judge',...path];
      for(const key of issue.keys)found.push({at:[...at,key],code:'unknown_key',severity:'error',
        message:unknownMessage(key,path.length?[]:Object.keys(judgeBlock.shape),' in '+at.join('.'))});
    }
  if(kind==='shared'){
    const action=sharedAction(row)!;
    unknown(row[action],sharedFields[action],[action],' in '+action);
  }else if(kind==='browser'&&row.action===undefined){
    const action=Object.keys(row).find(key=>(browserActions as readonly string[]).includes(key));
    if(action)unknown(row[action],browserSpecKeys,[action],' in '+action);
  }else if(kind==='websocket'||kind==='grpc')unknown(row[kind],protocolFields[kind],[kind],' in '+kind);
  return found;
}

const mapping=(value:unknown):value is Row=>!!value&&typeof value==='object'&&!Array.isArray(value);
const sentence=(value:unknown)=>typeof value==='string'&&looksLikeQuestion(value);
const question=(value:unknown)=>sentence(value)||mapping(value)&&Object.hasOwn(value,'ai');
// Written as a sentence, a question takes these beside it. They move under the question when the file is read.
const besideSentence={decide:['choices'],waitFor:['refresh','maxAttempts','timeout','interval']} as const;
const controlKind=(row:Row)=>row.switch!==undefined?'switch' as const:row.decide!==undefined?'decide' as const:row.while!==undefined?'while' as const:
  row.until!==undefined?'until' as const:question(row.if)?'if' as const:question(row.waitFor)?'waitFor' as const:undefined;
// What a step can hold when no key of it is an action, so that a misspelt action gets its hint.
const anyStepKey=[...new Set([...acting,...container,...stepHandlers.keys(),'then','else','steps','do','with'])];

function stepNames(row:Row):{at:string[];message:string}[]{
  const own=(allowed:readonly string[])=>Object.keys(row).filter(key=>!allowed.includes(key)).map(key=>({at:[key],message:unknownMessage(key,allowed)}));
  const control=controlKind(row);
  if(control){
    const moved=(control==='decide'||control==='waitFor')&&sentence(row[control])?besideSentence[control]:[];
    return own([...controlFields.common,...controlFields[control],...moved]);
  }
  // A check that is a question is a step for AI.
  if(sentence(row.assert))return own([...acting,'assert']);
  if(row.use!==undefined)return own(useKeys);
  const kinds=Object.keys(row).flatMap(key=>key==='action'?['browser' as const]:stepHandlers.get(key)??[]);
  const [kind]=kinds;
  if(kinds.length!==1||kind==='flow')return kinds.length?[]:own(anyStepKey);
  const found:{at:string[];message:string}[]=unknownStepKeys(row,kind!);
  if(kind==='request'&&mapping(row.request))for(const key of Object.keys(row.request))
    if(!requestKeys.includes(key))found.push({at:['request',key],message:unknownMessage(key,requestKeys,' in request')});
  return found;
}

/**
 * The unknown top keys of a project text and the unknown fields of its steps, with their place. It checks names only:
 * a text without a problem here can still be refused by `miniperf check`. Flow files that the text calls are not read.
 */
export function checkNames(text:string):NameProblem[]{
  const lines=new LineCounter(),doc=parseDocument(text,{lineCounter:lines,prettyErrors:false});
  const broken=(message:string,offset=0):NameProblem[]=>{
    const {line,col}=lines.linePos(offset);
    return [{line,column:col,severity:'error',message}];
  };
  if(doc.errors[0])return broken(doc.errors[0].message,doc.errors[0].pos[0]);
  let project:unknown;
  try{project=normalizeProjectKeys(doc.toJS());}catch(error){return broken((error as Error).message);}
  if(!mapping(project))return [];
  const found:NameProblem[]=[];
  const add=(path:(string|number)[],message:string)=>found.push({...locate(doc,lines,path),severity:'error',code:'unknown_key',message});
  for(const key of Object.keys(project))if(!key.startsWith('x-')&&!projectKeys.includes(key))add([key],unknownMessage(key,projectKeys,' in project'));
  const walk=(steps:unknown,path:(string|number)[])=>{
    if(!Array.isArray(steps))return;
    steps.forEach((step,index)=>{
      if(!mapping(step))return;
      const at=[...path,index];
      for(const item of stepNames(step))add([...at,...item.at],item.message);
      for(const slot of childSlots(step))walk(slot.steps,[...at,...slot.key.split('.')]);
    });
  };
  if(mapping(project.scenarios))for(const [name,scenario] of Object.entries(project.scenarios))
    if(mapping(scenario))walk(scenario.steps,['scenarios',name,'steps']);
  return found.sort((a,b)=>a.line-b.line||a.column-b.column);
}
