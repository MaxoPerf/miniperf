import {createHash} from 'node:crypto';
import {profileValues} from './variables.js';
import {condition} from './conditions.js';
import {browserConfiguration,fields,type Fields,type Journey} from './project.js';
import {scriptAccess} from './script-vars.js';

// Fingerprint authored declarations, never interpolated values, environment or
// credentials. A declaration enters the prefix at its first expanded consumer.
export function authoredInputs(project:Fields,plan:Journey){
  const {scenario}=plan;
  const defaults=fields(project.variables??{},'variables');
  const local=fields(scenario.variables??{},'scenario variables');
  const user={...fields(defaults.user??{},'variables.user'),...fields(local.user??{},'scenario variables.user')};
  const variables:Fields={...defaults,...local};
  if(Object.keys(user).length)variables.user=user;
  const config=fields(project.config??{},'config');
  const profiles=Object.keys(fields(project.profiles??{},'profiles'));
  let overrides:ReturnType<typeof profileValues>[]|undefined;
  function configuration(key?:string){
    // A lock can replay under any declared profile. Resolve only authored
    // inheritance, and omit profiles that do not override the referenced key.
    overrides??=profiles.map(name=>profileValues(project,name));
    const layers:Fields=Object.create(null);
    const select=(values:Fields)=>!key?values:Object.hasOwn(values,key)?{[key]:values[key]}:{};
    overrides.forEach(({raw,sources},index)=>{
      if(!key||Object.hasOwn(sources,key)&&sources[key]!=='config')layers[profiles[index]]=select(raw);
    });
    return [select(config),layers];
  }
  const seen=new Set<string>();
  const pending=new Set<string>();
  const stepInputs:Record<string,string>={};
  function scan(value:unknown){
    if(typeof value==='string'){
      for(const match of value.matchAll(/\$\$\{|\$\{([^{}]+)\}/g))
        if(match[1])pending.add(match[1]);
    }else if(value&&typeof value==='object')Object.values(value).forEach(scan);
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
      const [root,key]=ref.split('.');
      const name=root==='config'?(key?'config.'+key:'config'):'variable.'+root;
      if(seen.has(name))continue;
      seen.add(name);
      if(root==='config')inputs[name]=configuration(key);
      else if(Object.hasOwn(variables,root))inputs[name]=variables[root];
      else continue;
      scan(inputs[name]);
    }
    pending.clear();
    if(Object.keys(inputs).length)return createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
  }
  const browser=browserConfiguration(project,scenario);
  const headers:Fields=Object.create(null);
  for(const layer of [project.headers,scenario.headers])
    for(const [key,value] of Object.entries(fields(layer??{},'headers')))headers[key.toLowerCase()]=value;
  if(project.hooks||scenario.hooks)pending.add('user');
  const global=fingerprint({
    headers:!plan.driver&&Object.keys(headers).length?headers:undefined,
    hooks:project.hooks,scenarioHooks:scenario.hooks,datasets:project.datasets,
    browser:project.browser!==undefined||scenario.browser!==undefined||scenario.browsers!==undefined?
      {names:scenario.browsers??[browser.name],options:browser.options}:undefined,
    executor:!plan.driver&&plan.resolution.some(row=>row.mode==='runtime')&&plan.executor!=='journey'?plan.executor:undefined,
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
      if(row.await||row.increment)pending.add('shared');
      const digest=fingerprint();
      if(digest)stepInputs[path]=digest;
      for(const key of children)walk(row[key] as unknown[],path+'.'+key);
    }
  }
  walk(plan.steps,'steps');
  return {global,stepInputs:Object.keys(stepInputs).length?stepInputs:undefined};
}
