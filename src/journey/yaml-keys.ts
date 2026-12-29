import {addedProjectEvents,browserActions,controlActions,loopEvents,projectEvents} from './declarations.js';

import {aliasFor,YamlKeyConflict} from '../yaml-spelling.js';
export {aliasFor,YamlKeyConflict} from '../yaml-spelling.js';

// Only fields with multiple spellings and paths leading to them need a rule.
// Names in dictionaries (scenarios, servers, page elements…) are user data.
type Rule={
  aliases?:Map<string,string>;
  fields?:Record<string,Rule>;
  values?:Rule;
  items?:Rule;
};
function aliases(...keys:string[]) {
  return new Map(keys.map(key=>[aliasFor(key),key]));
}
const literal:Rule={};
const timeout:Rule={aliases:aliases('timeoutMs')};
const tool:Rule={...timeout,fields:{functions:{values:{aliases:aliases('readOnly')}}}};
const server:Rule={aliases:aliases('expectedVersion')};
const browser:Rule={aliases:aliases('executablePath','baseURL','wsEndpoint','frameOrigin','credentialsRef')};
const hooks:Rule={aliases:aliases(...projectEvents,...addedProjectEvents,...loopEvents)};
const condition:Rule={aliases:aliases('notEquals')};
// Destination names are user data. Only the options of one selector have two spellings.
const selectorOptions:Rule={values:{aliases:aliases('match-no','use-namespaces','ignore-whitespace','validate-xml','use-tolerant-parser')}};
const request:Rule={
  aliases:aliases('thinkTime','cookieTransfer','followRedirects','extract-jsonpath','extract-regexp','extract-xpath',
    'extract-css-jquery','assert-jsonpath'),
  fields:{extract:selectorOptions,'extract-regexp':selectorOptions,'extract-xpath':selectorOptions,'extract-css-jquery':selectorOptions,
    retry:{aliases:aliases('delayMs')},upload:{aliases:aliases('contentType')},'assert-jsonpath':{items:{aliases:aliases('expected-value')}}},
};
const protocol:Rule={
  aliases:aliases('extract-jsonpath','assert-jsonpath'),
  fields:{'assert-jsonpath':{items:{aliases:aliases('expected-value')}}},
};
const selectors=['testId','elementId'];
const selector:Rule={aliases:aliases(...selectors)};
const choices:Rule={...selector,items:selector};
const actionOptions=['ignoreCase','fullPage','queryParam',...selectors];
const targets={target:choices,source:choices,selector:choices,locators:choices};
const action:Rule={aliases:aliases(...actionOptions),fields:targets,items:selector};
const actions=Object.fromEntries(browserActions.map(name=>[name,action]));
const formInputs:Rule={};
// A pin may be any action of a lock row, also one that is no step of its own.
const lockOnly=['doubleClick','contextClick','mouseDown','mouseUp','mouseOut','editContent','openWindow','switchWindow','closeWindow','resizeWindow',
  'maximizeWindow','switchFrame','echoString','storeAttribute','storeTitle','storeString','storeUrl','storeStorage','storeCookie','setCookie','clearCookies',
  'resetVariables','storeEval','assertEval','assertPageContains','httpAssert'].filter(name=>!browserActions.includes(name as never));
const compiled:Rule={aliases:aliases(...browserActions,...lockOnly),
  fields:{...actions,...Object.fromEntries(lockOnly.map(name=>[name,action])),request:{aliases:aliases('followRedirects')}}};
const steps:Rule={};
steps.items={
  aliases:aliases(...browserActions,...controlActions,...actionOptions,'maxAttempts','visualIgnore'),
  fields:{
    ...actions,...targets,steps,then:steps,else:steps,do:steps,hooks,request,websocket:protocol,grpc:protocol,
    if:condition,assert:condition,await:timeout,pop:timeout,barrier:timeout,
    while:condition,until:condition,switch:condition,decide:condition,cases:{values:steps},
    waitFor:{...action,aliases:aliases(...actionOptions,'maxAttempts')},
    'for-each':{fields:{elements:choices}},
    ai:{aliases:aliases('formInputs'),fields:{formInputs,compiled:{...compiled,items:compiled}}},
  },
};
const scenario:Rule={
  aliases:aliases('variablesLifetime','flowSnapshot','headerRules','thinkTime','recordedResponses','runtimeAi','requestHooks'),
  fields:{browser,steps,hooks,load:{aliases:aliases('protocolVus','browserVus')},runtimeAi:{fields:{sampling:{aliases:aliases('iterationsEvery')}}}},
};
const project:Rule={
  aliases:aliases('variablesLifetime','headerRules','driverVersion','baseURL'),
  fields:{
    browser,hooks,scenarios:{values:scenario},tools:{values:tool},
    mcp:{fields:{servers:{values:server}}},
  },
};
const flow:Rule={fields:{steps,elements:{values:action}}};

function normalize(value:unknown,root:Rule):unknown {
  // A YAML anchor may serve as both settings and literal data. Reuse a copy
  // only within the same grammar context, and reject cycles across contexts.
  const active=new Set<object>();
  const cache=new WeakMap<object,Map<Rule,unknown>>();
  function visit(node:unknown,rule:Rule):unknown {
    // Flow parameters are bound before compilation. Reject substitutions in
    // the authored mapping before a parameter can become a literal fixture.
    if(rule===formInputs && (typeof node==='string'||node&&typeof node==='object'&&
        Object.values(node).some(value=>typeof value==='string'&&value.includes('${'))))
      throw Error('ai.formInputs requires literal public values');
    if(node===null||typeof node!=='object') return node;
    if(active.has(node)) throw Error('YAML alias cycle');
    const copies=cache.get(node)??new Map<Rule,unknown>();
    if(copies.has(rule)) return copies.get(rule);
    active.add(node);
    const copy=Array.isArray(node)
      ?node.map(item=>visit(item,rule.items??literal))
      :Object.fromEntries(Object.entries(node).map(([key,child])=>{
        const canonical=rule.aliases?.get(key)??key;
        if(canonical!==key&&Object.hasOwn(node,canonical))
          throw new YamlKeyConflict(canonical,key);
        const next=rule.fields&&Object.hasOwn(rule.fields,canonical)?rule.fields[canonical]:rule.values;
        return [canonical,visit(child,next??literal)];
      }));
    active.delete(node);
    copies.set(rule,copy);
    cache.set(node,copies);
    return copy;
  }
  return visit(value,root);
}

export function normalizeProjectKeys(value:unknown):unknown {return normalize(value,project);}
export function normalizeFlowKeys(value:unknown):unknown {return normalize(value,flow);}
export function normalizeToolKeys(value:unknown):unknown {return normalize(value,tool);}
export function normalizeServerKeys(value:unknown):unknown {return normalize(value,server);}

type Mapping=Record<string,unknown>;
const mapping=(value:unknown):value is Mapping=>!!value&&typeof value==='object'&&!Array.isArray(value);
const stepLists=['steps','then','else','do','otherwise'];

/** A reference in `request` may give an address or a whole request. */
export const requestValue=(value:unknown)=>typeof value==='string'?{url:value}:value;

// Short forms become the long ones when a file is read, so plans, locks and exports
// only ever see the long form. Takes a normalized project or flow and changes that copy.
export function expandShortForms(value:unknown):boolean {
  let changed=false;
  function visit(steps:unknown){
    if(!Array.isArray(steps))return;
    for(const step of steps){
      if(!mapping(step))continue;
      // A lone reference may hold a whole request. It is read when its value is known, see requestValue.
      if(typeof step.request==='string'&&!/^\s*\$\{[^}]*\}\s*$/.test(step.request)){step.request={url:step.request};changed=true;}
      for(const spec of [step.request,step.websocket,step.grpc]){
        const checks=mapping(spec)?spec['assert-jsonpath']:undefined;
        // Only a map of paths is short. Anything else keeps the refusal of the list form.
        if(!mapping(checks)||!Object.keys(checks).length||!Object.keys(checks).every(path=>path.startsWith('$')))continue;
        (spec as Mapping)['assert-jsonpath']=Object.entries(checks).map(([jsonpath,expected])=>({jsonpath,'expected-value':expected}));
        changed=true;
      }
      for(const key of stepLists)visit(step[key]);
      if(mapping(step.cases))Object.values(step.cases).forEach(visit);
    }
  }
  if(mapping(value)){
    visit(value.steps);
    if(mapping(value.scenarios))for(const scenario of Object.values(value.scenarios))if(mapping(scenario))visit(scenario.steps);
  }
  return changed;
}

/** `baseURL` is scheme, host and port, or one reference that holds them. */
export function projectBaseURL(value:unknown):string|undefined {
  if(value===undefined)return;
  if(typeof value==='string'){
    const reference=/^\$\{[^}]+\}\/?$/.test(value);
    const literal=value.replace(/\$\{[^}]+\}/g,'0');
    if(reference||/^https?:\/\/[^\/?#@\s]+\/?$/i.test(literal))return value.replace(/\/$/,'');
    if(/^https?:\/\/[^\/?#\s]+[\/?#]/i.test(literal))throw Error('baseURL must not have a path. Put it in the steps.');
  }
  throw Error('baseURL must be an http or https address with a host and an optional port.');
}

export const startsWithOneSlash=(value:unknown):value is string=>typeof value==='string'&&/^\/(?!\/)/.test(value);
/** A referenced address is only known when it is sent, so it gets the base there. */
export const basedURL=(url:unknown,base:unknown)=>base!==undefined&&startsWithOneSlash(url)?String(base).replace(/\/$/,'')+url:url;

/** Put the base in front of every address that starts with one slash. Steps without one are returned as they are.
 * `inPlace` keeps the identity of compiled steps, which carry their reviewed bindings. */
export function withBaseURL(steps:unknown[],base:string,browserBase?:unknown,inPlace=false):unknown[] {
  function socket(path:string){
    const scheme=/^http(s?):/i.exec(base);
    if(!scheme)throw Error('baseURL is a reference, so it cannot serve the websocket address '+path+'. Write the full address.');
    return 'ws'+scheme[1]+base.slice(scheme[0].length-1)+path;
  }
  function address(spec:unknown,join=(path:string)=>base+path){
    return mapping(spec)&&startsWithOneSlash(spec.url)?{...spec,url:join(spec.url)}:spec;
  }
  // The browser resolves go against its own base, so ours applies only without one.
  const go=(value:unknown)=>browserBase!==undefined?value:startsWithOneSlash(value)?base+value:address(value);
  function one(raw:unknown):unknown {
    if(!mapping(raw))return raw;
    let step=raw;
    const set=(key:string,value:unknown)=>{
      if(value===step[key])return;
      if(inPlace)step[key]=value;else step={...step,[key]:value};
    };
    if('request' in step)set('request',address(step.request));
    if('websocket' in step)set('websocket',address(step.websocket,socket));
    // The read a wait or a loop repeats.
    if('refresh' in step)set('refresh',address(step.refresh));
    if(mapping(step.waitFor)&&'refresh' in step.waitFor){
      const refresh=address(step.waitFor.refresh);
      if(refresh!==step.waitFor.refresh)set('waitFor',{...step.waitFor,refresh});
    }
    if('go' in step)set('go',go(step.go));
    if(step.action==='go'&&browserBase===undefined&&startsWithOneSlash(step.url))set('url',base+step.url);
    if(mapping(step.ai)&&step.ai.compiled!==undefined){
      const pins=step.ai.compiled,next=Array.isArray(pins)?list(pins):one(pins);
      if(next!==pins)set('ai',{...step.ai,compiled:next});
    }
    for(const key of stepLists)if(Array.isArray(step[key]))set(key,list(step[key] as unknown[]));
    if(mapping(step.cases)){
      const entries=Object.entries(step.cases).map(([name,arm])=>[name,Array.isArray(arm)?list(arm):arm] as const);
      if(entries.some(([name,arm])=>arm!==(step.cases as Mapping)[name]))set('cases',Object.fromEntries(entries));
    }
    return step;
  }
  function list(items:unknown[]):unknown[] {
    const next=items.map(one);
    if(next.every((item,index)=>item===items[index]))return items;
    if(!inPlace)return next;
    next.forEach((item,index)=>{items[index]=item;});
    return items;
  }
  return list(steps);
}
