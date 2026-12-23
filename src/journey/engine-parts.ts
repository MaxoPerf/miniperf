// Every place a journey names a plugin part: where it is, how it is checked and how it resolves to loaded code.
// Nothing here imports a plugin.
import {readFileSync} from 'node:fs';
import {basename} from 'node:path';
import type {EngineContributions,PluginContributions,PluginHook,PluginRef} from '@maxoperf/miniperf-sdk';
import {Ajv2020} from 'ajv/dist/2020.js';
import {isAlias,isMap,isNode,isScalar,isSeq,LineCounter,parseDocument} from 'yaml';
import type {PluginRegistry} from '../plugins.js';
import {ownOptions} from '../plugin-package.js';
import {isBuiltinPart,isDefaultPart} from './builtin-parts.js';
import {childSlots} from './control.js';
import {normalizeTiming} from './timing-keys.js';
import {interpolate} from './variables.js';
import {countSteps,InvalidJourney,requiresBrowser,stepLocations,type Project} from './project.js';

export type EngineKind = keyof EngineContributions | 'listeners';
export interface EngineParts {
  /** Throws `Unknown scheduler "burst:wave" at execution[0].scheduler (buy.yaml:6). Loaded: burst:waves`. */
  get<K extends EngineKind>(kind: K, ref: PluginRef, path: string): NonNullable<PluginContributions[K]>[string];
  /** The only way to read `with`: resolves templates, then checks the result against the part's `schema`.
   *  Without `resolve`, only `${secret.X}` and `${env.X}` are filled in. Steps, extractors and checks pass their step's resolver.
   *  Throws the `Invalid options for ...` message, without values. */
  options(kind: EngineKind, ref: PluginRef, path: string, resolve?: (value: unknown) => unknown): Record<string, unknown>;
  /** Replaces every secret of the run in a plugin's error text. Works before the engine has created its variables. */
  mask(text: string): string;
  readonly hooks: ReadonlyMap<string, PluginHook>;
}

type Fields=Record<string,unknown>;
type Found={kind:EngineKind;ref:PluginRef;path:string};
type Bundle=Pick<Project,'project'|'plans'|'file'>;
const record=(value:unknown):value is Fields=>!!value&&typeof value==='object'&&!Array.isArray(value);
const rows=(value:unknown):unknown[]=>Array.isArray(value)?value:[];
const nouns:Record<EngineKind,string>={schedulers:'scheduler',transports:'transport',requestHooks:'request hook',steps:'step',
  extractors:'extractor',checks:'check',dataSources:'data source',listeners:'listener'};

/** `execution[0].scheduler` → `buy.yaml:6:16`. Parses the text again, only when an error is reported. */
export function locate(text:string,file:string,path:string):string {
  const lines=new LineCounter();
  const doc=parseDocument(text,{lineCounter:lines,prettyErrors:false});
  let node:unknown=doc.contents,rest=path,offset=0;
  while(rest){
    if(isAlias(node))node=node.resolve(doc);
    let next:unknown,used=0;
    const index=/^\[(\d+)\]\.?/.exec(rest);
    if(index){
      if(isSeq(node))next=node.items[Number(index[1])];
      used=index[0].length;
    }else if(isMap(node))for(const {key,value} of node.items){
      // Names can hold dots, so take the longest key that starts the rest of the path.
      const name=String(isScalar(key)?key.value:key);
      for(const spelling of [name,name.replace(/-([a-z])/g,(_,c:string)=>c.toUpperCase())])
        if(spelling.length>=used&&rest.startsWith(spelling)&&/^(?:$|[.[])/.test(rest.slice(spelling.length))){
          next=value;
          used=spelling.length+(rest[spelling.length]==='.'?1:0);
        }
    }
    if(!isNode(next)||!next.range)break;
    node=next;offset=next.range[0];rest=rest.slice(used);
  }
  const {line,col}=lines.linePos(offset);
  return file+':'+line+':'+col;
}

/** `buy.yaml:14` for a path. A step, also one that came from a flow file, is located where it was authored. */
export function whereIs({plans,file}:Bundle,path:string,text=readFileSync(file,'utf8')):string {
  for(const plan of plans){
    const prefix='scenarios.'+plan.name+'.';
    if(!path.startsWith(prefix))continue;
    const step=/^steps\[\d+\](?:\.(?:then|else|do|steps|otherwise|cases\.[^.[\]]+)\[\d+\])*/.exec(path.slice(prefix.length))?.[0];
    if(!step)continue;
    const found=/ at ([^()]*:\d+):\d+$/.exec(stepLocations(plan,file,text,new Set([step]))[0]??'');
    if(found)return found[1];
  }
  return locate(text,basename(file),path).replace(/:\d+$/,'');
}

/** Every reference to an external part, with its kind and path. Used by run, live compile and the engine guard.
 *  The two built-in names select the default, so they are not plugins to anything that reads this. */
export function pluginRefs(bundle:Project):Found[] {
  return found(bundle).filter(({kind,value})=>!isDefaultPart(kind,value)).map(({kind,value,path})=>({kind,path,
    ref:{plugin:value.plugin as string,...(value.with!==undefined&&{with:value.with as Fields})}}));
}

// The authored mappings, before their shape is checked.
function found({project,plans}:Bundle):{kind:EngineKind;value:Fields;path:string;extra:string[]}[] {
  const result:ReturnType<typeof found>=[];
  const add=(kind:EngineKind,value:unknown,path:string,...extra:string[])=>{
    result.push({kind,value:record(value)?value:{},path,extra});
  };
  const optional=(kind:EngineKind,value:unknown,path:string,...extra:string[])=>{
    if(record(value)&&value.plugin!==undefined)add(kind,value,path,...extra);
  };
  const names=new Set(plans.map(plan=>plan.name));
  rows(project.execution).forEach((row,i)=>{
    if(record(row)&&row.scheduler!==undefined&&names.has(row.scenario as string))add('schedulers',row.scheduler,'execution['+i+'].scheduler');
  });
  for(const [name,data] of Object.entries(record(project.datasets)?project.datasets:{}))
    optional('dataSources',data,'datasets.'+name,'allocation','exhaustion');
  rows(project.outputs).forEach((row,i)=>add('listeners',row,'outputs['+i+']'));
  const seen=new Set<string>();
  function walk(steps:unknown[],base:string){
    steps.forEach((value,index)=>{
      if(!record(value))return;
      const path=base+'['+index+']';
      if(typeof value.plugin==='string')result.push({kind:'steps',value,path,extra:Object.keys(value)});
      const ai=record(value.ai)?[value.ai.compiled].flat().filter(record):[];
      for(const step of [value,...ai])for(const action of ['request','websocket','grpc']){
        const request=step[action];
        if(!record(request))continue;
        for(const [name,selector] of Object.entries(record(request.extract)?request.extract:{}))
          optional('extractors',selector,path+'.'+action+'.extract.'+name,'sensitive');
        const list=Array.isArray(request.assert);
        (list?request.assert as unknown[]:[request.assert]).forEach((check,i)=>
          optional('checks',check,path+'.'+action+'.assert'+(list?'['+i+']':'')));
      }
      for(const slot of childSlots(value))walk(slot.steps,path+'.'+slot.key);
    });
  }
  for(const plan of plans){
    if(seen.has(plan.name))continue;
    seen.add(plan.name);
    const base='scenarios.'+plan.name;
    if(plan.scenario.transport!==undefined)add('transports',plan.scenario.transport,base+'.transport');
    rows(plan.scenario.requestHooks).forEach((row,i)=>add('requestHooks',row,base+'.requestHooks['+i+']'));
    walk(plan.steps,base+'.steps');
  }
  return result;
}

/** `transport` and `requestHooks` change HTTP `request` steps only. Names each scenario that also sends other traffic. */
export function skippedPartWarnings({plans}:Pick<Bundle,'plans'>):string[] {
  const other=(steps:unknown[]):boolean=>steps.some(value=>record(value)&&(
    [value,...record(value.ai)?[value.ai.compiled].flat().filter(record):[]].some(step=>step.websocket!==undefined||step.grpc!==undefined)||
    childSlots(value).some(slot=>other(slot.steps))));
  return [...new Set(plans.filter(({scenario,steps})=>
    (scenario.transport!==undefined&&!isDefaultPart('transports',scenario.transport)||rows(scenario.requestHooks).length>0)&&other(steps)).map(plan=>plan.name))]
    .map(name=>'Scenario '+name+': transport and requestHooks apply to HTTP request steps only, not to websocket or grpc steps.');
}

const scriptDrivers=['k6','jmeter','locust','gatling','selenium','k6-browser'];
export const nativeRefusal=(driver:unknown,path:string,at:string)=>
  new InvalidJourney('Engine plugins need the built-in engine. Remove driver: '+driver+' or '+path+' ('+at+').');

/** Shape and placement of the plugin keys, without loading anything. */
export function checkPluginUse(bundle:Bundle,text:string){
  const {project,plans}=bundle;
  const at=(path:string)=>whereIs(bundle,path,text);
  const fail=(path:string,reason:string):never=>{throw new InvalidJourney(path+' ('+at(path)+'): '+reason);};
  const {plugins=[]}=project;
  if(!Array.isArray(plugins)||plugins.some(name=>typeof name!=='string'||!name.trim()))
    fail('plugins','expected a list of package names or project files');
  for(const key of ['outputs'])if(project[key]!==undefined&&!Array.isArray(project[key]))fail(key,'expected a list');
  for(const plan of plans)if(plan.scenario.requestHooks!==undefined&&!Array.isArray(plan.scenario.requestHooks))
    fail('scenarios.'+plan.name+'.requestHooks','expected a list');
  const refs=found(bundle);
  for(const {kind,value,path,extra} of refs){
    if(typeof value.plugin!=='string'||!/^[a-z0-9][a-z0-9._-]*:[a-z0-9][a-z0-9._-]*$/.test(value.plugin))
      fail(path,'expected {plugin: "id:name", with: {...}}');
    const name=value.plugin as string;
    if(isDefaultPart(kind,value)){
      if(value.with!==undefined)fail(path,name+' takes no options. '+(kind==='schedulers'
        ?'Use concurrency, rampUp, arrivalRate and pacing.':'Use headers, headerRules and the request keys.'));
    }else if(isBuiltinPart(kind,name))
      fail(path,name+' is built in and has a short form. See https://miniperf.io/library/guide-engine-plugins.html');
    if(value.with!==undefined&&!record(value.with))fail(path,'with must be a mapping');
    const unknown=Object.keys(value).find(key=>key!=='plugin'&&key!=='with'&&!extra.includes(key));
    if(unknown)fail(path,'unsupported option '+unknown);
    if(kind==='extractors'&&value.sensitive!==undefined&&typeof value.sensitive!=='boolean')fail(path,'sensitive must be true or false');
  }

  const selected=new Set(plans.map(plan=>plan.name));
  rows(project.execution).forEach((row,i)=>{
    if(!record(row)||row.scheduler===undefined||isDefaultPart('schedulers',row.scheduler)||!selected.has(row.scenario as string))return;
    const path='execution['+i+'].scheduler';
    if(plans.some(plan=>plan.name===row.scenario&&plan.scenario.load!==undefined))
      throw new InvalidJourney('Scenario '+row.scenario+' splits its users with load. Remove the scheduler.');
    const timing=normalizeTiming(row);
    const excluded=['arrivalRate','rampUp','rampWorkers','initialConcurrency'].filter(key=>timing[key]!==undefined);
    if(excluded.length)throw new InvalidJourney('A scheduler decides when users start. Remove '+excluded.join(', ')+' ('+at(path)+').');
    if(timing.duration===undefined)
      throw new InvalidJourney('A scheduler needs a duration, so that it cannot hold a run open ('+at(path)+').');
  });

  // A plugin with only hooks has no reference, so the list counts by itself.
  const used=rows(plugins).length?'plugins[0]':refs[0]?.path;
  if(!used)return;
  for(const plan of plans){
    const driver=plan.driver??plan.browserDriver;
    if(driver)throw nativeRefusal(driver,used,at(used));
    if(plan.executor==='http'&&!plan.mixed)continue;
    let browser=plan.executor==='browser'||plan.scenario.load!==undefined||!!plan.controls?.length;
    countSteps(plan.steps,(row,kind)=>{browser||=requiresBrowser(row,kind);},plan.name);
    const key=browser&&['transport','requestHooks'].find(name=>
      plan.scenario[name]!==undefined&&!isDefaultPart('transports',plan.scenario[name]));
    if(key)throw new InvalidJourney(key+' applies only to HTTP requests. Scenario '+plan.name+' runs a browser.');
  }
}

/** A journey that names a script driver cannot use a scheduler. Other driver rules would answer first. */
export function checkDriverScheduler(row:Fields,index:number,text:string,file:string){
  if(row.scheduler!==undefined&&scriptDrivers.includes(row.driver as string)){
    const path='execution['+index+'].scheduler';
    throw nativeRefusal(row.driver,path,locate(text,basename(file),path).replace(/:\d+$/,''));
  }
}

const compiled=new WeakMap<object,ReturnType<Ajv2020['compile']>>();
function validator(schema:Fields){
  let validate=compiled.get(schema);
  if(!validate)compiled.set(schema,validate=new Ajv2020({allErrors:true,strict:false}).compile(schema));
  return validate;
}
const templates=(value:unknown):string[]=>typeof value==='string'
  ?[...value.matchAll(/\$\$\{|\$\{([^{}]*)\}/g)].flatMap(match=>match[1]===undefined?[]:[match[1]])
  :value&&typeof value==='object'?Object.values(value).flatMap(templates):[];
const perUse=new Set<EngineKind>(['steps','extractors','checks']);

/** Resolve every reference of a project against the loaded plugins. Options without templates are checked now. */
export function resolveParts(bundle:Project,
  loaded:{registry:PluginRegistry;configSchemas:ReadonlyMap<string,Fields>}|undefined,
  {secrets={},env={}}:{secrets?:Record<string,string>;env?:Record<string,string>}={}):EngineParts {
  // Short environment values such as "1" are not secrets.
  const hidden=[...Object.values(secrets),...Object.values(env).filter(value=>value.length>=4)].filter(Boolean)
    .sort((a,b)=>b.length-a.length);
  const mask=(text:string)=>hidden.reduce((out,secret)=>out.replaceAll(secret,'[REDACTED]'),text);
  const parts:EngineParts={
    mask,
    hooks:loaded?.registry.hooks??new Map(),
    get<K extends EngineKind>(kind:K,ref:PluginRef,path:string){
      const map=loaded?.registry[kind] as ReadonlyMap<string,NonNullable<PluginContributions[K]>[string]>|undefined;
      const part=map?.get(ref.plugin);
      if(part===undefined)throw Error('Unknown '+nouns[kind]+' "'+ref.plugin+'" at '+path+' ('+whereIs(bundle,path)+'). Loaded: '+
        ([...map?.keys()??[]].sort().join(', ')||'none'));
      return part;
    },
    options(kind,ref,path,resolve){
      const part=parts.get(kind,ref,path) as {schema?:Fields};
      const invalid=(reason:string)=>Error(mask('Invalid options for '+ref.plugin+' at '+path+' ('+whereIs(bundle,path)+'): '+reason));
      const authored=ref.with??{};
      let value:Fields;
      if(!resolve){
        const other=templates(authored).find(name=>!/^(?:secret|env)\./.test(name));
        if(other!==undefined)throw invalid('only ${secret.NAME} and ${env.NAME} work here, not ${'+other+'}');
      }
      try{value=(resolve?resolve(authored):interpolate(authored,{secret:secrets,env})) as Fields;}
      catch(error){throw invalid((error as Error).message);}
      // A listener without a schema of its own takes the plugin configSchema.
      const schema=part.schema??(kind==='listeners'?loaded!.configSchemas.get(ref.plugin.split(':')[0]):undefined);
      if(schema){
        const validate=validator(schema);
        if(validate(kind==='listeners'?ownOptions(kind,ref.plugin,value):value)!==true)
          throw invalid((validate.errors??[]).map(error=>(error.instancePath||'/')+' '+error.message).join('; '));
      }
      return value;
    },
  };
  for(const {kind,ref,path} of pluginRefs(bundle)){
    parts.get(kind,ref,path);
    const used=templates(ref.with);
    if(!used.length)parts.options(kind,ref,path);
    // Other templates are refused now. The schema check of a templated value waits for `options`.
    else if(!perUse.has(kind)){
      const other=used.find(name=>!/^(?:secret|env)\./.test(name));
      if(other!==undefined)throw Error('Invalid options for '+ref.plugin+' at '+path+' ('+whereIs(bundle,path)+'): only ${secret.NAME} and ${env.NAME} work here, not ${'+other+'}');
    }
  }
  return parts;
}
