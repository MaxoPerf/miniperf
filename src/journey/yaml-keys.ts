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
const request:Rule={
  aliases:aliases('thinkTime','cookieTransfer','followRedirects','extract-jsonpath','extract-regexp','extract-xpath',
    'extract-css-jquery','assert-jsonpath'),
  fields:{retry:{aliases:aliases('delayMs')},upload:{aliases:aliases('contentType')},'assert-jsonpath':{items:{aliases:aliases('expected-value')}}},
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
const compiled:Rule={aliases:aliases(...browserActions),fields:actions};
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
  aliases:aliases('variablesLifetime','headerRules','driverVersion'),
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
