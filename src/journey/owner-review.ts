import {createHash} from 'node:crypto';
import {childSlots,controlNode,controlInstruction,preparedControl} from './control.js';
import {runtimeInstruction} from './runtime-step.js';
import {runtimeAction,compiledTwin} from './twin.js';
import {runtimeRequestGrant} from './api-request-intent.js';
import {fields,type Fields,type Project} from './project.js';
import {literalCredential} from './public-literal.js';
import type {Predicate} from './predicate.js';

type Effect={kind:string;description:string;origin?:string};
type Operation={kind:'rule';rule:Predicate}|{kind:'actions';steps:Effect[]}|{kind:'live';instruction:string;modes:string[]};
type Owner={
  owner:string;mode:{requested?:string;effective:string;source:string;resolved?:string};
  operation:Operation|null;operationDigest:string|null;effects:Effect[];origins:string[];
};
const record=(v:unknown):v is Fields=>!!v&&typeof v==='object'&&!Array.isArray(v);
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function target(row:Fields,baseURL?:unknown){
  const go=record(row.go)?row.go.url:row.go;
  const value=record(row.request)?row.request.url:go;
  if(typeof value!=='string')return;
  const url=URL.parse(value)??(typeof baseURL==='string'?URL.parse(value,baseURL):null);
  if(!url||!['https:','http:'].includes(url.protocol)||url.username||url.password||/[{}*]/.test(url.hostname))
    throw Error('Review requires a fixed public origin');
  return url.origin;
}
function effect(action:Fields,baseURL?:unknown):Effect {
  const kind=Object.keys(action).find(k=>!['label','id','save','sensitive','hooks'].includes(k));
  if(!kind||!(/^[a-zA-Z][\w-]{0,63}$/.test(kind)))throw Error('Unsupported reviewed action');
  const origin=target(action,baseURL);
  const description=kind==='request'&&record(action.request)?String(action.request.method??'GET')+' request':kind;
  return {kind,description,...(origin&&{origin})};
}

// Keep execution attribution aligned with the reviewed direct child effects.
export function controlEffects(row:Fields,baseURL?:unknown){
  const result:{slot:string;index:number;summary:Effect}[]=[];
  for(const slot of childSlots(row))for(const [index,step] of slot.steps.entries()){
    if(!record(step))continue;
    const origin=target(step,baseURL);
    if(origin){
      const summary=effect(step,baseURL);
      result.push({slot:slot.key,index,summary:{kind:summary.kind,description:slot.key+' · '+summary.description+' ('+origin+')'}});
    }
  }
  return result;
}

// Display only checked operations and public origins. Hash the complete ordered
// operation privately so changed selectors, input values or operands invalidate consent.
export function describeOwners(plan:Project['plans'][number],local:Map<string,Fields[]>,pins?:Map<object,Fields[]>,baseURL?:unknown){
  const owners:Owner[]=[];
  const sources=new Map(plan.resolution.map(row=>[row.path,row]));
  function visit(steps:unknown[],base:string,prior?:string){
    for(const [index,value] of steps.entries()){
      const path=base+'['+index+']';
      const row=fields(value,path);
      const control=controlNode(row,path);
      const source=sources.get(path);
      const current=target(row,baseURL);
      if(current)prior=current;
      if(row.ai!==undefined||control){
        const owner=plan.name+'.'+path;
        if(!control&&!source)throw Error('Missing execution mode for '+owner);
        const scope=control?.modeSource??source?.modeSource??'default';
        const rawMode=control?.mode??source?.mode??'runtime';
        const effective=rawMode==='compile'?'compiled':rawMode;
        const mode:Owner['mode']={effective,source:scope,...(['step','ai'].includes(scope)&&{requested:effective})};
        const ai=typeof row.ai==='string'?{instruction:row.ai}:control?undefined:fields(row.ai,path);
        const prepared=control&&pins?preparedControl(row):undefined;
        const actions=pins?.get(row)??local.get(path);
        const live=effective==='runtime'||prepared?.mode==='runtime'||actions?.[0]?.runtime==='assert';
        const origins=new Set<string>();
        const effects:Effect[]=[];
        let operation:Operation|null=null,privateOperation:unknown;
        if(live){
          const request=ai?.action==='request'?runtimeRequestGrant(row,path):undefined;
          const action=control?'decide':request?'act':effective!=='runtime'?'assert':runtimeAction(ai!,path);
          const instruction=control?controlInstruction(control):runtimeInstruction(ai!);
          if(!instruction.trim()||instruction.length>2000||literalCredential(instruction)||instruction.includes('${'))
            throw Error('Live review requires static public instructions');
          const origin=request?new URL(request.request.url).origin:control&&plan.executor==='http'?(()=>{const refresh=plan.controls?.find(node=>node.path===path)?.refresh;const evidence=plan.evidenceOrigins?.get(path);return refresh?new URL(refresh.url).origin:evidence===prior?evidence:undefined;})():prior;
          if(origin)origins.add(origin);
          operation={kind:'live',modes:[action==='read'?'assert':action==='type'?'act':action],instruction};
          privateOperation=[operation,request?.request,ai?.runtimeOperation,ai?.runtimeArguments];
          if(request)effects.push(effect({request:request.request}));
          mode.resolved='runtime';
        }else{
          const rule=prepared?.predicate??actions?.[0]?.httpAssert as Predicate|undefined;
          if(rule)operation={kind:'rule',rule};
          else if(!control){
            const checked=actions??compiledTwin(ai!,row.save,effective,path)?.map(item=>item.action);
            if(checked){
              for(const step of checked){
                const summary=effect(step,baseURL);
                if(summary.origin){origins.add(summary.origin);prior=summary.origin;}
                effects.push(summary);
              }
              privateOperation=checked;
              operation={kind:'actions',steps:effects};
            }
          }
          if(operation)mode.resolved='compiled';
          if(prior)origins.add(prior);
        }
        if(control){
          effects.push(...controlEffects(row,baseURL).map(item=>item.summary));
        }
        if(pins&&!operation)throw Error('Missing reviewed operation for '+owner);
        const operationDigest=operation?digest([privateOperation??operation,control?row:undefined]):null;
        owners.push({owner,mode,operation,operationDigest,effects,origins:[...origins].sort()});
      }
      const slots=childSlots(row);
      for(const slot of slots)visit(slot.steps,path+'.'+slot.key,prior);
      if(slots.length)prior=undefined;
    }
  }
  visit(plan.steps,'steps');
  return owners;
}
