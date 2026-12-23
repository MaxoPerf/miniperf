import {rewriteChildren} from './edits.js';
import {certainFlowCall} from './prompt-source.js';
import {readdirSync,existsSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {isAlias,isMap,isNode,isScalar,isSeq,parseDocument,visit,type Node} from 'yaml';
import {readBundleFile} from './bundle.js';
import {aliases,bindFlow,readUse,type Directive} from './flows.js';
import {describePins,hashBytes,readSnapshot,saveSnapshot,type Pins} from './flow-storage.js';
import {cachedSources} from './flow-sources.js';
import {replaceProject,replacePin} from './pin-flows.js';
import {parseProject} from './project.js';
import {aliasFor,normalizeFlowKeys} from './yaml-keys.js';

type Fields=Record<string,unknown>;
type StepPath=(string|number)[];
const record=(value:unknown):value is Fields=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const normalize=(steps:unknown[])=>(normalizeFlowKeys({steps}) as {steps:unknown[]}).steps;

function open(input:string,scenario:string){
  const file=resolve(input),root=dirname(file);
  const read=()=>readBundleFile(root,basename(file),16*1024*1024);
  const bytes=read();
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const doc=parseDocument(text,{prettyErrors:false});
  if(doc.errors.length||doc.warnings.length||!isMap(doc.getIn(['scenarios',scenario],true)))throw Error('Select one scenario in a valid YAML project');
  const alternate=aliasFor('flowSnapshot');
  const pinKey=doc.hasIn(['scenarios',scenario,alternate])?alternate:'flowSnapshot';
  const previous=doc.getIn(['scenarios',scenario,pinKey]);
  const before=previous===undefined?undefined:readSnapshot(root,previous).pins;
  const cached=cachedSources(root);
  // A pinned scenario is rewritten against its reviewed bytes, never newer ones.
  const source=(key:string)=>before&&Object.hasOwn(before,key)?before[key].content:cached(key);
  const plan=(yaml:string)=>parseProject(yaml,file,scenario,undefined,undefined,source).plans[0];
  return {file,root,read,bytes,text,doc,scenario,pinKey,previous,before,source,plan};
}
type Project=ReturnType<typeof open>;

// Replace consecutive steps in place, then require the same expansion, modes and guidance.
function splice(project:Project,path:StepPath,count:number,items:unknown[]){
  const {doc,text,scenario}=project;
  const at=path.at(-1) as number;
  const full=['scenarios',scenario,...path.slice(0,-1)];
  const list=doc.getIn(full,true);
  if(!isSeq(list)||!list.items[at])throw Error('Unknown step');
  const nodes=list.items.slice(at,at+count) as Node[];
  for(const [index,node] of nodes.entries()){
    if(!isNode(node))throw Error('Unsupported step');
    visit(node,(_,child)=>{
      if(isAlias(child)||isNode(child)&&(child.anchor||child.tag))throw Error('Replace aliases and anchors before rewriting these steps');
      if(isNode(child)&&child.commentBefore&&!(index===0&&child===node))throw Error('Move comments out of the replaced steps first');
    });
  }
  const start=nodes[0].range![0],end=nodes.at(-1)!.range![1];
  const old=text.slice(start,end),tail=/\s*$/.exec(old)![0];
  const lineStart=text.lastIndexOf('\n',start-1)+1;
  const prefix=text.slice(lineStart,start);
  const separator=list.flow?', ':(text.includes('\r\n')?'\r\n':'\n')+' '.repeat(Math.max(0,prefix.lastIndexOf('-')))+'- ';
  if(!list.flow&&!/^ *- +$/.test(prefix))throw Error('Put each replaced step on its own list line');
  if(!items.length)throw Error('A flow call without steps cannot be rewritten');
  const result=text.slice(0,start)+items.map(item=>JSON.stringify(item)).join(separator)+tail+text.slice(end);
  const expected=doc.toJS({maxAliasCount:50});
  let target=expected;
  for(const key of full)target=target[key];
  target.splice(at,count,...items);
  const check=parseDocument(result,{prettyErrors:false});
  if(check.errors.length||check.warnings.length||!isDeepStrictEqual(check.toJS({maxAliasCount:50}),expected))throw Error('Unsafe step edit');
  // Authored mode and guidance keys are folded into ai and the resolution below.
  const bare=(step:unknown):unknown=>{
    if(!record(step))return step;
    const result={...step};
    if('ai' in result){delete result.mode;delete result.directives;delete result.instructions;}
    return rewriteChildren(result,steps=>steps.map(bare));
  };
  const meaning=(yaml:string)=>{
    const plan=project.plan(yaml);
    return {plan,value:[plan.steps.map(bare),plan.resolution.map(r=>[r.path,r.mode,r.guidance.map(g=>g.text)])]};
  };
  const was=meaning(text),now=meaning(result);
  if(!isDeepStrictEqual(was.value,now.value))throw Error('This edit would change the expanded steps, modes or guidance');
  return {updated:result,pins:now.plan.flowPins};
}

// Keep a pinned scenario pinned to exactly what it still uses.
function repin(project:Project,updated:string,pins:Pins){
  const {scenario,pinKey,before,previous}=project;
  if(!before)return {updated,snapshot:null,pins};
  if(Object.keys(pins).length){
    const {snapshot}=describePins(pins);
    return {updated:snapshot===previous?updated:replacePin(updated,scenario,pinKey,snapshot),snapshot,pins};
  }
  const doc=parseDocument(updated,{prettyErrors:false});
  const node=doc.getIn(['scenarios',scenario],true);
  const pair=isMap(node)&&!node.flow?node.items.find(item=>isScalar(item.key)&&item.key.value===pinKey):undefined;
  if(!pair||!isScalar(pair.value))throw Error('Remove '+pinKey+' from a block-style scenario');
  const start=updated.lastIndexOf('\n',(pair.key as Node).range![0])+1;
  const end=updated.indexOf('\n',(pair.value as Node).range![1]-1);
  return {updated:updated.slice(0,start)+updated.slice(end<0?updated.length:end+1),snapshot:null,pins};
}

function review(project:Project,edit:{updated:string;pins:Pins},details:Fields){
  const next=repin(project,edit.updated,edit.pins);
  const revision=hashBytes(JSON.stringify([basename(project.file),hashBytes(project.bytes),project.scenario,hashBytes(next.updated)]));
  return {project,...next,summary:{scenario:project.scenario,...details,snapshot:next.snapshot,revision}};
}

// ---- detach -------------------------------------------------------------

function stepPath(value:string):StepPath{
  if(!/^steps\[\d+\](?:\.(?:steps|then|else|do|cases\.(?!(?:__proto__|prototype|constructor)\[)[A-Za-z_][\w-]{0,62})\[\d+\])*$/.test(value))
    throw Error('Select a step such as steps[0] or steps[1].then[0]');
  return [...value.matchAll(/([\w-]+)|\[(\d+)\]/g)].map(([,key,index])=>key??Number(index));
}

function detached(input:string,scenario:string,step:string){
  const project=open(input,scenario);
  const path=stepPath(step);
  const node=project.doc.getIn(['scenarios',scenario,...path],true);
  let call:unknown=isNode(node)?node.toJSON():undefined;
  const plan=project.plan(project.text);
  // A `use` sentence is not a call, so it is never rewritten into one.
  const named=(text:string)=>{
    const use=readUse(text),name='flows/'+String(use?.use)+'.yaml';
    return use&&(certainFlowCall(text)||plan.flowPins[name]||existsSync(join(project.root,name)))?use:undefined;
  };
  if(typeof call==='string')call=named(call);
  else if(record(call)&&typeof call.ai==='string'){const use=named(call.ai);if(use){const {ai:_,...rest}=call;call={...rest,...use};}}
  if(!record(call)||typeof call.use!=='string')throw Error('Select a flow call to detach');
  if(call.use.includes('://'))throw Error('Detach needs a local flow. Copy the pinned source into flows/ first.');
  const key=localKey(call.use,plan.flowPins);
  const content=plan.flowPins[key]?.content;
  if(content===undefined)throw Error('Cannot find the selected flow source');
  const flow=normalizeFlowKeys(parseDocument(content).toJS({maxAliasCount:0})) as Fields;
  const bound=bindFlow(flow,call.with??{},aliases(flow,call.save));
  const rebase=(ref:string)=>join(ref.startsWith('flows/')?'.':dirname(key),ref).split('\\').join('/');
  const directives=(value:Fields):Directive[]=>[
    ...((value.instructions??[]) as string[]).map(ref=>({file:ref})),...((value.directives??[]) as Directive[])];
  const inherited=[...directives(flow).map(item=>typeof item==='string'?item:{file:rebase(item.file)}),...directives(call)];
  const mode=call.mode??flow.mode;
  const prefix=(typeof call.id==='string'?call.id:step)+'.';
  function move(item:unknown):unknown{
    let next=typeof item==='string'?named(item)??item:item;
    // A plain sentence has no place for what it inherits, so it becomes an ai step.
    if(typeof next==='string'&&(inherited.length||mode!==undefined))next={ai:next};
    if(!record(next))return next;
    if(typeof next.ai==='string'){const use=named(next.ai);if(use){const {ai:_,...rest}=next;next={...rest,...use};}}
    const result={...next as Fields};
    const isCall=typeof result.use==='string';
    if(isCall){
      const ref=result.use as string;
      if(!/^[\w -]+$/.test(ref))result.use=rebase(ref);
    }
    const own=directives(result).map(entry=>typeof entry==='string'?entry:{file:rebase(entry.file)});
    delete result.instructions;delete result.directives;
    const all=(isCall||'ai' in result)?[...inherited,...own]:own;
    if(all.length)result.directives=all;
    if(mode!==undefined&&('ai' in result||isCall)&&result.mode===undefined)result.mode=mode;
    if(typeof result.id==='string'&&!isCall)result.id=prefix+result.id;
    return rewriteChildren(result,steps=>steps.map(move));
  }
  return review(project,splice(project,path,1,bound.map(move)),{step,flow:key,steps:bound.length});
}

function localKey(ref:string,pins:Pins){
  const key=/^[\w -]+$/.test(ref)?'flows/'+ref+'.yaml':join(ref).split('\\').join('/');
  if(!Object.hasOwn(pins,key))throw Error('Cannot find the selected flow source');
  return key;
}

// ---- suggestions --------------------------------------------------------

// Match a flow step against an authored one, capturing ${parameter} values.
function capture(template:unknown,value:unknown,args:Map<string,unknown>,fixed:Set<string>):boolean{
  const bind=(name:string,found:unknown)=>{
    if(args.has(name))return isDeepStrictEqual(args.get(name),found);
    args.set(name,found);return true;
  };
  if(typeof template==='string'){
    const names:string[]=[];
    const pattern=template.split(/\$\{([A-Za-z_]\w*)\}/).map((part,index)=>{
      if(index%2&&!fixed.has(part)){names.push(part);return '(.+?)';}
      return (index%2?'${'+part+'}':part).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    }).join('');
    if(!names.length)return template===value;
    if(names.length===1&&template==='${'+names[0]+'}')return bind(names[0],value);
    const match=typeof value==='string'&&new RegExp('^'+pattern+'$','s').exec(value);
    return !!match&&names.every((name,index)=>bind(name,match[index+1]));
  }
  if(Array.isArray(template))return Array.isArray(value)&&value.length===template.length&&template.every((item,i)=>capture(item,value[i],args,fixed));
  if(record(template))return record(value)&&isDeepStrictEqual(Object.keys(template).sort(),Object.keys(value).sort())&&
    Object.keys(template).every(key=>capture(template[key],value[key],args,fixed));
  return Object.is(template,value);
}

function candidates(input:string,scenario:string){
  const project=open(input,scenario);
  const folder=join(project.root,'flows');
  const names=existsSync(folder)?readdirSync(folder,{withFileTypes:true}).filter(e=>e.isFile()&&/^[\w -]+\.yaml$/.test(e.name)).map(e=>e.name.slice(0,-5)).sort().slice(0,128):[];
  const steps=normalize(project.doc.toJS({maxAliasCount:50}).scenarios[scenario].steps);
  const found:(ReturnType<typeof review>)[]=[];
  let covered=0;
  // Longest flows first, so a whole journey wins over its fragments.
  const flows=names.flatMap(name=>{
    try {
      const bytes=project.source('flows/'+name+'.yaml')??readBundleFile(project.root,'flows/'+name+'.yaml',limit).toString('utf8');
      const flow=normalizeFlowKeys(parseDocument(bytes).toJS({maxAliasCount:0})) as Fields;
      return Array.isArray(flow.steps)&&flow.steps.length>1?[{name,flow,steps:flow.steps as unknown[]}]:[];
    } catch {return [];}
  }).sort((a,b)=>b.steps.length-a.steps.length);
  const taken=new Set<number>();
  for(const {name,flow,steps:template} of flows){
    const fixed=new Set<string>(Array.isArray(flow.outputs)?flow.outputs as string[]:[]);
    for(const step of template)if(record(step)&&typeof step.save==='string')fixed.add(step.save);
    for(let from=0;from+template.length<=steps.length&&found.length<16;from++){
      if(template.some((_,i)=>taken.has(from+i)))continue;
      const args=new Map<string,unknown>();
      if(!template.every((step,i)=>capture(step,steps[from+i],args,fixed)))continue;
      const call={use:name,...(args.size?{with:Object.fromEntries(args)}:{})};
      try {
        found.push(review(project,splice(project,['steps',from],template.length,[call]),
          {flow:name,from,count:template.length,parameters:[...args.keys()].sort()}));
      } catch {continue;} // Not equivalent (guidance, mode, types): never suggest it.
      for(let i=0;i<template.length;i++)taken.add(from+i);
      covered++;
    }
  }
  return {project,found:found.sort((a,b)=>Number((a.summary as Fields).from)-Number((b.summary as Fields).from))};
}
const limit=1_048_576;

// ---- public -------------------------------------------------------------

/** Review only. Lists equivalent flow calls, or previews detaching one call. No source text. */
export function previewFlowRewrite(file:string,scenario:string,detach?:string){
  if(detach!==undefined)return detached(file,scenario,detach).summary;
  return {scenario,suggestions:candidates(file,scenario).found.map(item=>item.summary)};
}

/** Local review only: the proposed project text. */
export function compareFlowRewrite(file:string,scenario:string,detach?:string){
  if(detach!==undefined){const item=detached(file,scenario,detach);return {...item.summary,before:item.project.text,after:item.updated};}
  const {found}=candidates(file,scenario);
  return {scenario,suggestions:found.map(item=>({...item.summary,before:item.project.text,after:item.updated}))};
}

export async function applyFlowRewrite(file:string,scenario:string,revision:string,detach?:string){
  const items=detach===undefined?candidates(file,scenario).found:[detached(file,scenario,detach)];
  const item=items.find(candidate=>candidate.summary.revision===revision);
  if(!item)throw Error('Project or flow revision changed. Review the current preview.');
  const {project,updated,pins,snapshot}=item;
  if(snapshot){
    await saveSnapshot(project.root,pins);
    parseProject(updated,project.file,scenario);
  }
  replaceProject(project.file,updated,project.bytes,project.read);
  return item.summary;
}
