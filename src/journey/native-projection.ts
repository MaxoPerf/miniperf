import {apiNativePlan} from './api-native-plan.js';
import {fields,isNativeApiEngine,list,only,type Project} from './project.js';
import {runtimeInstruction,runtimeNode} from './runtime-step.js';

const guidance=['directives','instructions'];

// Keep the managed broker origin identical to the authority used by every
// native HTTP client. In particular, reject alternate spellings of IPv4.
function checkOrigin(value:unknown){
  const url=typeof value==='string'?value:'';
  const origin=URL.parse(url)?.origin;
  if(!origin||origin.length>2048||origin.includes('*')||url.match(/^https?:\/\/[^/?#]+/)?.[0]!==origin)
    throw Error('Native HTTP requests require a literal canonical HTTP(S) origin');
}

/** Project only the already expanded, reviewed steps. The worker must not
 * resolve files, replay inactive alternatives or derive a grant from a label. */
export function nativeProjection({project,plans}:Project):string|undefined {
  if(!plans.some(plan=>plan.driver!==undefined))return;
  const execution=list(project.execution,'execution');
  const [plan]=plans;
  if(plans.length!==1||!isNativeApiEngine(plan.driver)||plan.executor!=='http'||execution.length!==1||
     Object.keys(fields(project.scenarios,'scenarios')).length!==1)
    throw Error('Native drivers require one HTTP execution and one scenario');
  only(project,['version','name','execution','scenarios','headers','workspace','ai',...guidance],'native HTTP project');
  only(plan.scenario,['steps','headers','flowSnapshot','ai',...guidance],'native HTTP scenario');
  for(const scope of [fields(project.workspace??{},'workspace'),project,plan.scenario])
    if(scope.ai!==undefined)only(fields(scope.ai,'ai'),['mode'],'native HTTP AI defaults');
  const row=fields(execution[0],'execution');
  only(row,['executor','driver','scenario','concurrency','iterations'],'native HTTP execution');
  const {name,concurrency,pacing,runtimeNodes}=plan;
  if(plan.browsers.length!==1||plan.browsers[0]!=='chrome'||pacing.iterations===null||
     pacing.initialConcurrency!==undefined||pacing.arrivalRate!==null||pacing.durationMs!==null||pacing.rampMs!==0)
    throw Error('Native HTTP drivers require fixed concurrency and iterations without browser selection');

  let assertions=0;
  const steps=plan.steps.map((value,index)=>{
    const step=fields(value,'native HTTP step');
    const path='steps['+index+']';
    if(step.request!==undefined){
      only(step,['id','request'],path);
      checkOrigin(fields(step.request,'request').url);
      // resolveFlows prefixes unnamed calls with steps[N]. Translate those
      // prefixes to the native flow spelling without changing source paths.
      const id=typeof step.id==='string'
        ?step.id.replace(/(^|\.)steps\[(\d{1,4})\](?=\.)/g,(_,prefix,n)=>prefix+'call-'+(Number(n)+1))
        :step.id===undefined?'step-'+(index+1):step.id;
      return {id,request:step.request};
    }
    only(step,['id','ai','mode',...guidance],path);
    const ai=fields(step.ai,'native HTTP assertion');
    only(ai,['mode','action','instruction',...guidance],path+'.ai');
    const node=runtimeNodes?.get(step);
    const expected=runtimeNode(name,path,'assert','http');
    if(ai.mode!=='runtime'||ai.action!=='assert'||!node||node.stepId!==expected.stepId||
       node.path!==path||node.mode!=='assert')
      throw Error('Invalid native HTTP runtime assertion identity at '+path);
    assertions++;
    return {id:node.stepId,ai:{mode:'runtime',action:'assert',instruction:runtimeInstruction(ai)}};
  });
  if(!assertions||assertions!==runtimeNodes?.size)
    throw Error('Native HTTP drivers require runtime assertions matching the prepared plan');

  // JSON is a literal YAML subset. Never turn a non-finite header value into
  // a null header removal or alter payload text through block scalar folding.
  const yaml=JSON.stringify({
    version:1,headers:project.headers,
    execution:[{executor:'http',scenario:name,concurrency,iterations:pacing.iterations}],
    scenarios:{[name]:{headers:plan.scenario.headers,steps}}
  },(_,value)=>{
    if(typeof value==='number'&&!Number.isFinite(value))throw Error('Invalid native HTTP number');
    return value;
  });
  apiNativePlan(yaml);
  return yaml;
}
