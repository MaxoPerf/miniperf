import {csvWindow,elementSelectors} from './data-loop.js';
import {decisionsPerRun} from './decision-budget.js';
import type {ActiveControlRegistry} from '../controls/registry.js';
import {lifecycle,validateHooks} from './hooks.js';
import {uploadFiles,localFile} from './dependencies.js';
import {createPacer} from './pacing.js';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {LdjsonWriter} from '../ldjson.js';
import type {SampleObservation} from '../results.js';
import {setImmediate as yieldLoop} from 'node:timers/promises';
import {condition} from './conditions.js';
import {durationMs,isObject} from '../plan.js';
import {fields,list,positive,only,type Fields,type Journey,type Project} from './project.js';
import {assign,createVariables,interpolate,resetNames,resetVariables} from './variables.js';
import {createTools} from './tools.js';
import {checkedRequest} from './http.js';
import {launchBrowser,isBrowserStep} from './browser.js';
import {evaluateRuntime} from './runtime.js';
import type {createProvider} from './provider.js';

interface RunOptions {
  directory:string;
  tunnel?:Record<string,string>;
  controls?:ActiveControlRegistry;
  /** Stop admitting iterations. The regular signal still cancels work in flight. */
  drainSignal?:AbortSignal;
  maxResponseBytes?:number;
  signal:AbortSignal;
  profile?:string;
  secrets?:Record<string,string>;
  env?:Record<string,string>;
  trustTools?:boolean;
  provider?:Pick<ReturnType<typeof createProvider>,'decide'> & {supportsVision?:boolean};
  sample?:(sample:SampleObservation)=>void;
}
export function mergeHeaders(...sources:unknown[]) {
  const result:Record<string,string> = Object.create(null);
  for(const source of sources) for(const [key,value] of Object.entries(fields(source??{},'headers'))) {
    if(value===null) delete result[key.toLowerCase()];
    else if(typeof value==='string') result[key.toLowerCase()]=value;
    else throw Error('Expected a string header');
  }
  return result;
}
export function browserOptions(value:unknown):Fields {
  if(typeof value==='string'||value===undefined) return {};
  const {name, ...options}=fields(value,'browser');
  return options;
}

function repeatCount(value:unknown) {
  if(typeof value!=='number' || !Number.isSafeInteger(value) || value<0) throw Error('repeat requires a nonnegative integer');
  return value;
}

// A counter is a normal variable write, unlike the temporary zero-based index.
// Compute endpoints exactly so a large stride cannot silently round the last value.
function repeatCounter(row:Fields){
  if(row.counter===undefined)return;
  const spec=fields(row.counter,'counter');
  only(spec,['name','start','step'],'counter');
  const [name]=resetNames([spec.name]);
  const start=spec.start,step=spec.step===undefined?1:spec.step;
  if(row.index===name||typeof start!=='number'||typeof step!=='number'||
     !Number.isSafeInteger(start)||!Number.isSafeInteger(step)||step===0)
    throw Error('Expected a distinct counter with integer start and nonzero integer step');
  const count=repeatCount(row.repeat);
  const last=BigInt(start)+BigInt(step)*BigInt(Math.max(0,count-1));
  if(!Number.isSafeInteger(Number(last)))throw Error('Unsafe counter range');
  return {name,start:BigInt(start),step:BigInt(step)};
}

function loopAliases(step:Fields) {
  const aliases = step['for-each']!==undefined ? [step.as??'item',step.index] : [undefined,step.index];
  const names = aliases.map(key=>{
    if (key===undefined) return;
    if (typeof key!=='string'|| !/^[a-zA-Z_]\w*$/.test(key) ||
        ['__proto__','prototype','constructor','loop','step','run','user','iteration','scenario','shared','config','data','flow','secret','env','tunnel'].includes(key))
      throw Error('Invalid loop binding');
    return key;
  });
  if(names[0] && names[0]===names[1]) throw Error('Duplicate loop binding');
  return names;
}

const sharedFields:Record<string,string[]>={
  publish:['name','value'],await:['variable','timeout','timeoutMs'],
  increment:['name','by'],push:['queue','value'],pop:['queue','timeout','timeoutMs'],
  barrier:['name','count','timeout','timeoutMs']
};

function sharedTimeout(spec:Fields) {
  if (spec.timeout!==undefined && spec.timeoutMs!==undefined) throw Error('Use either timeout or timeoutMs');
  return positive(spec.timeoutMs??durationMs(spec.timeout??'30s'),'timeoutMs',2147483647);
}

function checkShared(action:string,spec:Fields) {
  const allowed=sharedFields[action];
  only(spec,allowed,action);
  const name=spec[allowed[0]];
  if(typeof name!=='string'||!name.trim()) throw Error(action+' requires '+allowed[0]);
  if(allowed.includes('value')&&!Object.hasOwn(spec,'value')) throw Error(action+' requires value');
  if(allowed.includes('timeout')) sharedTimeout(spec);
  if(action==='barrier') positive(spec.count,'barrier count');
  if(action==='increment' && spec.by!==undefined && !Number.isSafeInteger(spec.by)) throw Error('increment requires integer by');
  return name;
}

export async function executeProject({project,plans,root}:Project,options:RunOptions,assignment?:Omit<import('./managed.js').Assignment,'manifestPath'>) {
  const {signal,provider}=options;
  const budget={remaining:decisionsPerRun};
  const sensitive=[...Object.values(options.secrets??{}),...Object.values(options.env??{})];
  const predicates=new Map<Fields,ReturnType<typeof condition>>();
  const sharedSteps=new Map<Fields,string>();
  const run={id:assignment?.runId??randomUUID()};
  const partition=assignment?.partition??{index:0,count:1};
  const vars=createVariables(project,root,{partition,tunnel:options.tunnel,profile:options.profile,secrets:options.secrets,env:options.env,run});
  const total=plans.reduce((n,p)=>n+p.concurrency*p.browsers.length,0);
  positive(total,'local user count',10000);
  if(!options.trustTools && (project.tools||project.mcp)) throw Error('Review project tools and enable --trust-tools to execute them');
  validateHooks(project.hooks,'project');
  for(const plan of plans) {
    validateHooks(plan.scenario.hooks,'scenario');
    const opts={...browserOptions(project.browser),...browserOptions(plan.scenario.browser)};
    if(['trace','video','har'].some(k=>k in opts)) throw Error('Use browser.recording to save artifacts under the run directory');
    if(!options.trustTools && ['executablePath','wsEndpoint','cdp','recording'].some(k=>k in opts))
      throw Error('Review browser paths and connections before enabling --trust-tools');
    if(!plan.steps.length) throw Error(plan.name+' has no steps');
    function check(steps:unknown[]) {
      for(const value of steps) {
        const s=fields(value,'step');
        if(!options.trustTools && ['upload','screenshot','scriptEval','storeEval','assertEval'].some(key=>key===s.action||Object.hasOwn(s,key)))
          throw Error('Review browser files and scripts before enabling --trust-tools');
        validateHooks(s.hooks,s.transaction!==undefined?'transaction':'step');
        const sharedAction=Object.keys(sharedFields).find(k=>Object.hasOwn(s,k));
        const actions=['resetVariables','transaction','if','repeat','for-each','call','ai','request','assert',...Object.keys(sharedFields)];
        if(actions.filter(k=>Object.hasOwn(s,k)).length+Number(isBrowserStep(s))!==1) throw Error('Expected exactly one step action in '+plan.name);
        if(s.resetVariables!==undefined){
          only(s,['id','label','resetVariables','hooks'],'resetVariables');
          resetNames(s.resetVariables);
        }else if(s.transaction!==undefined) check(list(s.steps,'steps'));
        else if(s.repeat!==undefined || s['for-each']!==undefined) {
          const reference=(v:unknown)=>typeof v==='string' && /^\$\{[^{}]+\}$/.test(v);
          const each=s['for-each']!==undefined;
          only(s,['id','label','steps','do','index',...(each?['for-each','as']:['repeat','counter'])],'loop');
          loopAliases(s);
          repeatCounter(s);
          if(!each && !reference(s.repeat)) repeatCount(s.repeat);
          if(each && !Array.isArray(s['for-each']) && !reference(s['for-each']) && !elementSelectors(s['for-each']) && !csvWindow(s['for-each'],plan.loopFiles)) throw Error('Expected array for for-each');
          if(s.steps!==undefined && s.do!==undefined) throw Error('Ambiguous loop body');
          check(list(s.steps??s.do,'steps'));
        } else if(s.if!==undefined) {
          only(s,['id','label','if','then','else'],'if');
          predicates.set(s,condition(s.if));
          check(list(s.then,'then'));
          check(list(s.else??[],'else'));
        } else if(s.assert!==undefined) {
          only(s,['id','label','assert','hooks'],'assert');
          if(isObject(s.assert) && Object.hasOwn(s.assert,'css')) {
            only(s.assert,['css','text'],'assert');
            if(typeof s.assert.css!=='string'||!Object.hasOwn(s.assert,'text')) throw Error('Expected CSS selector and text');
          } else predicates.set(s,condition(s.assert));
        } else if(sharedAction) {
          if(partition.count>1) throw Error('Shared actions require a single worker');
          only(s,['id','label','hooks','save',sharedAction],sharedAction);
          const spec=fields(s[sharedAction],sharedAction);
          const isTemplate=(value:unknown)=>typeof value==='string' && value.includes('${');
          const validation={...spec};
          for(const k of ['timeoutMs','timeout','count','by']) if(isTemplate(spec[k])) validation[k]=1;
          checkShared(sharedAction,validation);
          sharedSteps.set(s,sharedAction);
        } else if(s.ai!==undefined) {
          const ai=fields(s.ai,'runtime action');
          if(!['act','assert','type','read'].includes(String(ai.action))) throw Error('Expected runtime action act, assert, type or read');
          if(ai.tools!==undefined) {
            if(!Array.isArray(ai.tools)||ai.tools.some(n=>typeof n!=='string')) throw Error('Expected a list of AI tools');
            if(ai.tools.length&&!options.trustTools) throw Error('Runtime AI tools require --trust-tools');
          }
          if(typeof provider?.decide!=='function') throw Error('Runtime AI requires an explicit --provider or --runtime-provider');
        } else if(s.call!==undefined) {
          if(!options.trustTools) throw Error('Tool execution requires --trust-tools');
        }
      }
    }
    check(plan.steps);
  }
  await mkdir(options.directory,{recursive:true});
  const writer=await LdjsonWriter.create({directory:options.directory,
    runnerId:assignment?.runnerId,kpiFormat:assignment?'managed-v1':'saved'});
  const receipts:string[]=[];
  let failed=0,completed=0;
  async function user(plan:Journey,id:number,browserName:string,pacer:ReturnType<typeof createPacer>,index:number) {
    const {name,scenario}=plan;
    const iteration=vars.user(id,scenario);
    const cookies=new Map<string,string>();
    let browser:Awaited<ReturnType<typeof launchBrowser>>|undefined;
    const tools=options.trustTools?createTools(project,root,signal):undefined;
    let scope:Fields={};
    const resolve=(value:unknown)=>interpolate(value,scope);
    let opening=false;
    const hooks=lifecycle(project,root,signal,tools,()=>scope,()=>({
      page:browser?.page,user:scope.user,run,...(opening?{}:{getPage:async()=>(await session()).page})
    }));
    async function session():Promise<Awaited<ReturnType<typeof launchBrowser>>> {
      if(browser) return browser;
      if(opening) throw Error('Browser launch already in progress');
      opening=true;
      try {
        return await hooks.phase('Browser',async()=>browser=await launchBrowser(browserName,
          {...browserOptions(project.browser),...browserOptions(scenario.browser)},signal,
          options.trustTools?join(options.directory,'user-'+id):undefined));
      } finally {opening=false;}
    }
    async function measure(kind:SampleObservation['sampleKind'],label:string,stepLabel:string|undefined,fn:()=>Promise<unknown>) {
      const start=performance.now();
      let error:unknown,code:string|undefined;
      try {
        const result=await fn();
        if(kind==='request') code=String(fields(result,'response').status);
        return result;
      } catch(e) {
        error=e;
        if(e instanceof Error && 'status' in e) code=String(e.status);
        throw e;
      } finally {
        const sample:SampleObservation={
          scenarioId:plan.scenarioId??name,scenarioRef:name,executor:assignment?plan.executor:'journey',label,stepLabel,sampleKind:kind,
          timestampMs:Date.now(),elapsedMs:Math.round(performance.now()-start),
          outcome:error===undefined?'passed':error instanceof Error&&error.name==='AssertionError'?'failed_assertion':'failed_error_code',
          ...(code?{responseCode:code}:{}),
          ...(error!==undefined?{error:{code:code??'STEP_FAILED',message:'Journey action failed'}}:{})
        };
        await writer.add(sample);
        options.sample?.(sample);
      }
    }
    let loopTicks=0;
    async function loop(s:Fields,transaction:string,headers:unknown[]) {
      const [alias,index]=loopAliases(s);
      const counter=repeatCounter(s);
      const csv=csvWindow(s['for-each'],plan.loopFiles);
      const selectors=elementSelectors(s['for-each']);
      const items=alias&&!csv&&!selectors?list(resolve(s['for-each']),'for-each'):undefined;
      const body=list(s.steps??s.do,'steps');
      const saved=new Map<string,unknown>();
      const keys=['loop',csv||selectors?undefined:alias,index].filter((k):k is string=>k!==undefined);
      for(const key of keys) if(Object.hasOwn(scope,key)) saved.set(key,scope[key]);
      async function visit(i:number,count:number){
        signal.throwIfAborted();
        // Yield even for an empty body or nested, synchronous control steps.
        if(++loopTicks%256===0) await yieldLoop(undefined,{signal});
        scope.loop={index:i,number:i+1,count,first:i===0,last:i===count-1,parent:saved.get('loop')};
        if(counter)assign(scope,counter.name,String(counter.start+BigInt(i)*counter.step));
        if(alias && csv) assign(scope,alias,csv.rows[csv.start+i]);
        if(alias && items) scope[alias]=items[i];
        if(index) scope[index]=i;
        await walk(body,transaction,headers);
      }
      try {
        if(selectors && alias) {
          const active=await session();
          await active.eachElement(alias,selectors.map(resolve),visit);
          return;
        }
        const count=csv?.count??items?.length??repeatCount(resolve(s.repeat));
        for(let i=0;i<count;i++) await visit(i,count);
        // File readers bind a row before checking the inclusive upper bound.
        if(alias && csv && (csv.end<csv.rows.length||!count) && csv.rows.length)
          assign(scope,alias,csv.rows[Math.min(csv.end,csv.rows.length-1)]);
      } finally {
        for(const key of keys) {
          if(saved.has(key)) scope[key]=saved.get(key);
          else delete scope[key];
        }
      }
    }
    async function walk(steps:unknown[],transaction:string,headers:unknown[]) {
      for(const [index,raw] of steps.entries()) {
        signal.throwIfAborted();
        scope.step={};
        const s=fields(raw,'step');
        if(s.transaction!==undefined) {
          const label=String(s.transaction);
          await measure('transaction',label,undefined,()=>hooks.phase('Transaction',()=>
            hooks.local(s.hooks,'transaction',()=>walk(list(s.steps,label),label,[...headers,s.headers]))));
          continue;
        }
        if(s.repeat!==undefined||s['for-each']!==undefined) {
          await loop(s,transaction,headers);
          continue;
        }
        if(s.if!==undefined) {
          await walk(list(predicates.get(s)!(scope)?s.then:s.else??[],'branch'),transaction,headers);
          continue;
        }
        const label=String(s.label??s.id??('Step '+(index+1)));
        await measure('step',transaction,label,()=>hooks.phase('Step',()=>
          hooks.local(s.hooks,'step',async()=>{
            let result:unknown;
            if(s.resetVariables!==undefined){
              resetVariables(scope,s.resetVariables);
            }else if(s.request!==undefined) {
              const spec=fields(resolve(s.request),'request');
              const context=spec.cookieTransfer?(await session()).page.context():undefined;
              const response=await hooks.phase('Request',()=>measure('request',transaction,label,async()=>{
                const step=fields(scope.step,'step');
                return checkedRequest(spec,{headers:mergeHeaders(...headers.map(resolve)),headerOverrides:step.headers,
                  signal,cookies,maxResponseBytes:options.maxResponseBytes},context,step);
              })) as Awaited<ReturnType<typeof checkedRequest>>;
              for(const [key,value] of Object.entries(response.extracted)) assign(scope,key,value);
              result=response;
            } else if(typeof s.call==='string' && tools) {
              result=await hooks.phase('Tool',()=>tools.call(s.call as string,fields(resolve(s.with??{}),'tool arguments'),{page:browser?.page,getPage:async()=>(await session()).page,user:scope.user,run}));
            } else if(s.ai!==undefined && provider) {
              const ai=typeof s.ai==='string'?{instruction:s.ai}:fields(s.ai,'ai');
              const instruction=[...list(ai.directives??[],'directives'),ai.instruction].join('\n');
              const active=await session();
              await active.setHeaders(mergeHeaders(...headers.map(resolve)));
              await active.settle();
              const access=Array.isArray(ai.tools)&&ai.tools.length
                ?tools!.aiAccess(ai.tools,{phase:'runtime',page:active.page,user:scope.user,run},sensitive)
                :undefined;
              result=await hooks.phase('Decision',()=>evaluateRuntime({...ai,instruction,input:resolve(ai.input)},active.page,
                (prompt,evidence,stepSignal)=>provider.decide(prompt,evidence,stepSignal,access),signal,{
                budget,onReceipt:receipt=>receipts.push(JSON.stringify({scenario:name,step:label,userId:id,...receipt}))
              }));
            } else if(sharedSteps.has(s)) {
              const action=sharedSteps.get(s)!;
              const spec=fields(resolve(s[action]),action);
              const name=checkShared(action,spec);
              switch(action) {
                case 'publish': vars.shared.publish(name,spec.value); break;
                case 'await': result=await vars.shared.wait(name,sharedTimeout(spec),signal); break;
                case 'increment': result=vars.shared.increment(name,spec.by as number|undefined); break;
                case 'push': vars.shared.push(name,spec.value); break;
                case 'pop': result=await vars.shared.pop(name,sharedTimeout(spec),signal); break;
                case 'barrier': await vars.shared.barrier(name,positive(spec.count,'barrier count'),sharedTimeout(spec),signal); break;
              }
            } else if(s.assert!==undefined) {
              const predicate=predicates.get(s);
              if(predicate) {
                if(!predicate(scope)) throw Object.assign(Error('Assertion failed'),{name:'AssertionError'});
              } else {
                const {css,text}=fields(resolve(s.assert),'assert');
                await (await session()).execute({assertText:{css,expected:text}});
              }
            } else {
              const {save,hooks,id,label,headers:stepHeaders,...action}=s;
              const active=await session();
              await active.setHeaders(mergeHeaders(...headers.map(resolve),resolve(stepHeaders)));
              const resolved=fields(resolve(action),'browser action');
              const files=uploadFiles(action);
              if(files) {
                const spec=action.action==='upload'?resolved:fields(resolved.upload,'upload');
                spec.files=files.map(file=>localFile(root,file));
              }
              result=await active.execute(resolved);
            }
            if(typeof s.save==='string') assign(scope,s.save,result);
          })));
      }
    }
    try {
      if(!await pacer.admit(index,1)) return;
      scope=iteration(1);
      await hooks.phase('User',async()=>{
        for(let i=1;;i++) {
          signal.throwIfAborted();
          if(i>1){
            if(!await pacer.admit(index,i)) break;
            scope=iteration(i);
          }
          try {
            await hooks.phase('Iteration',()=>hooks.local(scenario.hooks,'scenario',async()=>{
              const headers=[project.headers,scenario.headers];
              if(plan.steps.every(s=>fields(s,'step').transaction!==undefined)) await walk(plan.steps,name,headers);
              else await measure('transaction',name,undefined,()=>hooks.phase('Transaction',()=>walk(plan.steps,name,headers)));
            }));
            completed++;
          } catch(error) {
            failed++;
            throw error;
          }
        }
      });
    } finally {await Promise.all([browser?.close(),tools?.close()]);}
  }
  let id=0,localUsers=0;
  const runTools=options.trustTools&&project.hooks?createTools(project,root,signal):undefined;
  const state={run,tunnel:options.tunnel??{},config:vars.config,shared:vars.shared.values,env:options.env??{},secret:options.secrets??{}};
  const hooks=lifecycle(project,root,signal,runTools,()=>state,()=>({run}));
  try {
    return await hooks.phase('Run',async()=>{
      const release=assignment?.releasedAtUnixMs;
      const start=release!==undefined&&partition.count>1?performance.now()+(release-Date.now()):undefined;
      if(start!==undefined&&plans.some(plan=>plan.pacing.durationMs!==null&&start+plan.pacing.durationMs<=performance.now()))
        throw Error('Managed release window already ended');
      const jobs=plans.map(async plan=>{
        // Stripe the globally numbered user slots across workers, including browser matrices.
        const first=(partition.index-id%partition.count+partition.count)%partition.count;
        const size=plan.concurrency*plan.browsers.length;
        const slots=Math.ceil((size-first)/partition.count);
        const offset=id;
        id+=size;
        localUsers+=slots;
        const pacer=createPacer(plan.pacing,slots,signal,options.drainSignal,
          start===undefined?undefined:{start,first,stride:partition.count,total:size});
        const actorId='journey-'+plan.scenarioId;
        if(options.controls&&assignment&&plan.scenarioId){
          options.controls.registerNative(actorId,{runnerId:assignment.runnerId,scenarioId:plan.scenarioId},pacer.control);
        }
        try {
          const users=Array.from({length:slots},(_,index)=>{
            const slot=first+index*partition.count;
            return user(plan,offset+slot+1,plan.browsers[Math.floor(slot/plan.concurrency)]!,pacer,index);
          });
          const results=await Promise.allSettled(users);
          const failure=results.find(r=>r.status==='rejected');
          if(failure) throw failure.reason;
        } finally {
          options.controls?.unregister(actorId);
          pacer.dispose();
        }
      });
      const results=await Promise.allSettled(jobs);
      const rejected=results.find(r=>r.status==='rejected');
      if(rejected) throw rejected.reason;
      return {users:localUsers,completed,failed,directory:options.directory,...(options.drainSignal?.aborted?{drained:true}:{})};
    });
  } catch(error) {
    throw Error(vars.redact(error instanceof Error?error.message:'Journey failed'));
  } finally {
    try {await runTools?.close();} finally {await writer.finalize();}
    if(receipts.length) await writeFile(join(options.directory,run.id+'.ai.ldjson'),receipts.join('\n')+'\n',{flag:'wx',mode:0o600});
  }
}
