import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {parseDocument} from 'yaml';
import {z} from 'zod';
import {createProvider} from '../journey/provider.js';
import {decisionsPerStep,decisionsPerRun} from '../journey/decision-budget.js';
import {runtimeNode} from '../journey/runtime-step.js';
import {aiDebugSchemas,debugSchemas,debugTags} from '../schemas/mcp-debug.js';
import {compiledTwin} from '../journey/twin.js';
import {normalizeProjectKeys} from '../journey/yaml-keys.js';
import {parseProject} from '../journey/project.js';
import {executeProject} from '../journey/engine.js';
import {checkedRequest as fetchPage,retryPolicy} from '../journey/http.js';
import {resetNames} from '../journey/variables.js';
import {checkedOrigin,checkedRequest} from './local-run.js';
import type {AssistantService} from './service.js';

const css=z.string().regex(/^[.#]?[A-Za-z][A-Za-z0-9_-]{0,63}$/);
const element=z.strictObject({css});
const fallback=z.strictObject({locators:z.array(z.union([
  z.strictObject({by:z.literal('css'),value:css}),
  z.strictObject({by:z.literal('id'),value:z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)})
])).min(1).max(100)});
const target=z.union([element,fallback]);
const variable=z.string().regex(/^[A-Za-z]\w{0,47}$/);
type DebugAI={origin:string;model:string};
const instruction=z.string().trim().min(1).max(512);
export const reviewedStep=z.union([
  z.strictObject({ai:z.strictObject({mode:z.literal('runtime'),instruction,action:z.enum(['act','assert']).default('assert')})}),
  z.strictObject({ai:z.strictObject({mode:z.literal('runtime'),instruction,action:z.literal('read')}),save:variable.optional()}),
  z.strictObject({ai:z.strictObject({mode:z.literal('runtime'),instruction,action:z.literal('type'),input:z.string().max(128).regex(/^[^$]*$/)})}),
  z.strictObject({request:z.strictObject({
    url:z.string(),method:z.literal('GET').optional(),status:z.int().min(100).max(599).optional(),
    retry:retryPolicy.optional(),cookies:z.literal(false).optional(),followRedirects:z.literal(false).optional(),
    extract:z.record(variable,z.string().regex(/^\$\.[A-Za-z]\w{0,47}$/)).optional(),
    'extract-jsonpath':z.record(variable,z.string().regex(/^\$\.[A-Za-z]\w{0,47}$/)).optional()
  })}),
  z.strictObject({go:z.string()}),
  z.strictObject({click:target}),
  z.strictObject({storeText:target,save:variable}),
  z.strictObject({assertText:z.union([element.extend({expected:z.string().max(128)}),fallback.extend({expected:z.string().max(128)})])})
]);
const pinned=z.strictObject({
  id:z.string().min(1).max(128).optional(),
  ai:z.strictObject({mode:z.enum(['compiled','auto']).optional(),instruction,action:z.enum(['act','assert','read']).optional(),compiled:z.unknown()}),
  save:variable.optional()
});

// Reuse the runner's intent and child-ID checks. Every expanded action must
// independently pass the same narrow fixture policy as a handwritten step.
function expand(steps:unknown[]){
  const ids=new Set<string>();
  const reviewed:z.infer<typeof reviewedStep>[]=[];
  const positions:number[]=[];
  const pins:{step:number;parent:string;child:string|number}[]=[];
  for(const [index,raw] of steps.entries()){
    const parsed=pinned.safeParse(raw);
    if(!parsed.success){
      reviewed.push(reviewedStep.parse(raw));
      positions.push(index);
      continue;
    }
    const {ai,id='steps['+index+']',save}=parsed.data;
    const children=compiledTwin(ai,save,ai.mode,id);
    if(!children||ids.has(id)||reviewed.length+children.length>20)throw Error();
    ids.add(id);
    for(const [i,child] of children.entries()){
      reviewed.push(reviewedStep.parse(save===undefined?child.action:{...child.action,save}));
      positions.push(index);
      pins.push({step:reviewed.length,parent:id,child:child.id??i+1});
    }
  }
  if(reviewed.length>20)throw Error();
  return {reviewed,positions,pins};
}
const source=z.strictObject({
  version:z.literal(1).optional(),name:z.string().optional(),
  scenarios:z.record(z.string().regex(/^[A-Za-z]\w{0,63}$/),z.strictObject({
    browser:z.literal('chrome').optional(),steps:z.array(z.unknown()).min(1).max(20)
  }))
});
class DebugError extends Error {}
type AIStatus=z.infer<typeof aiDebugSchemas.journey_ai_debug_status.output>;
type Status=Omit<AIStatus,'receipts'>&Partial<Pick<AIStatus,'receipts'>>;
type Structure=z.infer<typeof debugSchemas.journey_debug_snapshot.output>;
type Control=z.infer<typeof debugSchemas.journey_debug_control.input>;
function action(s:z.infer<typeof reviewedStep>):Status['action']{
  return 'ai'in s?'ai':'request'in s?'request':'go'in s?'go':'click'in s?'click':'storeText'in s?'storeText':'assertText';
}

function readStructure({selector,tags}:{selector?:string;tags:typeof debugTags}){
  const nodes:Structure['nodes']=[];
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_ELEMENT);
  let node=walker.nextNode() as Element|null;
  while(node&&nodes.length<128){
    const tag=tags.find(tag=>tag===node!.localName)??'other';
    let depth=0;
    for(let parent=node.parentElement;parent&&parent!==document.body;parent=parent.parentElement)depth++;
    nodes.push({tag,depth,target:!!selector&&node.matches(selector),
      visible:node.checkVisibility({visibilityProperty:true})&&node.getClientRects().length>0,
      disabled:node.matches(':disabled,[aria-disabled="true"]'),
      ...(tag==='details'&&{expanded:node.hasAttribute('open')})});
    node=walker.nextNode() as Element|null;
  }
  return {nodes,truncated:node!==null};
}

// Scripted fixtures can replace page globals. Keep the inspector in a
// separate JS world and pass the approved selector as data.
async function inspectPage(page:import('playwright-core').Page,selector:string|undefined,scripts:boolean){
  const input={selector,tags:debugTags};
  if(!scripts)return page.evaluate(readStructure,input);
  const cdp=await page.context().newCDPSession(page);
  try{
    const {frameTree}=await cdp.send('Page.getFrameTree');
    const {executionContextId}=await cdp.send('Page.createIsolatedWorld',{
      frameId:frameTree.frame.id,worldName:'MiniPerf inspector'
    });
    const {result,exceptionDetails}=await cdp.send('Runtime.callFunctionOn',{
      executionContextId,functionDeclaration:readStructure.toString(),
      arguments:[{value:input}],returnByValue:true
    });
    if(exceptionDetails)throw new DebugError('Browser snapshot unavailable.');
    return result.value as ReturnType<typeof readStructure>;
  }finally{await cdp.detach().catch(()=>{});}
}

// The one reviewed-step policy, shared by the paused debugger and the load operator.
export function checkSteps(reviewed:z.infer<typeof reviewedStep>[],origin:string,ai:boolean){
    const names=new Set<string>();
    let opened=false;
    for(const s of reviewed){
      if('request'in s||'go'in s){
        const url='go'in s?s.go:s.request.url;
        checkedRequest({url},origin);
        if(!/^\/[a-zA-Z0-9_./-]*$/.test(new URL(url).pathname))throw Error();
        if('go'in s)opened=true;
        else{
          s.request.cookies=false;
          s.request.followRedirects=false;
          for(const name of resetNames(Object.keys({...s.request.extract,...s.request['extract-jsonpath']})))names.add(name);
        }
      }else{
        if(!opened)throw Error();
        if('ai'in s&&!ai)throw Error();
        if('save'in s&&s.save)names.add(resetNames([s.save])[0]);
        if('assertText'in s){
          const value=s.assertText.expected;
          if(value.includes('$')&&(!/^\$\{[A-Za-z]\w*\}$/.test(value)||!names.has(value.slice(2,-1))))throw Error();
        }
      }
      if(names.size>32)throw Error();
    }
    return names;
}
async function review(service:AssistantService,path:string,origin:string,assets?:readonly string[],ai?:DebugAI){
  try{
    const file=await service.debugSource(path);
    const doc=parseDocument(file.text,{prettyErrors:false});
    if(doc.errors.length||doc.warnings.length)throw Error();
    // Reject source references before resolving any project dependencies.
    const project=source.parse(normalizeProjectKeys(doc.toJS({maxAliasCount:0})));
    if(Object.keys(project.scenarios).length!==1)throw Error();
    const [scenario]=Object.values(project.scenarios);
    const {reviewed,positions,pins}=expand(scenario.steps);
    const maxStepAttempts=reviewed.reduce((n,s)=>n+('request' in s?s.request.retry?.attempts??1:1),0);
    if(maxStepAttempts>20)throw Error();
    scenario.steps=reviewed;
    const names=checkSteps(reviewed,origin,!!ai);
    const digest=createHash('sha256').update(JSON.stringify([file.path,file.text,origin,assets,ai])).digest('hex');
    const bundle=parseProject(JSON.stringify(project),file.path);
    bundle.plans[0].scenario.browser={name:'chrome',timeout:'5s'};
    if(ai){
      const plan=bundle.plans[0];
      // Preserve original runtime indices after expanding pins. Bind the same path
      // identities as compileSteps without reading workspace compilation locks.
      plan.runtimeNodes=new Map();
      for(const [i,s] of reviewed.entries()){
        if('ai'in s)plan.runtimeNodes.set(plan.steps[i] as object,runtimeNode(plan.name,'steps['+positions[i]+']',s.ai.action));
      }
      if(!plan.runtimeNodes.size)throw Error();
    }
    return {bundle,digest,steps:reviewed,pins,maxStepAttempts,names,assets,origin,ai};
  }catch{throw new DebugError('Expected one workspace scenario with 1–20 approved fixture GET or Chrome steps including retries. Check paths, variables and selectors. Accepted steps: request: {url, status?, extract?: {name: "$.field"}}, go: "<url>", click: {css}, storeText: {css} with save, assertText: {css, expected}. Selectors are one #id, .class or tag.');}
}

function launch(plan:Awaited<ReturnType<typeof review>>,parent:AbortSignal){
  const stop=new AbortController();
  const deadline=AbortSignal.timeout(120000);
  const signal=AbortSignal.any([parent,deadline,stop.signal]);
  const {steps,names,assets,origin,ai}=plan;
  const scripts=assets!==undefined;
  const cache=new Map<string,{body:string;contentType:string}>();
  const policy=scripts
    ? "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' "+origin+"; style-src 'unsafe-inline' "+origin+
      "; connect-src "+origin+"; worker-src 'none'; form-action 'none'; base-uri 'none'"
    : "sandbox; default-src 'none'; form-action 'none'; base-uri 'none'";
  const status:Status={schemaVersion:'1.0.0',sessionId:randomUUID(),revision:1,state:'pausing',
    step:1,total:steps.length,action:action(steps[0]),variables:[],samples:[],...(ai&&{receipts:[]})};
  const snapshot=()=>structuredClone(status);
  const transition=(state:Status['state'])=>{status.state=state;status.revision++;};
  let release:(()=>void)|undefined;
  let notify!:()=>void;
  const ready=new Promise<void>(resolve=>{notify=resolve;});
  let code:string|undefined;
  let navigation:string|undefined;
  let structure:Structure|undefined;
  function inspect(revision:number){
    if(signal.aborted||status.state!=='paused'||!structure||revision!==status.revision||
       structure.revision!==revision)throw new DebugError('Refresh status and use the latest paused browser revision after a go step.');
    return structuredClone(structure);
  }
  const maxResponseBytes=1048576;
  // The route handler may still be waiting on HTTP when Chrome gives up.
  const downloads=new AbortController();
  const downloadSignal=AbortSignal.any([signal,downloads.signal]);
  const get=(url:string)=>fetchPage({url,cookies:false,followRedirects:false,status:200},
    {signal:downloadSignal,cookies:new Map(),headers:{},maxResponseBytes});
  async function loadAssets(){
    for(const path of assets??[]){
      const url=origin+path;
      if(cache.has(url)) continue;
      const response=await get(url);
      downloadSignal.throwIfAborted();
      const contentType=response.headers['content-type']?.split(';')[0].trim().toLowerCase();
      const allowed=path.endsWith('.json')?['application/json']:path.endsWith('.css')?['text/css']:
        ['application/javascript','text/javascript'];
      if(!allowed.includes(contentType))throw Error('Unexpected debug asset type');
      cache.set(url,{contentType,body:response.body});
    }
  }
  async function run(){
    const directory=await mkdtemp(join(tmpdir(),'mp-step-'));
    try{
      await executeProject(plan.bundle,{
        directory,signal,maxResponseBytes,
        provider:ai?createProvider({provider:'local',model:ai.model,endpoint:ai.origin+'/v1',signal}):undefined,
        onRuntimeReceipt({outcome,reasonCode,decisions,aiMs,actionMs}){
          status.receipts?.push({step:status.step,outcome,reasonCode,decisions,aiMs,actionMs});
        },
        sample({sampleKind,outcome,responseCode,elapsedMs}){
          if(sampleKind==='request')code=responseCode;
          if(sampleKind==='step'){
            status.samples.push({step:status.step,outcome,elapsedMs,...(code?{responseCode:code}:{})});
            code=undefined;
          }
        },
        debug:{
          scripts,
          async fixture(page){
            page.once('close',()=>downloads.abort());
            // Only reviewed navigation triggers native HTTP. Page requests can
            // read the preloaded assets but can never cause another asset GET.
            await page.context().route('**/*',async route=>{
              try{
                const req=route.request();
                if(req.method()!=='GET'||req.frame()!==page.mainFrame())return await route.abort();
                if(!req.isNavigationRequest()){
                  const asset=cache.get(req.url());
                  if(!asset)return await route.abort();
                  return await route.fulfill({...asset,headers:{
                    'access-control-allow-origin':'*','x-content-type-options':'nosniff'
                  }});
                }
                if(!navigation||req.url()!==navigation)return await route.abort();
                const url=navigation;
                navigation=undefined;
                await loadAssets();
                const response=await get(url);
                await route.fulfill({body:response.body,contentType:'text/html; charset=utf-8',
                  headers:{'content-security-policy':policy}});
              }catch{await route.abort().catch(()=>{});}
            });
          },
          async beforeStep(index,page){
            const s=steps[index];
            status.step=index+1;
            status.action=action(s);
            delete status.matches;
            status.revision++;
            const spec='click'in s?s.click:'assertText'in s?s.assertText:'storeText'in s?s.storeText:undefined;
            let selector:string|undefined;
            if(page&&spec){
              const choices='css' in spec?[spec.css]:spec.locators.map(item=>item.by==='id'?'#'+item.value:item.value);
              for(const choice of choices){
                selector=choice;
                status.matches=await page.locator(choice).count();
                if(status.matches)break;
              }
            }
            signal.throwIfAborted();
            if(status.state==='pausing'){
              // Capture once, before releasing the pause to the client. Never run
              // agent expressions or accept selectors beyond the approved step.
              const tree=page&&navigation===undefined&&page.url()!=='about:blank'
                ?await inspectPage(page,selector,scripts):undefined;
              signal.throwIfAborted();
              transition('paused');
              structure=tree&&{...tree,schemaVersion:'1.0.0',sessionId:status.sessionId,step:status.step,revision:status.revision};
              notify();
              await new Promise<void>(resolve=>{
                release=resolve;
                signal.addEventListener('abort',resolvePause,{once:true});
              });
              signal.removeEventListener('abort',resolvePause);
              release=undefined;
              structure=undefined;
            }
            signal.throwIfAborted();
            navigation='go'in s?s.go:undefined;
          },
          afterStep(scope){
            navigation=undefined;
            status.variables=[...names].filter(name=>Object.hasOwn(scope,name)).map(name=>({
              name,type:scope[name]===null?'null':Array.isArray(scope[name])?'array':typeof scope[name]
            }));
          }
        }
      });
    }finally{
      downloads.abort();
      cache.clear();
      await rm(directory,{force:true,recursive:true});
    }
  }
  function resolvePause(){release?.();}
  function finish(ok:boolean){
    structure=undefined;
    transition(deadline.aborted?'expired':signal.aborted?'cancelled':ok?'passed':'failed');
    notify();
  }
  const done=run().then(()=>finish(true),()=>finish(false));
  const active=()=>['running','paused','pausing'].includes(status.state);
  async function control({revision,command}:Control){
    if(revision!==status.revision||!active()||signal.aborted)throw new DebugError('Refresh status before controlling an active session.');
    if(command==='cancel'){
      stop.abort();
      await done;
    }else if(command==='pause'&&status.state==='running')transition('pausing');
    else if((command==='step'||command==='resume')&&status.state==='paused'){
      transition(command==='step'?'pausing':'running');
      resolvePause();
    }else throw new DebugError('Command unavailable in this state.');
    return snapshot();
  }
  return {ai,id:status.sessionId,ready,active,control,snapshot,inspect,done};
}

export function registerBrowserDebug(server:McpServer,service:AssistantService,origin:string,paths?:readonly string[],config?:DebugAI){
  const assets=paths?.slice();
  origin=checkedOrigin(origin);
  const parent=new AbortController();
  let current:ReturnType<typeof launch>|undefined;
  let starting=false;
  const previous=server.server.onclose;
  server.server.onclose=()=>{parent.abort();previous?.();};
  function session(id:string,ai?:DebugAI){
    if(!current||current.id!==id||current.ai!==ai)throw new DebugError('Unknown session.');
    return current;
  }
  async function reply<T extends Status|Structure>(fn:()=>Promise<T>){
    try{
      const structuredContent=await fn();
      return {structuredContent,content:[{type:'text' as const,text:JSON.stringify(structuredContent)}]};
    }catch(error){
      return {isError:true,content:[{type:'text' as const,text:error instanceof DebugError?error.message:'Debug request unavailable.'}]};
    }
  }
  server.registerTool('journey_debug_snapshot',{
    description:'Inspect up to 128 page elements at the current paused revision after go. Includes tag, depth, visibility, disabled state, details expansion and reviewed selector matches. No text or values.',
    inputSchema:debugSchemas.journey_debug_snapshot.input,outputSchema:debugSchemas.journey_debug_snapshot.output
  },async({sessionId,revision})=>reply(async()=>session(sessionId,current?.ai).inspect(revision)));
  function register(ai?:DebugAI){
    const prefix=ai?'journey_ai_debug_':'journey_debug_';
    const {journey_debug_start:start,journey_debug_control:control,journey_debug_status:status}=ai?{
      journey_debug_start:aiDebugSchemas.journey_ai_debug_start,journey_debug_control:aiDebugSchemas.journey_ai_debug_control,
      journey_debug_status:aiDebugSchemas.journey_ai_debug_status
    }:debugSchemas;
    server.registerTool(prefix+'start',{
      description:(ai?'Include explicit runtime AI steps with the configured local vision provider. ':'')+'Review one local fixture journey and pause before step 1. Offline Chrome and literal GET only. Step through inline compiled actions in order. '+(assets?'JavaScript enabled. ':'Scripts disabled. ')+'Expires after two minutes.',
      inputSchema:start.input,outputSchema:start.output
    },async({path},extra)=>reply(async()=>{
      if(starting||current?.active())throw new DebugError('A session is already pending.');
      starting=true;
      try{
        const signal=AbortSignal.any([parent.signal,extra.signal]);
        const {digest,steps,pins,maxStepAttempts}=await review(service,path,origin,assets,ai);
        const answer=await server.server.elicitInput({mode:'form',
          message:'Allow one two-minute debug run? Fixture GET only. Offline Chrome. '+
            (assets?'Run JavaScript from this trusted fixture. The first go fetches these assets once. '+JSON.stringify(assets.map(path=>origin+path))+'. ':'Scripts disabled. ')+
            (ai?'Send masked screenshots, visible page content and instructions to '+ai.origin+'/v1/chat/completions (model '+ai.model+'). '+
              'Allow runtime decisions including clicks, scrolling and typing. Up to '+decisionsPerStep+' per AI step and '+decisionsPerRun+' per session. Use public fixture data only. ':'')+
            'Share variable names, types, timings, selector counts and a redacted page structure with visibility and control states. '+JSON.stringify({path,digest,steps,maxStepAttempts,...(pins.length?{pins}:{})}),
          requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Approve once'}},required:['confirm']}
        },{signal});
        if(answer.action!=='accept'||answer.content?.confirm!==true)throw new DebugError('Debug declined.');
        const checked=await review(service,path,origin,assets,ai);
        if(checked.digest!==digest)throw new DebugError('Project changed after review.');
        signal.throwIfAborted();
        current=launch(checked,signal);
        await current.ready;
        return current.snapshot();
      }finally{starting=false;}
    }));
    server.registerTool(prefix+'control',{
      description:'Step once, resume, pause before the next step, or cancel. Use the latest status revision. Poll status after dispatch.',
      inputSchema:control.input,outputSchema:control.output
    },async(input)=>reply(()=>session(input.sessionId,ai).control(input)));
    server.registerTool(prefix+'status',{
      description:'Read the current step, selector match count, samples and variable names and types. No raw values.',
      inputSchema:status.input,outputSchema:status.output
    },async({sessionId})=>reply(async()=>session(sessionId,ai).snapshot()));
  }
  register();
  if(config){
    const endpoint=checkedOrigin(config.origin);
    if(endpoint===origin)throw new DebugError('Use a separate local model origin.');
    register({origin:endpoint,model:config.model});
  }
}
