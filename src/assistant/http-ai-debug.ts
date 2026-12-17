import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isScalar,parseDocument,visit} from 'yaml';
import {z} from 'zod';
import {apiAllow} from '../journey/api-runtime.js';
import {publicText} from '../journey/api-correlation.js';
import {executeProject} from '../journey/engine.js';
import {nativeApiEngines,parseProject} from '../journey/project.js';
import {createProvider} from '../journey/provider.js';
import {runtimeNode} from '../journey/runtime-step.js';
import {normalizeProjectKeys} from '../journey/yaml-keys.js';
import {checkedOrigin,checkedRequest} from './local-run.js';

const metadata={
  id:z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/).optional(),
  label:z.string().regex(/^[\w. -]{1,80}$/).optional()
};
const runtime=z.literal('runtime');
const instruction=z.string().refine(text=>!!text.trim()&&publicText(text));
const step=z.union([
  z.strictObject({...metadata,mode:runtime.optional(),ai:z.strictObject({
    instruction,mode:runtime.optional(),action:z.enum(['act','type']),allow:apiAllow,
    input:z.string().max(2000).refine(text=>publicText(text)&&!text.includes('${')).optional()
  })}).refine(value=>(value.mode!==undefined||value.ai.mode!==undefined)&&
    (value.ai.action==='type')===(value.ai.input!==undefined)),
  z.strictObject({...metadata,mode:runtime.optional(),save:z.string().regex(/^[A-Za-z_]\w{0,63}$/).optional(),
    ai:z.strictObject({instruction,mode:runtime.optional(),action:z.literal('read')})
  }).refine(value=>value.mode!==undefined||value.ai.mode!==undefined),
  z.strictObject({...metadata,request:z.strictObject({
    url:z.string(),method:z.literal('GET').optional(),status:z.int().min(100).max(599).optional(),
    cookies:z.literal(false).optional(),followRedirects:z.literal(false).optional()
  })}),
  z.strictObject({...metadata,mode:runtime,ai:instruction.refine(text=>!/^\s*use\s+/i.test(text))}),
  z.strictObject({...metadata,mode:runtime.optional(),ai:z.strictObject({
    instruction,mode:runtime.optional(),action:z.literal('assert').optional()
  })}).refine(value=>value.mode!==undefined||value.ai.mode!==undefined)
]);
const name=z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const source=z.strictObject({
  version:z.literal(1).optional(),name:z.string().optional(),
  execution:z.tuple([z.strictObject({
    scenario:name,executor:z.literal('http'),driver:z.enum(nativeApiEngines()).optional(),concurrency:z.literal(1).optional(),iterations:z.literal(1).optional()
  })]),
  scenarios:z.record(name,z.strictObject({steps:z.array(step).min(2).max(20)}))
});

export function httpAiPlan(file:{path:string;text:string},allowedOrigin:string){
  const origin=checkedOrigin(allowedOrigin);
  try{
    // Reject shortcuts and dependencies before parseProject can resolve files.
    const doc=parseDocument(file.text,{prettyErrors:false});
    if(doc.errors.length||doc.warnings.length)throw Error();
    visit(doc,{Pair(_,pair){
      if(!isScalar(pair.key)||typeof pair.key.value!=='string')throw Error();
    }});
    const project=source.parse(normalizeProjectKeys(doc.toJS({maxAliasCount:0})));
    const [{scenario,driver}]=project.execution;
    if(Object.keys(project.scenarios).length!==1||!Object.hasOwn(project.scenarios,scenario))throw Error();
    const targets:{url:string;status?:number;maxDecisions:number}[]=[];
    const instructions:string[]=[];
    const followUps:{action:'act'|'type';origins:string[];methods:string[];calls:number;input?:string}[]=[];
    const ids=new Set<string>();
    const steps=project.scenarios[scenario].steps.map(s=>{
      if(s.id&&ids.has(s.id))throw Error();
      if(s.id)ids.add(s.id);
      if('request' in s){
        const {url,method,status}=s.request;
        const checked=checkedRequest({url,method},origin);
        if(!/^\/[a-zA-Z0-9_./-]*$/.test(new URL(url).pathname))throw Error();
        const target={url:checked.url,status};
        targets.push({...target,maxDecisions:0});
        return {request:{...target,followRedirects:false,cookies:false}};
      }
      if(!targets.length)throw Error();
      const text=typeof s.ai==='string'?s.ai:s.ai.instruction;
      targets[targets.length-1].maxDecisions++;
      instructions.push(text);
      const ai=typeof s.ai==='string'?undefined:s.ai;
      const action=ai?.action??'assert';
      if(ai&&'allow' in ai){
        // Follow-ups stay on the fixture origin that this server was granted.
        if(driver||ai.allow.origins.some(value=>value!==origin))throw Error();
        const {allow,input}=ai;
        followUps.push({action:ai.action,...allow,...(input!==undefined&&{input})});
        return {ai:{instruction:text,mode:'runtime',action,allow,...(input!==undefined&&{input})}};
      }
      if(driver&&action!=='assert')throw Error();
      return {...('save' in s&&s.save!==undefined&&{save:s.save}),ai:{instruction:text,mode:'runtime',action}};
    });
    if(!instructions.length||instructions.length>10||targets.length>10)throw Error();

    // Rebuild solely from the reviewed fields. Preserve positions for the
    // same assertion IDs as frozen replay, without loading or writing a lock.
    const bundle=parseProject(JSON.stringify({
      execution:[{scenario,driver,executor:'http',concurrency:1,iterations:1}],scenarios:{[scenario]:{steps}}
    }),file.path);
    const [plan]=bundle.plans;
    plan.runtimeNodes=new Map();
    for(const [index,s] of steps.entries()){
      if(!s.ai)continue;
      const node=runtimeNode(scenario,'steps['+index+']',s.ai.action,plan.executor);
      plan.runtimeNodes.set(plan.steps[index] as object,node);
    }
    return {bundle,driver,targets,maxRequests:targets.length+followUps.length,instructions,followUps};
  }catch{
    throw Error('HTTP AI debug requires one HTTP scenario, 1–10 literal loopback GETs and 1–10 adjacent public runtime steps.');
  }
}

export async function executeHttpAi(plan:ReturnType<typeof httpAiPlan>,ai:{origin:string;model:string},signal:AbortSignal){
  signal.throwIfAborted();
  const origin=checkedOrigin(ai.origin);
  if(origin===new URL(plan.targets[0].url).origin)throw Error('Use a separate local model origin.');
  if(typeof ai.model!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,127}$/.test(ai.model))
    throw Error('Invalid local model name.');
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(60000)]);
  const provider=createProvider({provider:'local',model:ai.model,endpoint:origin+'/v1',signal:deadline,timeoutMs:15000});
  const directory=await mkdtemp(join(tmpdir(),'mp-http-ai-'));
  let requests=0,decisions=0,failedAssertions=0;
  try{
    await executeProject(plan.bundle,{
      signal:deadline,directory,provider,maxResponseBytes:32768,
      sample:sample=>{if(sample.sampleKind==='request')requests++;},
      onRuntimeReceipt:receipt=>{
        decisions+=receipt.decisions;
        if(receipt.outcome==='assertion_failed')failedAssertions++;
      }
    });
    const passed=requests===plan.maxRequests&&decisions===plan.instructions.length&&failedAssertions===0;
    return {passed,requests,decisions,failedAssertions};
  }catch{
    if(deadline.aborted||!requests)throw Error('HTTP AI debug interrupted or unavailable.');
    return {passed:false,requests,decisions,failedAssertions};
  }finally{await rm(directory,{force:true,recursive:true});}
}
