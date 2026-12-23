import {decisionsPerRun,runtimeAiMessage} from './decision-budget.js';
import {isScalar,parseDocument,visit} from 'yaml';
import {fields,list} from './project.js';
import {expandShortForms,normalizeProjectKeys} from './yaml-keys.js';
import {apiNativeBounds,apiNativePlan,type ApiNativePlan} from './api-native-plan.js';
import {runNativeApi,type NativeApiRunOptions} from './api-native-run.js';
import {previewApiIntent,prepareNativeRunIntents,type IntentLock} from './api-intent.js';

/** Most named groups in one project, and the most users across all of them. */
export const maxApiGroups=16;
export const maxApiGroupUsers=10000;

const nonHttp='requires executor: http. Run browser, native-script and other phases as their own projects';

export interface ApiGroupSource {
  /** The scenario name. A scenario used by several executions gets #2, #3 and so on. */
  name:string;
  executionIndex:number;
  /** A complete single-execution project for this group. */
  yaml:string;
}

export interface ApiGroupSchedule {
  /** Every group starts together. A staged start is not offered, so none is approximated. */
  startsAtMs:0;
  users:number;
  iterations:number;
  rampUpMs:number;
  requests:number;
  runtimeCalls:number;
}

export interface ApiGroupPlan extends ApiGroupSource {
  plan:ApiNativePlan;
  schedule:ApiGroupSchedule;
}

export interface ApiGroupPreview {
  mode:'concurrent';
  groups:Array<{name:string}&ApiGroupSchedule>;
  totals:{groups:number;users:number;requests:number;runtimeCalls:number};
}

function parse(yaml:string){
  const doc=parseDocument(yaml,{prettyErrors:false});
  const issue=doc.errors[0]??doc.warnings[0];
  if(issue)throw Error('API plan: '+issue.code);
  visit(doc,{Pair(_,pair){
    if(!isScalar(pair.key)||typeof pair.key.value!=='string')throw Error('API plan requires string mapping keys');
  }});
  const project=fields(normalizeProjectKeys(doc.toJS({maxAliasCount:50})),'project');
  // baseURL stays in each group: its flows are not expanded yet, so the reader of the group applies it.
  expandShortForms(project);
  return project;
}

/** How many executions a project declares. Used to pick the group path. */
export function apiExecutionCount(yaml:string):number{
  const execution=parse(yaml).execution;
  return Array.isArray(execution)?execution.length:0;
}

/** Split a project into one validated single-execution project per group.
 * Nothing is approximated: a row that is not an HTTP execution of a known
 * scenario, an identical duplicate or a group set over the user cap is refused
 * before any traffic. Flows are expanded later, per group. */
export function splitApiGroups(yaml:string):ApiGroupSource[]{
  const project=parse(yaml);
  const {execution,scenarios,datasets,tools,mcp,...shared}=project;
  const rows=list(execution,'execution');
  if(!rows.length||rows.length>maxApiGroups)throw Error('API plan requires 1–'+maxApiGroups+' executions');
  const known=fields(scenarios,'scenarios');
  const seen=new Set<string>();
  const counts=new Map<string,number>();
  const referenced=new Set<string>();
  let toolsUsed=false;
  const groups=rows.map((item,index):ApiGroupSource=>{
    const where='execution['+index+']';
    const row=fields(item,where);
    if(row.executor!=='http'){
      throw Error(where+(row.executor==='browser'?': mixed API and browser phases are not supported in one API plan. ':': ')+
        (row.executor==='browser'?'Run the browser phase as its own project':nonHttp));
    }
    const {scenario}=row;
    if(typeof scenario!=='string'||!Object.hasOwn(known,scenario))
      throw Error(where+'.scenario must name a scenario defined under scenarios');
    const key=JSON.stringify(row);
    if(seen.has(key))throw Error(where+' repeats an identical execution. Remove it or change its schedule');
    seen.add(key);
    const text=JSON.stringify(known[scenario]);
    const own=Object.fromEntries(Object.entries(datasets===undefined?{}:fields(datasets,'datasets'))
      .filter(([name])=>text.includes('"'+name+'.')));
    for(const name of Object.keys(own))referenced.add(name);
    const withTools=text.includes('"tools"');
    toolsUsed||=withTools;
    const number=(counts.get(scenario)??0)+1;
    counts.set(scenario,number);
    const sub={...shared,execution:[row],scenarios:{[scenario]:known[scenario]},
      ...(Object.keys(own).length&&{datasets:own}),
      ...(withTools&&tools!==undefined&&{tools}),...(withTools&&mcp!==undefined&&{mcp})};
    return {name:number===1?scenario:scenario+'#'+number,executionIndex:index,yaml:JSON.stringify(sub)};
  });
  const unused=Object.keys(datasets===undefined?{}:fields(datasets,'datasets')).find(name=>!referenced.has(name));
  if(unused)throw Error('Unused dataset: '+unused);
  if(!toolsUsed&&(tools!==undefined||mcp!==undefined))throw Error('Unused tools: no runtime step lists ai.tools');
  return groups;
}

/** Validate every group and show the effective schedule before launch. `expand`
 * resolves flows and CSV files for one group's project. */
export function apiNativeGroups(yaml:string,expand:(group:string)=>string=group=>group):ApiGroupPlan[]{
  const groups=splitApiGroups(yaml).map(source=>{
    const expanded=expand(source.yaml);
    const plan=apiNativePlan(previewApiIntent(expanded).yaml);
    const {users,iterations}=plan;
    const {requests,runtimeCalls}=apiNativeBounds(plan);
    const schedule:ApiGroupSchedule={startsAtMs:0,users,iterations,rampUpMs:plan.rampUpMs??0,
      requests:requests*users*iterations,runtimeCalls:runtimeCalls*users*iterations};
    return {...source,yaml:expanded,plan,schedule};
  });
  const users=groups.reduce((total,group)=>total+group.schedule.users,0);
  if(users>maxApiGroupUsers)throw Error('Groups total '+users+' users. The limit is '+maxApiGroupUsers+'. No requests were sent.');
  const requests=groups.reduce((total,group)=>total+group.schedule.requests,0);
  if(!Number.isSafeInteger(requests))throw Error('Total request count must be a safe integer');
  if(groups.some(group=>group.plan.control)&&groups.reduce((n,group)=>n+group.schedule.runtimeCalls,0)>decisionsPerRun)
    throw Error('Native HTTP groups exceed the '+decisionsPerRun+' decision budget');
  return groups;
}

export function previewApiGroups(groups:ApiGroupPlan[]):ApiGroupPreview{
  const sum=(pick:(schedule:ApiGroupSchedule)=>number)=>groups.reduce((total,group)=>total+pick(group.schedule),0);
  return {mode:'concurrent',groups:groups.map(({name,schedule})=>({name,...schedule})),
    totals:{groups:groups.length,users:sum(s=>s.users),requests:sum(s=>s.requests),runtimeCalls:sum(s=>s.runtimeCalls)}};
}

/** Run every group at once through the same native path as a single execution.
 * The first failure stops the rest, and every group has settled (no engine
 * left running) before this returns or throws. */
/** One project has one intent lock: a group's requests are kept under `GROUP/STEP-ID`. */
export function groupIntentLock(lock:IntentLock|undefined,group:string):IntentLock|undefined{
  return lock&&{version:1,steps:Object.fromEntries(Object.entries(lock.steps)
    .flatMap(([key,row])=>key.startsWith(group+'/')?[[key.slice(group.length+1),row]]:[]))};
}

export async function runNativeApiGroups(yaml:string,executor:string,options:NativeApiRunOptions,
    expand?:(group:string)=>string){
  options.signal.throwIfAborted();
  if(options.allowGenerated!==true)throw Error('Use --allow-generated after reviewing the native API plan');
  if(!['k6','locust','jmeter','gatling'].includes(executor))throw Error('Choose a supported native API executor');
  // Validate every group and budget before calling the compiler or launching.
  const initial=apiNativeGroups(yaml,expand);
  const preview=previewApiGroups(initial);
  const {runtimeCalls}=preview.totals;
  const {onWarning,runtime,...rest}=options;
  const {freeRuntime}=rest;
  if(freeRuntime&&initial.length>1)throw Error('Free runtime supports one execution. Choose --runtime-provider for several groups');
  if(runtimeCalls&&runtime&&runtimeCalls>runtime.maxCalls)
    throw Error('Planned API runtime calls across groups exceed the authorized --runtime-budget');
  if(runtime&&!runtimeCalls)throw Error('No API runtime assertions in this plan');
  const warning=runtimeAiMessage(preview.totals.users,Math.max(0,...preview.groups.map(g=>g.runtimeCalls/(g.users*g.iterations))));
  if(warning)onWarning?.(warning);
  const {requireEmitted}=await import('./api-native-export.js');
  for(const group of initial)requireEmitted(group.plan,executor);
  const prepared:string[]=[];
  for(const group of initial)
    prepared.push(await prepareNativeRunIntents(group.yaml,options.compileProvider,options.signal,executor,groupIntentLock(options.intentLock,group.name)));
  const groups=initial.map((group,index)=>({...group,yaml:prepared[index]}));
  const stop=new AbortController();
  const signal=AbortSignal.any([options.signal,stop.signal]);
  const many=groups.length>1;
  const settled=await Promise.allSettled(groups.map(async group=>{
    try{
      return await runNativeApi(group.yaml,executor,{...rest,signal,intentLock:groupIntentLock(options.intentLock,group.name),
        ...(options.sample&&{sample:row=>options.sample!(many?{...row,label:group.name+'/'+row.label}:row)}),
        ...(runtime&&group.schedule.runtimeCalls>0&&{runtime:{...runtime,maxCalls:group.schedule.runtimeCalls}})});
    }catch(error){
      stop.abort();
      throw error;
    }
  }));
  const failed=settled.find((result):result is PromiseRejectedResult=>result.status==='rejected');
  if(failed){
    // Report the original failure, not the cancellation it caused in a sibling.
    const first=settled.find((result):result is PromiseRejectedResult=>result.status==='rejected'&&
      !(result.reason instanceof Error&&/interrupted|aborted/i.test(result.reason.message)))??failed;
    throw first.reason;
  }
  const results=settled.map(result=>(result as PromiseFulfilledResult<Awaited<ReturnType<typeof runNativeApi>>>).value);
  const sum=(pick:(result:typeof results[number])=>number)=>results.reduce((total,result)=>total+pick(result),0);
  const drained=results.some(result=>result.drained);
  return {
    summary:{executor,groups:groups.length,users:preview.totals.users,requests:preview.totals.requests,
      runtimeCalls:runtimeCalls},
    observed:{requests:sum(r=>r.observed.requests),failed:sum(r=>r.observed.failed)},
    runtime:{passed:sum(r=>r.runtime.passed),failed:sum(r=>r.runtime.failed),errors:sum(r=>r.runtime.errors)},
    ok:results.every(result=>result.ok),
    groups:groups.map((group,index)=>({name:group.name,schedule:group.schedule,ok:results[index].ok,
      observed:results[index].observed,runtime:results[index].runtime})),
    ...(drained&&{drained}),
  };
}
