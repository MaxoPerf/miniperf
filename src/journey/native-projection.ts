import {runtimeRequestGrant} from './api-request-intent.js';
import {isDeepStrictEqual} from 'node:util';
import {childSlots,controlTree,controlInstruction,preparedHttpAssertion} from './control.js';
import {checkOrigin} from './api-native-plan.js';
import type {Predicate} from './predicate.js';
import {compileNativeShard} from './api-native-export.js';
import {scopeNativeDecision} from './api-native-flows.js';
import {fields,isNativeApiEngine,list,only,type Project} from './project.js';
import {runtimeInstruction,runtimeNode} from './runtime-step.js';
import {runtimeAction} from './twin.js';

const guidance=['directives','instructions'];

/** Project only the already expanded, reviewed steps. The worker must not
 * resolve files, replay inactive alternatives or derive a grant from a label. */
export function nativeProjection({project,plans}:Project,reviewedAssertions=new Map<string,Predicate>()):string|undefined {
  if(!plans.some(plan=>plan.driver!==undefined))return;
  const execution=list(project.execution,'execution');
  const [plan]=plans;
  if(plans.length!==1||!isNativeApiEngine(plan.driver)||plan.executor!=='http'||execution.length!==1||
     Object.keys(fields(project.scenarios,'scenarios')).length!==1)
    throw Error('Native drivers require one HTTP execution and one scenario');
  only(project,['version','name','execution','scenarios','headers','workspace','ai','tools','mcp',...(plan.controls?.length?['hooks']:[]),...guidance],'native HTTP project');
  only(plan.scenario,['steps','headers','thinkTime','think-time','flowSnapshot','ai',...guidance],'native HTTP scenario');
  for(const scope of [fields(project.workspace??{},'workspace'),project,plan.scenario])
    if(scope.ai!==undefined)only(fields(scope.ai,'ai'),['mode'],'native HTTP AI defaults');
  const row=fields(execution[0],'execution');
  only(row,['executor','driver','scenario','concurrency','iterations',...(plan.controls?.length?['rampUp','ramp-up']:[])],'native HTTP execution');
  const {name,concurrency,pacing,runtimeNodes}=plan;
  if(plan.browsers.length!==1||plan.browsers[0]!=='chrome'||pacing.iterations===null||
     pacing.initialConcurrency!==undefined||pacing.arrivalRate!==null||pacing.durationMs!==null)
    throw Error('Native HTTP drivers require fixed concurrency and iterations without browser selection');

  if(plan.driver==='gatling'&&!Number.isSafeInteger(pacing.rampMs))throw Error('Gatling rampUp requires whole milliseconds');

  // A native driver reads the reply of an HTTP request. A WebSocket, gRPC or tool step before a question has none it can read.
  const controls=controlTree(plan.steps,'http',plan.sources,(path,message)=>{throw Error(path+': '+plan.driver+' cannot answer this question. '+message);});
  if(!isDeepStrictEqual(controls,plan.controls??[]))throw Error('Native HTTP controls differ from the reviewed plan');
  const paths=new Set(controls.map(node=>node.path));
  let assertions=0;
  function projectSteps(items:unknown[],base:string):unknown[]{
    return items.map((value,index)=>{
      const step=fields(value,'native HTTP step');
      const path=base+'['+index+']';
      if(paths.has(path)||controls.length&&step.if!==undefined){
        const copy={...step};
        const node=controls.find(control=>control.path===path);
        if(node){
          const question=fields(step[node.kind],path+'.'+node.kind);
          copy[node.kind]={...question,ai:controlInstruction(node)};
          for(const key of guidance){delete copy[key];delete (copy[node.kind] as Record<string,unknown>)[key];}
        }
        scopeNativeDecision(copy,!!plan.sources?.[path]?.calls.length);
        const cases:Record<string,unknown[]>={};
        for(const slot of childSlots(step)){
          const children=projectSteps(slot.steps,path+'.'+slot.key);
          if(slot.key.startsWith('cases.'))cases[slot.key.slice(6)]=children;
          else copy[slot.key]=children;
        }
        if(step.switch!==undefined)copy.cases=cases;
        return copy;
      }
      if(step.request!==undefined){
        only(step,['id','label','request'],path);
        if(fields(step.request,'request').judge!==undefined)throw Error('judge is not supported by native HTTP drivers');
        checkOrigin(fields(step.request,'request').url);
        // resolveFlows prefixes unnamed calls with steps[N]. Translate those
        // prefixes to the native flow spelling without changing source paths.
        const id=typeof step.id==='string'
          ?step.id.replace(/(^|\.)steps\[(\d{1,4})\](?=\.)/g,(_,prefix,n)=>prefix+'call-'+(Number(n)+1))
          :step.id===undefined&&base==='steps'?'step-'+(index+1):step.id;
        return {id,request:step.request};
      }
      const grant=runtimeRequestGrant(step,path);
      if(grant){
        const node=runtimeNodes?.get(step);
        const expected=runtimeNode(name,path,'request','http','request',grant.request);
        if(!node||!isDeepStrictEqual(node,expected))throw Error('Invalid native HTTP request identity at '+path);
        assertions++;
        return {id:node.stepId,ai:step.ai};
      }
      only(step,['id','label','ai','mode','save',...guidance],path);
      const ai=fields(step.ai,'native HTTP runtime step');
      only(ai,['mode','action','instruction','allow','input','tools',...guidance],path+'.ai');
      const node=runtimeNodes?.get(step);
      const action=runtimeAction(ai,path);
      const expected=runtimeNode(name,path,action,'http');
      const binding=preparedHttpAssertion(step);
      if(binding){
        if(node||action!=='assert'||ai.mode!=='compiled'||binding.path!==path||step.save!==undefined)
          throw Error('Invalid compiled HTTP assertion identity at '+path);
        reviewedAssertions.set(expected.stepId,binding.predicate);
        return {id:expected.stepId,ai:{mode:'compiled',action,instruction:ai.instruction,directives:ai.directives}};
      }
      if(ai.mode!=='runtime'||!node||node.stepId!==expected.stepId||node.path!==path||node.mode!==action)
        throw Error('Invalid native HTTP runtime identity at '+path);
      assertions++;
      const {allow,input,tools}=ai;
      return {id:node.stepId,save:step.save,
        ai:{mode:'runtime',action,instruction:runtimeInstruction(ai),allow,input,tools}};
    });
  }
  const steps=projectSteps(plan.steps,'steps');
  if(!assertions&&!controls.length&&!reviewedAssertions.size||assertions!==(runtimeNodes?.size??0))
    throw Error('Native HTTP drivers require runtime steps matching the prepared plan');

  // JSON is a literal YAML subset. Never turn a non-finite header value into
  // a null header removal or alter payload text through block scalar folding.
  const yaml=JSON.stringify({
    version:1,headers:project.headers,hooks:project.hooks,tools:project.tools,mcp:project.mcp,
    execution:[{executor:'http',scenario:name,concurrency,iterations:pacing.iterations,...(pacing.rampMs&&{rampUp:row.rampUp??row['ramp-up']})}],
    scenarios:{[name]:{headers:plan.scenario.headers,
      thinkTime:plan.scenario.thinkTime,'think-time':plan.scenario['think-time'],steps}}
  },(_,value)=>{
    if(typeof value==='number'&&!Number.isFinite(value))throw Error('Invalid native HTTP number');
    return value;
  });
  compileNativeShard(yaml,plan.driver,10000,undefined,undefined,reviewedAssertions);
  return yaml;
}
