import {normalizePromptStep} from './prompt-source.js';
import {parse,stringify} from 'yaml';
import {childSlots,controlNode,preparedControl} from './control.js';
import {flowCallSite,frozenReference,readUse} from './flows.js';
import {describePins,hashBytes,saveSnapshot} from './flow-storage.js';
import {fields,parseProject,type Fields,type Journey,type Project} from './project.js';
import {normalizeFlowKeys} from './yaml-keys.js';

type Edit={expanded:Fields;actions?:Fields[]};
type Call={file:string;children:Map<string,Call>;edits:Map<string,Edit>;changed:boolean};
const mapping=(value:unknown):value is Fields=>!!value&&typeof value==='object'&&!Array.isArray(value);
const directives=(row:Fields)=>[
  ...(row.instructions as string[]??[]).map(file=>({file})),
  ...(row.directives as (string|{file:string})[]??[]),
];

// A frozen flow that writes an invocation-local decision must keep its call
// boundary. Two calls to the same source can have different reviewed actions.
export function freezeScopedCalls(bundle:Project,plan:Journey,pins:Map<object,Fields[]>){
  const tree:Call={file:'',children:new Map(),edits:new Map(),changed:false};
  const calls=new Map<string[],Call>();
  function invocation(stack:string[]):Call {
    if(!stack.length)return tree;
    const known=calls.get(stack);
    if(known)return known;
    const site=flowCallSite(stack);
    if(!site)throw Error('Missing reviewed flow invocation.');
    const node:Call={file:stack.at(-1)!,children:new Map(),edits:new Map(),changed:false};
    invocation(site.parent).children.set(site.path,node);
    calls.set(stack,node);
    return node;
  }
  function collect(steps:unknown[],base:string){
    for(const [index,row] of steps.entries()){
      if(!mapping(row))continue;
      const path=base+'['+index+']';
      const source=plan.sources?.[path];
      if(!source)throw Error('Missing reviewed source for '+path);
      const call=invocation(source.calls);
      const actions=pins.get(row);
      const control=controlNode(row,path);
      const pinControl=control?.mode==='compile-on-run'&&preparedControl(row)?.mode==='compiled' ||
        control?.mode==='auto'&&preparedControl(row)?.mode==='runtime';
      if(actions||pinControl||source.file.startsWith('maxoperf://')&&row.ai!==undefined)
        call.edits.set(source.path,{expanded:row,actions});
      if(actions||pinControl)for(let stack=source.calls;stack.length;stack=flowCallSite(stack)!.parent)invocation(stack).changed=true;
      for(const slot of childSlots(row))collect(slot.steps,path+'.'+slot.key);
    }
  }
  collect(plan.steps,'steps');
  const authored=plan.scenario.steps as unknown[];
  const guidance=[...directives(fields(bundle.project.workspace??{},'workspace')),...directives(bundle.project),...directives(plan.scenario)];
  const available={...plan.flowPins};
  const reference=frozenReference(bundle.root);
  function rebase(row:Fields,file:string){
    const fromFile=(ref:string)=>reference(ref,file,'instruction').key;
    if(Array.isArray(row.instructions))row.instructions=row.instructions.map(fromFile);
    if(Array.isArray(row.directives))row.directives=row.directives.map(item=>mapping(item)?{file:fromFile(String(item.file))}:item);
    return row;
  }
  function render(call:Call,steps:unknown[],base='steps'):unknown[] {
    return steps.flatMap((raw,index):unknown[]=>{
      const path=base+'['+index+']';
      const child=call.children.get(path);
      if(child){
        const row=typeof raw==='string'?readUse(raw)!:{...fields(raw,path)};
        if(typeof row.ai==='string'){
          Object.assign(row,readUse(row.ai));
          delete row.ai;
        }
        let name=child.file;
        if(child.changed){
          const flow=fields(normalizeFlowKeys(parse(available[name].content,{maxAliasCount:0})),name);
          flow.steps=render(child,flow.steps as unknown[]);
          const content=stringify(rebase(flow,name),{lineWidth:0,aliasDuplicateObjects:false});
          const sha256=hashBytes(content);
          name='frozen-flow-'+sha256+'.yaml';
          if(available[name]&&available[name].content!==content)throw Error('Frozen flow name conflict.');
          available[name]={content,sha256};
          if(row.sha256!==undefined)row.sha256=sha256;
        }
        row.use=/^[a-z][a-z0-9+.-]*:/i.test(name)?name:'./'+name;
        return [rebase(row,call.file)];
      }
      const edit=call.edits.get(path);
      const source=edit?normalizePromptStep(raw,path):raw;
      if(!mapping(source))return [raw];
      const row=rebase({...source},call.file);
      if(edit){
        const control=controlNode(edit.expanded,path);
        if(control){
          const question={...fields(row[control.kind],control.kind),mode:preparedControl(edit.expanded)!.mode};
          row[control.kind]=question;
          if(row.mode==='compile-on-run'||row.mode==='auto')delete row.mode;
        }else{
        if(edit.actions&&'request' in edit.actions[0])return edit.actions;
        const pinned=typeof edit.expanded.ai==='string'?{}:fields(edit.expanded.ai,'reviewed AI');
        const original:Fields=typeof source.ai==='string'?{instruction:source.ai}:{...fields(source.ai,'ai')};
        // Keep original parameter expressions, output names and guidance.
        // A pinned remote flow can infer legacy runtime action and mode from
        // its source kind. Its local copy must state that resolved choice.
        const keys=edit.actions?['mode','action','compiled','tools','input','data','formInputs']:['mode','action'];
        for(const key of keys){
          if(Object.hasOwn(pinned,key))original[key]=pinned[key];
          else delete original[key];
        }
        row.ai=original;
        }
      }
      if(mapping(row.ai))row.ai=rebase({...row.ai},call.file);
      for(const slot of childSlots(source)){
        const body=render(call,slot.steps,path+'.'+slot.key);
        if(slot.key.startsWith('cases.'))row.cases={...fields(row.cases,'cases'),[slot.key.slice(6)]:body};
        else row[slot.key]=body;
      }
      return [row];
    });
  }
  // Compiler tool grants have been pruned by the time the copy is written.
  return async()=>{
    plan.scenario.steps=render(tree,authored);
    if(guidance.length)plan.scenario.directives=guidance;
    // Keep only used sources, including their transitive instructions and pages.
    const rebuilt=parseProject(stringify(bundle.project,{lineWidth:0}),bundle.file,plan.name,undefined,undefined,
      key=>available[key]?.content);
    const used=rebuilt.plans[0].flowPins;
    for(const [key,pin] of Object.entries(used))
      if(pin.sha256!==available[key]?.sha256)throw Error('Frozen flow dependency differs from the reviewed source.');
    await saveSnapshot(bundle.root,used);
    plan.scenario.flowSnapshot=describePins(used).snapshot;
  };
}
