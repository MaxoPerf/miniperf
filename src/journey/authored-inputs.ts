import {createHash} from 'node:crypto';
import {exactTemplate} from './header-template.js';
import {profileValues} from './variables.js';
import {condition} from './conditions.js';
import {browserConfiguration,countSteps,fields,readProject,type Fields,type Journey,type Project} from './project.js';
import {scriptAccess} from './script-vars.js';
import {deterministic} from './deterministic.js';

// HTTP and browser rows can share deterministic actions. Runtime decisions
// (including auto instructions a provider may defer) need different evidence.
function needsExecutor(plan:Journey){
  if(plan.resolution.some(row=>row.mode==='runtime'))return true;
  let ambiguous=false;
  countSteps(plan.steps,step=>{
    if(step.ai===undefined)return;
    const ai=typeof step.ai==='string'?{instruction:step.ai}:fields(step.ai,'ai');
    if(ai.compiled===undefined&&(typeof ai.instruction!=='string'||!deterministic(ai.instruction.trim())))
      ambiguous=true;
  });
  return ambiguous;
}

// A replacement at any hop can uncover project defaults. Compare complete
// path segments: assigning a sibling or adding a field cannot remove a key.
function headerWrites({file,project,plans}:Project,plan:Journey){
  const paths=new Set<string>();
  let dynamicExtract=false;
  function add(name:unknown){
    if(typeof name==='string')paths.add(name);
  }
  function hooks(value:unknown){
    for(const calls of Object.values(fields(value??{},'hooks')))
      if(Array.isArray(calls))for(const call of calls)add(call?.save);
  }
  function local(steps:unknown[]){
    for(const raw of steps){
      const row=fields(raw,'step');
      hooks(row.hooks);
      add(row.save);
      scriptAccess(row)?.write.forEach(add);
      if(row['for-each']!==undefined)add(row.as??'item');
      if(row.repeat!==undefined||row['for-each']!==undefined)add(row.index);
      if(row.repeat!==undefined)add((row.counter as Fields|undefined)?.name);
      const request=row.request as Fields|undefined;
      if(typeof row.request==='string')dynamicExtract=true;
      for(const value of [request?.extract,request?.['extract-jsonpath']]){
        if(typeof value==='string')dynamicExtract=true;
        else if(value)Object.keys(value).forEach(add);
      }
      for(const key of ['steps','then','else','otherwise','do'])if(Array.isArray(row[key]))local(row[key]);
    }
  }
  hooks(project.hooks);
  hooks(plan.scenario.hooks);
  local(plan.steps);

  // Shared state survives iterations and can be published by another user.
  // A selected scenario must still agree with its project-wide lock.
  function shared(){
    const count=Array.isArray(project.execution)?project.execution.length:Object.keys(fields(project.scenarios,'scenarios')).length;
    // Expand other flows only for a shared reader compiled with --scenario.
    const all=plans.length===count?plans:readProject(file).plans;
    for(const {steps} of all){
      countSteps(steps,row=>{
        const action=row.publish??row.increment;
        if(action===undefined)return;
        const key=(action as Fields).name;
        paths.add(typeof key==='string'&&!key.includes('${')?'shared.'+key.replace(/^shared\./,''):'shared');
      });
    }
  }
  let checkedShared=false;
  return (ref:string)=>{
    const root=ref.split('.')[0];
    if(root==='config')return false;
    if(root==='shared'&&!checkedShared){
      shared();
      checkedShared=true;
    }
    if(dynamicExtract&&root!=='shared'&&root!=='user')return true;
    for(let path=ref;path;path=path.substring(0,path.lastIndexOf('.')))
      if(paths.has(path))return true;
    return false;
  };
}

// Follow only exact references in authored declarations. Preserve the alias
// chain so changing a binding cannot reuse a lock for a different source.
function headerMap(value:unknown,scope:Fields){
  const chain:string[]=[];
  let path:string[]=[];
  for(;;){
    const alias=typeof value==='string'&&exactTemplate.exec(value);
    if(alias){
      path=[...alias[1].split('.'),...path];
      if(path.length>128||chain.length>=128)throw Error('Variable path exceeds 128 levels');
      chain.push(path.join('.'));
      value=scope;
    }else if(!path.length)break;
    const key=path.shift()!;
    if(!value||typeof value!=='object'||!Object.hasOwn(value,key))return;
    value=(value as Fields)[key];
  }
  if(value&&typeof value==='object'&&!Array.isArray(value))return {map:value as Fields,chain};
}

function mergeHeaders(layers:Fields[]){
  const merged:Fields=Object.create(null);
  for(const layer of layers)for(const [key,value] of Object.entries(layer))merged[key.toLowerCase()]=value;
  // Removing a shadowed default must not change the order of the surviving keys.
  return Object.fromEntries(Object.keys(merged).sort().map(key=>[key,merged[key]]));
}

// Fingerprint authored declarations, never interpolated values, environment or
// credentials. A declaration enters the prefix at its first expanded consumer.
export function authoredInputs(bundle:Project,plan:Journey){
  const {project}=bundle;
  const {scenario}=plan;
  const defaults=fields(project.variables??{},'variables');
  const local=fields(scenario.variables??{},'scenario variables');
  const user={...fields(defaults.user??{},'variables.user'),...fields(local.user??{},'scenario variables.user')};
  const variables:Fields={...defaults,...local};
  if(Object.keys(user).length)variables.user=user;
  const config=fields(project.config??{},'config');
  const profiles=Object.keys(fields(project.profiles??{},'profiles'));
  let overrides:ReturnType<typeof profileValues>[]|undefined;
  function selectPath(value:unknown,path:string[],refs=pending){
    for(const [index,key] of path.entries()){
      // An exact template can alias an entire object. Carry the remaining
      // path into that declaration instead of scanning all its siblings.
      const alias=typeof value==='string'&&exactTemplate.exec(value);
      if(alias){
        const next=[alias[1],...path.slice(index)].join('.');
        if(next.split('.').length>128)throw Error('Variable path exceeds 128 levels');
        refs.add(next);
        // Where the alias occurs determines which suffix it resolves.
        return [index,value];
      }
      if(!value||typeof value!=='object'||!Object.hasOwn(value,key))return undefined;
      value=(value as Fields)[key];
    }
    scan(value,refs);
    return path.length?[path.length,value]:value;
  }
  function configuration(path:string[]){
    const [key,...rest]=path;
    // A lock can replay under any declared profile. Resolve only authored
    // inheritance, and omit profiles that do not override the referenced key.
    overrides??=profiles.map(name=>profileValues(project,name));
    const layers:Fields=Object.create(null);
    const select=(values:Fields)=>!key?selectPath(values,[]):Object.hasOwn(values,key)?{[key]:selectPath(values[key],rest)}:{};
    const base=select(config);
    overrides.forEach(({raw,sources},index)=>{
      if(!key||Object.hasOwn(sources,key)&&sources[key]!=='config')layers[profiles[index]]=select(raw);
    });
    return [base,layers];
  }
  const seen=new Set<string>();
  const pending=new Set<string>();
  const stepInputs:Record<string,string>={};
  function scan(value:unknown,refs=pending){
    if(typeof value==='string'){
      for(const match of value.matchAll(/\$\$\{|\$\{([^{}]+)\}/g))
        if(match[1])refs.add(match[1]);
    }else if(value&&typeof value==='object')Object.values(value).forEach(item=>scan(item,refs));
  }
  function headerInputs(){
    const layers=[project.headers,scenario.headers].map(layer=>
      typeof layer==='string'&&exactTemplate.test(layer)?layer:fields(layer??{},'headers'));
    if(!layers.some(layer=>typeof layer==='string')){
      const merged=mergeHeaders(layers as Fields[]);
      return Object.keys(merged).length?merged:undefined;
    }
    const replaces=headerWrites(bundle,plan);
    // Project the two maps independently for each replay profile. Only the
    // scenario layer can hide a default, even if the default itself is mutable.
    function projectHeaders(raw:Fields){
      const scope={...variables,config:raw};
      const refs=new Set<string>();
      const [base,override]=layers.map(layer=>headerMap(layer,scope));
      const aliases=[base?.chain,override?.chain];
      // Retain both possible sources for a replaceable override. Unknown
      // maps remain late-bound without disabling projection in other profiles.
      let merged;
      if(!base||!override||override.chain.some(replaces)){
        merged=[base?mergeHeaders([base.map]):layers[0],override?mergeHeaders([override.map]):layers[1]];
      }else{
        merged=mergeHeaders([base.map,override.map]);
        // An equal override still pins that key if a later request can
        // replace the inherited map. Only its provenance matters here.
        if(base.chain.some(replaces))merged=[merged,Object.keys(mergeHeaders([override.map]))];
      }
      scan(merged,refs);
      const dependencies:Fields=Object.create(null);
      for(const ref of refs)dependencies[ref]=selectPath(scope,ref.split('.'),refs);
      return createHash('sha256').update(JSON.stringify([aliases,merged,dependencies])).digest('hex');
    }
    const base=projectHeaders(config);
    overrides??=profiles.map(name=>profileValues(project,name));
    const variants:Fields=Object.create(null);
    for(const [index,{raw}] of overrides.entries()){
      const digest=projectHeaders(raw);
      if(digest!==base)variants[profiles[index]]=digest;
    }
    return [base,variants];
  }
  function fingerprint(source?:Fields){
    const inputs:Fields=Object.create(null);
    if(source){
      for(const [key,value] of Object.entries(source))if(value!==undefined)inputs[key]=value;
      scan(inputs);
    }
    // Set iteration includes references added by nested declarations. Track
    // names across steps because a changed prefix invalidates its whole suffix.
    for(const ref of pending){
      const [root,...path]=ref.split('.');
      const name=root==='config'?ref:'variable.'+ref;
      if(seen.has(name))continue;
      seen.add(name);
      if(root==='config')inputs[name]=configuration(path);
      else if(Object.hasOwn(variables,root)){
        const value=selectPath(variables[root],path);
        if(value!==undefined)inputs[name]=value;
      }
    }
    pending.clear();
    if(Object.keys(inputs).length)return createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
  }
  const browser=browserConfiguration(project,scenario);
  if(project.hooks||scenario.hooks)pending.add('user');
  const global=fingerprint({
    headers:plan.driver?undefined:headerInputs(),
    hooks:project.hooks,scenarioHooks:scenario.hooks,datasets:project.datasets,
    browser:project.browser!==undefined||scenario.browser!==undefined||scenario.browsers!==undefined?
      {names:scenario.browsers??[browser.name],options:browser.options}:undefined,
    executor:!plan.driver&&plan.executor!=='journey'&&needsExecutor(plan)?plan.executor:undefined,
  });
  function walk(steps:unknown[],parent:string){
    for(const [index,value] of steps.entries()){
      const path=parent+'['+index+']';
      const row=fields(value,'step');
      const children=['steps','then','else','otherwise','do'].filter(key=>Array.isArray(row[key]));
      for(const [key,field] of Object.entries(row))if(!children.includes(key))scan(field);
      const predicate=row.if??row.assert;
      if(typeof predicate==='string'||(predicate&&typeof predicate==='object'&&Object.hasOwn(predicate,'expression')))
        condition(predicate,name=>pending.add(name));
      for(const name of scriptAccess(row)?.read??[])pending.add(name);
      // Tools receive user context even when their arguments have no templates.
      if(row.call||row.hooks||row.ai&&typeof row.ai==='object'&&Object.hasOwn(row.ai,'tools'))pending.add('user');
      if(row.await||row.increment){
        const name=row.await?fields(row.await,'await').variable:fields(row.increment,'increment').name;
        pending.add(typeof name==='string'&&!name.includes('${')?'shared.'+name.replace(/^shared\./,''):'shared');
      }
      const digest=fingerprint();
      if(digest)stepInputs[path]=digest;
      for(const key of children)walk(row[key] as unknown[],path+'.'+key);
    }
  }
  walk(plan.steps,'steps');
  return {global,stepInputs:Object.keys(stepInputs).length?stepInputs:undefined};
}
