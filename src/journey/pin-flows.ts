import {locators} from './twin.js';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {basename,dirname,resolve} from 'node:path';
import {lstatSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {isMap,isScalar,parseDocument} from 'yaml';
import {parseProject} from './project.js';
import {aliasFor,normalizeFlowKeys} from './yaml-keys.js';
import {describePins,hashBytes,readSnapshot,saveSnapshot,type Pins} from './flow-storage.js';
import {readBundleFile} from './bundle.js';
import {cachedSources} from './flow-sources.js';

export function replacePin(text:string,scenario:string,pinKey:string,snapshot:string){
  const doc=parseDocument(text,{prettyErrors:false});
  const node=doc.getIn(['scenarios',scenario],true);
  for(const entry of [doc.contents,doc.get('scenarios',true),node]){
    if(!isMap(entry)||entry.anchor||entry.tag) throw Error('Flow pins require an editable scenario mapping');
  }
  if(!isMap(node)||!node.range) throw Error('Missing scenario');
  const current=node.get(pinKey,true);
  const value=JSON.stringify(snapshot);
  let result:string;
  if(current!==undefined){
    if(!isScalar(current)||!current.range||current.anchor||current.tag||
        current.type==='BLOCK_FOLDED'||current.type==='BLOCK_LITERAL') throw Error('Expected editable flowSnapshot scalar');
    const [start,end]=current.range;
    result=text.slice(0,start)+value+text.slice(end);
  }else{
    const offset=node.range[0]+(node.flow?1:0);
    const indent=text.slice(text.lastIndexOf('\n',offset-1)+1,offset);
    if(!node.flow&&!/^ *$/.test(indent)) throw Error('Unsupported scenario indentation');
    const separator=node.flow?', ':(text.includes('\r\n')?'\r\n':'\n')+indent;
    result=text.slice(0,offset)+pinKey+': '+value+separator+text.slice(offset);
  }
  const expected=doc.toJS({maxAliasCount:50});
  expected.scenarios[scenario][pinKey]=snapshot;
  const check=parseDocument(result,{prettyErrors:false});
  if(check.errors.length||check.warnings.length||!isDeepStrictEqual(check.toJS({maxAliasCount:50}),expected))
    throw Error('Unsafe flow snapshot edit');
  return result;
}

// Update only the selected locator in a copy of the reviewed map. A new
// upstream page match, prompt, or sibling element never enters the snapshot.
function repairElement(before:string,upstream:string,key:string){
  const read=(text:string)=>{
    const doc=parseDocument(text,{prettyErrors:false});
    if(doc.errors.length||doc.warnings.length||!isMap(doc.get('elements',true))||
      !isMap(doc.getIn(['elements',key],true)))throw Error('Missing or invalid page element');
    const value=doc.toJS({maxAliasCount:0});
    // Validate the grammar spelling, then copy the authored locator verbatim.
    const normalized=normalizeFlowKeys(value) as typeof value;
    const selector=normalized.elements[key];
    const fields=Object.keys(selector);
    const allowed=['css','xpath','label','placeholder','testId','id','name','linktext','text'];
    if(fields.length===1&&fields[0]==='locators'){
      const list=locators.safeParse(selector.locators);
      if(!list.success||list.data.some(({value})=>!value.trim()||value.includes('${')))
        throw Error('Expected static fallback selectors');
      return {doc,value,selector:value.elements[key]};
    }
    const valid=Object.hasOwn(selector,'role')?
      fields.every(k=>['role','name','elementId'].includes(k))&&
      (selector.elementId===undefined||/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(selector.elementId)):
      fields.length===1&&allowed.includes(fields[0]);
    if(!valid||!Object.values(selector).every(v=>typeof v==='string'&&v.trim()&&!v.includes('${')))
      throw Error('Expected a static page selector without action options');
    return {doc,value,selector:value.elements[key]};
  };
  const old=read(before),next=read(upstream);
  if(isDeepStrictEqual(old.selector,next.selector))return before;
  old.doc.setIn(['elements',key],old.doc.createNode(next.selector));
  old.value.elements[key]=next.selector;
  const updated=old.doc.toString({lineWidth:0});
  if(!isDeepStrictEqual(read(updated).value,old.value))throw Error('Unsafe page element edit');
  return updated;
}

function prepare(input:string,scenario:string,restore?:string,only?:string,element?:string){
  const file=resolve(input);
  const root=dirname(file);
  if(!scenario||realpathSync(root)!==root||!/[.]ya?ml$/i.test(file)) throw Error('Select one scenario in a local YAML project');
  const read=()=>readBundleFile(root,basename(file),16*1024*1024);
  const bytes=read();
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const doc=parseDocument(text,{prettyErrors:false});
  if(doc.errors.length||doc.warnings.length) throw Error('Invalid project YAML');
  const alternate=aliasFor('flowSnapshot');
  const pinKey=doc.hasIn(['scenarios',scenario,alternate])?alternate:'flowSnapshot';
  if(pinKey===alternate&&doc.hasIn(['scenarios',scenario,'flowSnapshot']))
    throw Error('Choose either flowSnapshot or '+alternate+', not both');
  const previous=doc.getIn(['scenarios',scenario,pinKey]);
  const before:Pins=previous===undefined?Object.create(null):readSnapshot(root,previous).pins;
  let pins:Pins;
  let elementReview:{element:string;uses:number;previousStamp:string;stamp:string}|undefined;
  if(element!==undefined){
    if(restore!==undefined||only!==undefined||previous===undefined||typeof element!=='string'||
      !/^[\p{L}\p{N}_ -]+\.[\p{L}\p{N}_ -]+$/u.test(element)||element.split('.').some(name=>name!==name.trim()||!name))
      throw Error('Select one page.element in a pinned scenario without --only or --restore');
    const [plan]=parseProject(text,file,scenario).plans;
    const matches=plan.pageUses?.filter(use=>use.target===element)??[];
    if(!matches.length)throw Error('Expected an element referenced by this scenario');
    const path=matches[0].file;
    if(plan.otherFiles?.has(path)||plan.pageUses?.some(use=>use.file===path&&use.target!==element&&use.target.split('.')[1]===element.split('.')[1]))
      throw Error('Page element is shared under another binding. Review the full file.');
    const upstream=readBundleFile(root,path,1048576);
    const fresh=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(upstream);
    const content=repairElement(before[path].content,fresh,element.split('.')[1]);
    pins={...before,[path]:{content,sha256:hashBytes(content)}};
    const updated=parseProject(text,file,scenario,undefined,undefined,pins).plans[0];
    const current=updated.pageUses?.filter(use=>use.target===element);
    if(!current||current.length!==matches.length)throw Error('Page references changed');
    elementReview={element,uses:matches.length,previousStamp:matches[0].stamp,stamp:current[0].stamp};
  }else if(only!==undefined){
    if(restore!==undefined||!only||!Object.hasOwn(before,only))
      throw Error('Select one existing pinned path without --restore');
    // Validate the old closure before reading a path from the manifest.
    parseProject(text,file,scenario);
    const bytes=readBundleFile(root,only,1048576);
    const content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    pins={...before,[only]:{content,sha256:hashBytes(bytes)}};
    // No disk fallback. A dependency graph change requires a full review.
    parseProject(text,file,scenario,undefined,undefined,pins);
  }else if(restore!==undefined){
    pins=readSnapshot(root,restore).pins;
  }else{
    const {plans}=parseProject(text,file,scenario,undefined,undefined,cachedSources(root));
    pins=plans[0].flowPins;
    for(const [path,pin] of Object.entries(pins)){
      // External identities are immutable and were verified when fetched.
      if(!path.includes('://')&&hashBytes(readBundleFile(root,path,1048576))!==pin.sha256) throw Error('Flow source changed during review');
    }
  }
  if(!Object.keys(pins).length) throw Error('The selected scenario has no flow, instruction or page map dependencies');
  const {snapshot,files}=describePins(pins);
  const updated=previous===snapshot?text:replacePin(text,scenario,pinKey,snapshot);
  if(restore!==undefined) parseProject(updated,file,scenario);
  const revision=hashBytes(JSON.stringify([basename(file),hashBytes(bytes),scenario,snapshot,restore??null,...(only===undefined?[]:[only]),...(element===undefined?[]:[{element}])]));
  const summary={scenario,...elementReview,...(only===undefined?{}:{only}),previous:typeof previous==='string'?previous:null,snapshot,revision,files,
    added:files.filter(f=>!before[f.path]).map(f=>f.path),
    removed:Object.keys(before).filter(path=>!pins[path]).sort(),
    changed:files.filter(f=>before[f.path]&&before[f.path].sha256!==f.sha256).map(f=>f.path)};
  return {file,root,pins,before,updated,summary,read,bytes};
}

/** Review only. No YAML, snapshots or compilation locks are written. */
export function previewFlowSnapshot(file:string,scenario:string,restore?:string,only?:string,element?:string){
  return prepare(file,scenario,restore,only,element).summary;
}

// Local review only. The agent surface deliberately has no source-text option.
export function compareFlowSources(file:string,scenario:string,restore?:string,only?:string,element?:string){
  const {summary,pins,before}=prepare(file,scenario,restore,only,element);
  const sources=[...summary.added,...summary.removed,...summary.changed].sort().map(path=>({
    path,before:before[path]?.content??null,after:pins[path]?.content??null
  }));
  return {...summary,sources};
}

export async function pinJourneyFlows(input:string,scenario:string,revision:string,restore?:string,only?:string,element?:string){
  const {file,root,pins,updated,summary,read,bytes}=prepare(input,scenario,restore,only,element);
  if(revision!==summary.revision) throw Error('Project or flow revision changed. Review the current preview.');
  if(summary.previous===summary.snapshot) return summary;
  if(!restore) await saveSnapshot(root,pins);
  parseProject(updated,file,scenario);
  replaceProject(file,updated,bytes,read);
  return summary;
}

export function replaceProject(file:string,updated:string,bytes:Buffer,read:()=>Buffer){
  const temp=file+'.'+randomUUID()+'.tmp';
  let created=false;
  try {
    writeFileSync(temp,updated,{flag:'wx',mode:lstatSync(file).mode&0o666});
    created=true;
    if(!bytes.equals(read())) throw Error('Project changed after review');
    renameSync(temp,file);
    created=false;
  } finally {if(created) unlinkSync(temp);}
}

/** Review one named locator in a pinned scenario without disclosing selector text. */
export function previewPageElement(file:string,scenario:string,element:string){
  if(typeof element!=='string')throw Error('Expected a page element');
  return previewFlowSnapshot(file,scenario,undefined,undefined,element);
}

/** Apply exactly the locator revision returned by previewPageElement. */
export async function pinPageElement(file:string,scenario:string,element:string,revision:string){
  if(typeof element!=='string')throw Error('Expected a page element');
  return pinJourneyFlows(file,scenario,revision,undefined,undefined,element);
}
