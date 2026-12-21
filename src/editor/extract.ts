import {existsSync,mkdirSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {isMap,isNode,isScalar,isSeq,parseDocument,Scalar,stringify,visit as visitYaml} from 'yaml';
import {parseProject} from '../journey/project.js';

/** Move a run of top-level scenario steps into flows/NAME.yaml. The expanded
 * plan must stay identical, otherwise nothing is written. */
export function extractFlow(file:string,options:{scenario:string;from:number;to:number;name:string}){
  const {scenario,from,to,name}=options;
  if(!/^[A-Za-z_][\w-]*$/.test(name))throw Error('Use letters, digits, - and _ in the flow name');
  const flow=join(dirname(file),'flows',name+'.yaml');
  if(existsSync(flow))throw Error('flows/'+name+'.yaml already exists');
  const text=readFileSync(file,'utf8');
  const before=parseProject(text,file,scenario);
  const doc=parseDocument(text);
  const steps=doc.getIn(['scenarios',scenario,'steps'],true);
  if(!isSeq(steps))throw Error('Scenario '+scenario+' has no step list');
  if(!Number.isInteger(from)||!Number.isInteger(to)||from<1||to<from||to>steps.items.length)
    throw Error('Choose steps between 1 and '+steps.items.length);
  const nodes=steps.items.slice(from-1,to);
  const moved=nodes.map((node,index)=>{
    if(!isNode(node))return node;
    const value=node.toJS(doc);
    // Keep scalar styles and comments. Resolve aliases before moving their
    // step since the corresponding anchor may stay in the original document.
    visitYaml(node,{Alias(key,alias){
      const target=alias.resolve(doc);
      if(key===null||!isScalar(target)){
        nodes[index]=value;
        return visitYaml.BREAK;
      }
      const copy=new Scalar(target.value);
      copy.type=target.type;
      copy.comment=alias.comment;
      copy.commentBefore=alias.commentBefore;
      return copy;
    }});
    return value;
  });
  const saved=new Set<string>(),read=new Set<string>();
  (function visit(value:unknown,key?:string){
    if(typeof value==='string'){
      if(key==='save')saved.add(value);
      for(const match of value.matchAll(/(?<!\$)\$\{([A-Za-z_]\w*)\}/g))if(!saved.has(match[1]))read.add(match[1]);
    }else if(Array.isArray(value))for(const item of value)visit(item);
    else if(value&&typeof value==='object')for(const [field,item] of Object.entries(value)){
      visit(item,field);
      if(/^extract([-A-Z]|$)/.test(field)&&item&&typeof item==='object')for(const variable of Object.keys(item))saved.add(variable);
    }
  })(moved);
  const inputs=[...read];
  const content=stringify({...inputs.length&&{parameters:Object.fromEntries(inputs.map(input=>[input,'inferred']))},
    ...saved.size&&{outputs:[...saved]},steps:nodes},{lineWidth:0});
  const call=doc.createNode({use:name,...inputs.length&&{with:Object.fromEntries(inputs.map(input=>[input,'${'+input+'}']))}});
  if(!isMap(call))throw Error('Cannot create a flow call');
  steps.items.splice(from-1,to-from+1,call);
  const project=doc.toString({lineWidth:0});
  const after=parseProject(project,file,scenario,undefined,undefined,key=>key==='flows/'+name+'.yaml'?content:undefined);
  if(!isDeepStrictEqual(after.plans.map(plan=>plan.steps),before.plans.map(plan=>plan.steps)))
    throw Error('Extraction would change the plan. Choose a range without step ids (a flow call renames them), relative files or directives.');
  return {file,flow,content,project,
    write(){
      if(readFileSync(file,'utf8')!==text)throw Error('Project changed while extracting');
      mkdirSync(dirname(flow),{recursive:true});
      writeFileSync(flow,content,{flag:'wx'});
      const temporary=file+'.'+process.pid+'.tmp';
      writeFileSync(temporary,project,{flag:'wx'});
      renameSync(temporary,file);
    }};
}
