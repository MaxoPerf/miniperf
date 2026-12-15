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

// A replacement can uncover defaults. Writes to individual fields can
// change values, but cannot remove the other keys in the map.
function headerWrites({file,project,plans}:Project,plan:Journey){
  const paths=new Set<string>();
  const requests:unknown[]=[];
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
      for(const request of [row.request,row.websocket,row.grpc])if(request!==undefined)requests.push(request);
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
  return (scope:Fields)=>{
    const extracted=new Set<string>();
    const selectors=new Set<string>();
    let dynamic=false;
    function ensureShared(ref:string){
      if(!checkedShared&&(ref==='shared'||ref.startsWith('shared.'))){
        shared();
        checkedShared=true;
      }
    }
    function replaced(ref:string){
      const root=ref.split('.')[0];
      if(root==='config')return false;
      ensureShared(ref);
      if(root!=='shared'&&root!=='user'&&(dynamic||extracted.has(root)))return true;
      for(let path=ref;path;path=path.substring(0,path.lastIndexOf('.')))
        if(paths.has(path))return true;
      return false;
    }
    function children(ref:string){
      ensureShared(ref);
      const result=new Set<string>();
      for(const path of paths)if(path.startsWith(ref+'.'))result.add(path.slice(ref.length+1).split('.')[0]);
      return result;
    }
    // Selector names are destinations, never templates. Collect all of them
    // before checking whether an extraction can replace another selector map.
    for(const request of requests)for(const key of ['extract','extract-jsonpath','extract-regexp','extract-xpath','extract-css-jquery']){
      const source=mapSource(request,scope,[key]);
      if(!source){dynamic=true;continue;}
      Object.keys(source.map).forEach(name=>extracted.add(name));
      for(const ref of source.reads){
        selectors.add(ref);
        children(ref).forEach(name=>extracted.add(name));
      }
    }
    if([...selectors].some(replaced))dynamic=true;
    return {replaced,children};
  };
}

// createVariables clones a binding when its declaration is initialized.
// Keep the full authored chain for edits, but only observe writes visible at
// each read. Ordinary defaults initialize before saved values are restored.
// A new iteration can see previous user/shared writes, a new user can see
// shared writes, and shared/config declarations precede all runtime writes.
function mapSource(value:unknown,scope:Fields,path:string[]=[]){
  const chain:string[]=[];
  const reads:string[]=[];
  let phase:'request'|'iteration'|'user'|'initial'='request';
  let optional=path.length>0;
  for(;;){
    const alias=typeof value==='string'&&exactTemplate.exec(value);
    if(alias){
      path=[...alias[1].split('.'),...path];
      if(path.length>128||chain.length>=128)throw Error('Variable path exceeds 128 levels');
      const [root]=path;
      const ref=path.join('.');
      chain.push(ref);
      if(root==='config'||phase==='initial')phase='initial';
      else if(root==='shared'){
        reads.push(ref);
        phase='initial';
      }else if(phase!=='user'){
        if(phase==='request'||root==='user')reads.push(ref);
        phase=root==='user'?'user':'iteration';
      }
      value=scope;
    }else if(!path.length)break;
    const key=path.shift()!;
    if(!value||typeof value!=='object')return;
    if(!Object.hasOwn(value,key)){
      if(optional&&!path.length)return {map:{},chain,reads,phase};
      return;
    }
    if(!path.length)optional=false;
    value=(value as Fields)[key];
  }
  if(value&&typeof value==='object'&&!Array.isArray(value))return {map:value as Fields,chain,reads,phase};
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
    const writes=headerWrites(bundle,plan);
    // Project the two maps independently for each replay profile. Only the
    // scenario layer can hide a default, even if the default itself is mutable.
    function projectHeaders(raw:Fields){
      const scope={...variables,config:raw};
      const refs=new Set<string>();
      const {replaced,children}=writes(scope);
      const mutable=new Set<string>();
      const [base,override]=layers.map(layer=>{
        const source=mapSource(layer,scope);
        if(!source)return;
        const map=mergeHeaders([source.map]);
        // Assignments are case-sensitive and preserve insertion order. If
        // spellings collide, a write may update an earlier entry instead of
        // appending the winner. Keep that order only on the affected layer.
        const writes=new Map<string,Set<string>>();
        for(const ref of source.reads)for(const name of children(ref)){
          const key=name.toLowerCase();
          mutable.add(key);
          if(!writes.has(key))writes.set(key,new Set());
          writes.get(key)!.add(name);
        }
        for(const [key,names] of writes){
          if(!Object.hasOwn(map,key))continue;
          const order=Object.keys(source.map).filter(name=>name.toLowerCase()===key);
          if(order.length>1||names.size>1)map[key]=[map[key],order];
        }
        return {...source,map};
      });
      const aliases=[base?.chain,override?.chain];
      // Retain both possible sources for a replaceable override. Unknown
      // maps remain late-bound without disabling projection in other profiles.
      let merged:unknown;
      if(!base||!override||override.reads.some(replaced)){
        merged=[base?.map??layers[0],override?.map??layers[1]];
      }else{
        const effective=mergeHeaders([base.map,override.map]);
        // Equal authored values can diverge after a write. Preserve the
        // winning layer for affected keys without hashing hidden defaults.
        const whole=base.reads.some(replaced);
        const pinned=Object.keys(override.map).filter(key=>{
          if(whole||mutable.has(key))return true;
          if(base.phase===override.phase)return false;
          // The same expression can read a snapshot in one layer and a current
          // value in the other. Only values fixed for the whole run are alike.
          const names=new Set<string>();
          scan(effective[key],names);
          return [...names].some(ref=>!/^(?:(?:config|env|secret|tunnel|run)\.|user\.id$)/.test(ref));
        });
        merged=pinned.length?[effective,pinned]:effective;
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
  // Rule keys can reference variables too, and scan() only walks values. The
  // references resolve for every replay profile like any other authored input.
  const headerRules=plan.driver?[]:[project.headerRules,scenario.headerRules];
  for(const rules of headerRules)scan(Object.keys(fields(rules??{},'headerRules')));
  const global=fingerprint({
    headers:plan.driver?undefined:headerInputs(),
    headerRules:headerRules[0],scenarioHeaderRules:headerRules[1],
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
