import {createHash} from 'node:crypto';
import {childSlots,controlMode,controlNode,controlInstruction,preparedControl,type ControlMode} from './control.js';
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
export function describeOwners(plan:Project['plans'][number],local:Map<string,Fields[]>,pins?:Map<object,Fields[]>,baseURL?:unknown,legacy?:ReadonlySet<string>){
  const owners:Owner[]=[];
  const sources=new Map(plan.resolution.map(row=>[row.path,row]));
  // Every origin the page can have before a step. Returns those it can have after the last one.
  function visit(steps:unknown[],base:string,prior:ReadonlySet<string>=new Set()):ReadonlySet<string>{
    for(const [index,value] of steps.entries()){
      const path=base+'['+index+']';
      const row=fields(value,path);
      const control=controlNode(row,path);
      const source=sources.get(path);
      const current=target(row,baseURL);
      if(current)prior=new Set([current]);
      let reviewed:Owner|undefined;
      if(row.ai!==undefined||control){
        const owner=plan.name+'.'+path;
        if(!control&&!source)throw Error('Missing execution mode for '+owner);
        const scope=control?.modeSource??source?.modeSource??'default';
        const rawMode=control?legacy?.has(path)?'runtime':controlMode(control.mode,source?.mode as ControlMode|undefined):source?.mode??'runtime';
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
          const refresh=control&&plan.controls?.find(node=>node.path===path)?.refresh;
          const evidence=plan.evidenceOrigins?.get(path);
          const read=request?[new URL(request.request.url).origin]:!control||plan.executor!=='http'?prior:
            refresh?[new URL(refresh.url).origin]:evidence&&prior.has(evidence)?[evidence]:[];
          for(const origin of read)origins.add(origin);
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
                if(summary.origin){origins.add(summary.origin);prior=new Set([summary.origin]);}
                effects.push(summary);
              }
              privateOperation=checked;
              operation={kind:'actions',steps:effects};
            }
          }
          if(operation)mode.resolved='compiled';
          for(const origin of prior)origins.add(origin);
        }
        if(control){
          effects.push(...controlEffects(row,baseURL).map(item=>item.summary));
        }
        if(pins&&!operation)throw Error('Missing reviewed operation for '+owner);
        const operationDigest=operation?digest([privateOperation??operation,control?row:undefined]):null;
        reviewed={owner,mode,operation,operationDigest,effects,origins:[...origins].sort()};
        owners.push(reviewed);
      }
      const slots=childSlots(row);
      if(!slots.length)continue;
      const keys=slots.map(slot=>slot.key);
      const walk=(start:ReadonlySet<string>)=>new Set(slots.flatMap(slot=>[...visit(slot.steps,path+'.'+slot.key,start)]));
      const mark=owners.length;
      let after=walk(prior);
      if(row.while!==undefined||row.repeat!==undefined||row['for-each']!==undefined){
        // A later pass starts where the pass before it ended.
        const again=new Set([...prior,...after]);
        if(again.size>prior.size){owners.length=mark;after=walk(again);}
        // The question of a loop is asked again after its body.
        if(reviewed?.operation?.kind==='live'&&plan.executor!=='http')
          reviewed.origins=[...new Set([...(row.while!==undefined?prior:[]),...after])].sort();
      }
      const always=row.transaction!==undefined||row.repeat!==undefined||keys.includes('else')||row.switch!==undefined&&keys.includes('otherwise');
      prior=always?after:new Set([...prior,...after]);
    }
    return prior;
  }
  visit(plan.steps,'steps');
  return owners;
}
