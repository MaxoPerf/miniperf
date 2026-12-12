import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {parseDocument} from 'yaml';
import {z} from 'zod';
import {debugSchemas,debugTags} from '../schemas/mcp-debug.js';
import {parseProject} from '../journey/project.js';
import {executeProject} from '../journey/engine.js';
import {checkedRequest as fetchPage} from '../journey/http.js';
import {resetNames} from '../journey/variables.js';
import {checkedOrigin,checkedRequest} from './local-run.js';
import type {AssistantService} from './service.js';

const css=z.string().regex(/^[.#]?[A-Za-z][A-Za-z0-9_-]{0,63}$/);
const element=z.strictObject({css});
const variable=z.string().regex(/^[A-Za-z]\w{0,47}$/);
const step=z.union([
  z.strictObject({request:z.strictObject({
    url:z.string(),method:z.literal('GET').optional(),status:z.int().min(100).max(599).optional(),
    cookies:z.literal(false).optional(),followRedirects:z.literal(false).optional(),
    extract:z.record(variable,z.string().regex(/^\$\.[A-Za-z]\w{0,47}$/)).optional()
  })}),
  z.strictObject({go:z.string()}),
  z.strictObject({click:element}),
  z.strictObject({storeText:element,save:variable}),
  z.strictObject({assertText:element.extend({expected:z.string().max(128)})})
]);
const source=z.strictObject({
  version:z.literal(1).optional(),name:z.string().optional(),
  scenarios:z.record(z.string().regex(/^[A-Za-z]\w{0,63}$/),z.strictObject({
    browser:z.literal('chrome').optional(),steps:z.array(step).min(1).max(20)
  }))
});
class DebugError extends Error {}
type Status=z.infer<typeof debugSchemas.journey_debug_status.output>;
type Structure=z.infer<typeof debugSchemas.journey_debug_snapshot.output>;
type Control=z.infer<typeof debugSchemas.journey_debug_control.input>;
function action(s:z.infer<typeof step>):Status['action']{
  return 'request'in s?'request':'go'in s?'go':'click'in s?'click':'storeText'in s?'storeText':'assertText';
}

async function review(service:AssistantService,path:string,origin:string){
  try{
    const file=await service.debugSource(path);
    const doc=parseDocument(file.text,{prettyErrors:false});
    if(doc.errors.length||doc.warnings.length)throw Error();
    // Reject source references before resolving any project dependencies.
    const project=source.parse(doc.toJS({maxAliasCount:0}));
    if(Object.keys(project.scenarios).length!==1)throw Error();
    const [scenario]=Object.values(project.scenarios);
    const names=new Set<string>();
    let opened=false;
    for(const s of scenario.steps){
      if('request'in s||'go'in s){
        const url='go'in s?s.go:s.request.url;
        checkedRequest({url},origin);
        if(!/^\/[a-zA-Z0-9_./-]*$/.test(new URL(url).pathname))throw Error();
        if('go'in s)opened=true;
        else{
          s.request.cookies=false;
          s.request.followRedirects=false;
          for(const name of resetNames(Object.keys(s.request.extract??{})))names.add(name);
        }
      }else{
        if(!opened)throw Error();
        if('storeText'in s)names.add(resetNames([s.save])[0]);
        if('assertText'in s){
          const value=s.assertText.expected;
          if(value.includes('$')&&(!/^\$\{[A-Za-z]\w*\}$/.test(value)||!names.has(value.slice(2,-1))))throw Error();
        }
      }
      if(names.size>32)throw Error();
    }
    const digest=createHash('sha256').update(JSON.stringify([file.path,file.text,origin])).digest('hex');
    const bundle=parseProject(JSON.stringify(project),file.path);
    bundle.plans[0].scenario.browser={name:'chrome',timeout:'5s'};
    return {bundle,digest,steps:scenario.steps,names};
  }catch{throw new DebugError('Expected one workspace scenario with 1–20 approved fixture GET or static Chrome steps. Check paths, variables and selectors.');}
}

function launch(plan:Awaited<ReturnType<typeof review>>,parent:AbortSignal){
  const stop=new AbortController();
  const deadline=AbortSignal.timeout(120000);
  const signal=AbortSignal.any([parent,deadline,stop.signal]);
  const {steps,names}=plan;
  const status:Status={schemaVersion:'1.0.0',sessionId:randomUUID(),revision:1,state:'pausing',
    step:1,total:steps.length,action:action(steps[0]),variables:[],samples:[]};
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
  async function run(){
    const directory=await mkdtemp(join(tmpdir(),'mp-step-'));
    try{
      await executeProject(plan.bundle,{
        directory,signal,maxResponseBytes,
        sample({sampleKind,outcome,responseCode,elapsedMs}){
          if(sampleKind==='request')code=responseCode;
          if(sampleKind==='step'){
            status.samples.push({step:status.step,outcome,elapsedMs,...(code?{responseCode:code}:{})});
            code=undefined;
          }
        },
        debug:{
          async fixture(page){
            // Chrome stays offline. The native HTTP client supplies one reviewed
            // main-frame response per go. No cookies, scripts, redirects or subresources.
            await page.context().route('**/*',async route=>{
              try{
                const req=route.request();
                if(!navigation||req.url()!==navigation||req.method()!=='GET'||!req.isNavigationRequest()||
                  req.frame()!==page.mainFrame())return await route.abort();
                const url=navigation;
                navigation=undefined;
                const response=await fetchPage({url,cookies:false,followRedirects:false,status:200},
                  {signal,cookies:new Map(),headers:{},maxResponseBytes});
                await route.fulfill({body:response.body,contentType:'text/html; charset=utf-8',
                  headers:{'content-security-policy':"sandbox; default-src 'none'; form-action 'none'; base-uri 'none'"}});
              }catch{await route.abort().catch(()=>{});}
            });
          },
          async beforeStep(index,page){
            const s=steps[index];
            status.step=index+1;
            status.action=action(s);
            delete status.matches;
            status.revision++;
            const selector='click'in s?s.click.css:'assertText'in s?s.assertText.css:'storeText'in s?s.storeText.css:undefined;
            if(page&&selector)status.matches=await page.locator(selector).count();
            signal.throwIfAborted();
            if(status.state==='pausing'){
              // Capture once, before releasing the pause to the client. Never run
              // agent expressions or accept selectors beyond the approved step.
              const tree=page&&navigation===undefined&&page.url()!=='about:blank'
                ?await page.evaluate(({selector,tags})=>{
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
                },{selector,tags:debugTags}):undefined;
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
    }finally{await rm(directory,{force:true,recursive:true});}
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
  return {id:status.sessionId,ready,active,control,snapshot,inspect,done};
}

export function registerBrowserDebug(server:McpServer,service:AssistantService,origin:string){
  origin=checkedOrigin(origin);
  const parent=new AbortController();
  let current:ReturnType<typeof launch>|undefined;
  let starting=false;
  const previous=server.server.onclose;
  server.server.onclose=()=>{parent.abort();previous?.();};
  function session(id:string){
    if(!current||current.id!==id)throw new DebugError('Unknown session.');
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
  const {journey_debug_start:start,journey_debug_control:control,journey_debug_status:status}=debugSchemas;
  server.registerTool('journey_debug_start',{
    description:'Review one local fixture journey and pause before step 1. Static offline Chrome and literal GET only. Expires after two minutes.',
    inputSchema:start.input,outputSchema:start.output
  },async({path},extra)=>reply(async()=>{
    if(starting||current?.active())throw new DebugError('A session is already pending.');
    starting=true;
    try{
      const signal=AbortSignal.any([parent.signal,extra.signal]);
      const {digest,steps}=await review(service,path,origin);
      const answer=await server.server.elicitInput({mode:'form',
        message:'Allow one two-minute debug run? GET only. Offline Chrome, scripts disabled. Share variable names, types, timings, selector counts and a redacted page structure with visibility and control states. '+JSON.stringify({path,digest,steps}),
        requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Approve once'}},required:['confirm']}
      },{signal});
      if(answer.action!=='accept'||answer.content?.confirm!==true)throw new DebugError('Debug declined.');
      const checked=await review(service,path,origin);
      if(checked.digest!==digest)throw new DebugError('Project changed after review.');
      signal.throwIfAborted();
      current=launch(checked,signal);
      await current.ready;
      return current.snapshot();
    }finally{starting=false;}
  }));
  server.registerTool('journey_debug_control',{
    description:'Step once, resume, pause before the next step, or cancel. Use the latest status revision. Poll status after dispatch.',
    inputSchema:control.input,outputSchema:control.output
  },async(input)=>reply(()=>session(input.sessionId).control(input)));
  server.registerTool('journey_debug_snapshot',{
    description:'Inspect up to 128 page elements at the current paused revision after go. Includes tag, depth, visibility, disabled state, details expansion and reviewed selector matches. No text or values.',
    inputSchema:debugSchemas.journey_debug_snapshot.input,outputSchema:debugSchemas.journey_debug_snapshot.output
  },async({sessionId,revision})=>reply(async()=>session(sessionId).inspect(revision)));
  server.registerTool('journey_debug_status',{
    description:'Read the current step, selector match count, samples and variable names and types. No raw values.',
    inputSchema:status.input,outputSchema:status.output
  },async({sessionId})=>reply(async()=>session(sessionId).snapshot()));
}
