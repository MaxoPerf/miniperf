import {childSlots} from './control.js';
import {checkScenarioFormat,editableAction,isLoopStep} from './source-actions.js';
import {CST, visit as walk, isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument, type Scalar} from 'yaml';

type Path = (string|number)[];
export interface JourneyEdit { path: Path; value: string|number|boolean|null }
export interface StepSource {
  path: Path; scenario: string; line: number; column: number; readOnly: boolean;
}

function protectedNode(node:unknown) {
  return isAlias(node) || ((isMap(node)||isSeq(node)||isScalar(node)) && !!(node.anchor||node.tag));
}

function sourceIndex(text:string,file:string) {
  const lines=new LineCounter();
  const doc=parseDocument(text,{lineCounter:lines,keepSourceTokens:true,prettyErrors:false});
  function fail(offset:number,reason:string):never {
    const {line,col}=lines.linePos(offset);
    throw Error(file+':'+line+':'+col+' '+reason);
  }
  const issue=doc.errors[0]??doc.warnings[0];
  if(issue) fail(issue.pos[0],issue.code);
  const root=doc.contents;
  if(!isMap(root)) return fail(0,'Expected a journey mapping');
  const version=root.get('version',true);
  if(version!==undefined && (!isScalar(version) || !Object.is(version.value,1)))
    return fail(version?.range?.[0]??0,'Unsupported journey version');
  const anchors=new Set<string>();
  walk(doc,(_,node)=>{
    if(isAlias(node)) {
      if(!anchors.has(node.source)) fail(node.range![0],'Unresolved alias');
    } else if((isMap(node)||isSeq(node)||isScalar(node)) && node.anchor) {
      if(anchors.has(node.anchor)) fail(node.range![0],'Ambiguous anchor');
      anchors.add(node.anchor);
    }
  });
  const scenarios=root.get('scenarios',true);
  if(!isMap(scenarios)) return fail(scenarios?.range?.[0]??0,'Expected scenarios mapping');
  const steps:StepSource[]=[];
  const locked=new Set<unknown>();
  function visit(body:unknown,path:Path,scenario:string,offset:number,inherited:boolean) {
    if(!isSeq(body)) return fail(offset,'Expected a step list');
    for(const [index,step] of body.items.entries()) {
      if(!isMap(step) && !isAlias(step) && !(isScalar(step) && editableAction(step))) return fail(body.range![0],'Expected a step mapping');
      const start=step.range![0];
      const {line,col}=lines.linePos(start);
      const stepPath=[...path,index];
      const readOnly=inherited||protectedNode(body)||protectedNode(step)||!editableAction(step);
      if(readOnly) locked.add(step);
      steps.push({path:stepPath,scenario,line,column:col,readOnly});
      if(!isMap(step)) continue;
      const childKeys=step.has('if') ? (step.has('else') ? ['then','else'] : ['then'])
        : step.has('transaction') ? ['steps']
        : isLoopStep(step)||step.has('while') ? [step.has('do')?'do':'steps'] : [];
      for(const key of childKeys) visit(step.get(key,true),[...stepPath,key],scenario,start,readOnly);
      const cases=step.get('cases',true);
      if(step.has('switch') && isMap(cases)) for(const {key,value} of cases.items) {
        if(isScalar(key) && typeof key.value==='string')
          visit(value,[...stepPath,'cases',key.value],scenario,start,readOnly||protectedNode(cases));
      }
    }
  }
  for(const {key,value} of scenarios.items) {
    if(!isScalar(key) || typeof key.value!=='string' || !key.value.trim() || !isMap(value))
      return fail(isScalar(key)?key.range![0]:0,'Expected a named scenario mapping');
    checkScenarioFormat(value,file,lines);
    visit(value.get('steps',true),['scenarios',key.value,'steps'],key.value,key.range![0],
      protectedNode(root)||protectedNode(scenarios)||protectedNode(value));
  }
  function scalar(path:Path) {
    if(!Array.isArray(path)||!path.length) throw Error('Expected a scalar path');
    let node:unknown=root;
    for(const key of path) {
      if(protectedNode(node)||locked.has(node)) throw Error('Read-only source');
      if(isMap(node)&&typeof key==='string') node=node.get(key,true);
      else if(isSeq(node)&&typeof key==='number'&&Number.isSafeInteger(key)&&key>=0) node=node.items[key];
      else throw Error('Invalid source path');
    }
    if(!isScalar(node)||protectedNode(node)||!node.range||node.range[0]===node.range[1])
      throw Error('Expected an existing editable scalar');
    return node as Scalar.Parsed;
  }
  return {listing:{file,empty:steps.length===0,steps},scalar};
}

/** One-based source coordinates. Inspection never loads external flows or evaluates expressions. */
export function inspectJourney(text:string,file='miniperf.yaml') {
  return sourceIndex(text,file).listing;
}

function encode(node:Scalar.Parsed,value:JourneyEdit['value']) {
  if(typeof value==='string') {
    if(node.type==='QUOTE_SINGLE' && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value))
      return "'"+value.replaceAll("'","''")+"'";
    if(node.type==='PLAIN' && /^[a-zA-Z_][\w.-]*$/.test(value) && !/^(?:true|false|null)$/i.test(value))
      return value;
  } else if(value!==null && typeof value!=='boolean' && !Number.isFinite(value)) {
    throw Error('Expected a finite scalar value');
  }
  const encoded=JSON.stringify(value);
  // A block scalar range includes its header comment and terminating line break.
  const token=node.srcToken;
  if(token?.type!=='block-scalar') return encoded;
  return encoded+token.props.slice(1).map(part=>CST.stringify(part)).join('');
}

/** Patch the original scalar tokens only. All paths refer to the unmodified source. */
export function editJourney(text:string,changes:JourneyEdit[]):string {
  const source=sourceIndex(text,'miniperf.yaml');
  const seen=new Set<number>();
  const edits=changes.map(({path,value})=>{
    const node=source.scalar(path);
    const [start,end]=node.range;
    if(seen.has(start)) throw Error('Duplicate scalar edit');
    seen.add(start);
    const replacement=encode(node,value);
    return {start,end,replacement:node.value===value ? text.slice(start,end) : replacement};
  }).sort((a,b)=>a.start-b.start);
  const chunks:string[]=[];
  let cursor=0;
  for(const {start,end,replacement} of edits) {
    chunks.push(text.slice(cursor,start),replacement);
    cursor=end;
  }
  const result=chunks.join('')+text.slice(cursor);
  const checked=sourceIndex(result,'miniperf.yaml');
  for(const {path,value} of changes) {
    if(checked.scalar(path).value!==value) throw Error('Unsafe YAML replacement');
  }
  return result;
}

// Rewrite only step lists on a shallow copy. Each case map must stay independent of the source.
export function rewriteChildren(row:Record<string,unknown>,rewrite:(steps:unknown[])=>unknown[]){
  let cases:Record<string,unknown>|undefined;
  for(const slot of childSlots(row)){
    if(slot.key.startsWith('cases.')){
      cases??={...row.cases as Record<string,unknown>};
      cases[slot.key.slice(6)]=rewrite(slot.steps);
    }else row[slot.key]=rewrite(slot.steps);
  }
  if(cases)row.cases=cases;
  return row;
}
