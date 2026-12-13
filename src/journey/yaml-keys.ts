import {browserActions,controlActions,loopEvents,projectEvents} from './declarations.js';

/** The alternate spelling of a grammar key. Values and author-defined names are never converted. */
export function aliasFor(key:string):string {
  if(key==='base-url') return 'baseURL';
  if(key.includes('-')) return key.replace(/-([a-z])/g,(_,letter:string)=>letter.toUpperCase());
  return key.replace(/([a-z0-9])([A-Z])/g,'$1-$2').replace(/([A-Z])([A-Z][a-z])/g,'$1-$2').toLowerCase();
}

// Only grammar-owned key names are safe to return to a remote assistant.
export class YamlKeyConflict extends Error {
  readonly diagnostic;
  constructor(canonical:string, alias:string) {
    super(`Choose either ${canonical} or ${alias}, not both`);
    this.diagnostic = {code:'conflicting_yaml_keys', message:this.message};
  }
}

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
const server:Rule={aliases:aliases('expectedVersion')};
const browser:Rule={aliases:aliases('executablePath','baseURL','wsEndpoint')};
const hooks:Rule={aliases:aliases(...projectEvents,...loopEvents)};
const condition:Rule={aliases:aliases('notEquals')};
const request:Rule={
  aliases:aliases('cookieTransfer','followRedirects','extract-jsonpath','assert-jsonpath'),
  fields:{'assert-jsonpath':{items:{aliases:aliases('expected-value')}}},
};
const selectors=['testId','elementId'];
const selector:Rule={aliases:aliases(...selectors)};
const choices:Rule={...selector,items:selector};
const actionOptions=['ignoreCase','fullPage','queryParam',...selectors];
const targets={target:choices,source:choices,selector:choices,locators:choices};
const action:Rule={aliases:aliases(...actionOptions),fields:targets,items:selector};
const actions=Object.fromEntries(browserActions.map(name=>[name,action]));
const compiled:Rule={aliases:aliases(...browserActions),fields:actions};
const steps:Rule={};
steps.items={
  aliases:aliases(...browserActions,...controlActions,...actionOptions),
  fields:{
    ...actions,...targets,steps,then:steps,else:steps,do:steps,hooks,request,
    if:condition,assert:condition,await:timeout,pop:timeout,barrier:timeout,
    'for-each':{fields:{elements:choices}},
    ai:{fields:{compiled:{...compiled,items:compiled}}},
  },
};
const scenario:Rule={
  aliases:aliases('variablesLifetime','flowSnapshot'),
  fields:{browser,steps,hooks},
};
const project:Rule={
  aliases:aliases('variablesLifetime'),
  fields:{
    browser,hooks,scenarios:{values:scenario},tools:{values:timeout},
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
export function normalizeToolKeys(value:unknown):unknown {return normalize(value,timeout);}
export function normalizeServerKeys(value:unknown):unknown {return normalize(value,server);}
