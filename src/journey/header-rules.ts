import {fields} from './project.js';

export type HeaderValues=Record<string,string|number|boolean|null>;
/** One scope of headers, broadest first. `match` limits a layer to an origin and path. */
export type HeaderLayer={headers:HeaderValues; match?:{origin:string;path:string}};

// HTTP needs explicit removals until the transport applies its cookie policy.
export function mergeRequestHeaders(...sources:unknown[]) {
  const result:Record<string,string|null> = Object.create(null);
  for(const source of sources) for(const [key,value] of Object.entries(fields(source??{},'headers'))) {
    if(value!==null && typeof value!=='string') throw Error('Expected a string header');
    result[key.toLowerCase()]=value;
  }
  return result;
}

export function ruleTarget(pattern:string):NonNullable<HeaderLayer['match']> {
  const url=URL.parse(pattern);
  // Never echo the pattern. A resolved variable could put a secret in it.
  if(!url||!['http:','https:'].includes(url.protocol)||url.username||url.password||/[*?#]/.test(pattern))
    throw Error('headerRules keys must be an HTTP(S) origin with an optional path, without credentials, ?, # or *. A path covers everything below it.');
  return {origin:url.origin,path:url.pathname};
}

/**
 * plain and rules start with the project and scenario. A rule overrides plain
 * headers of its own scope. Narrower plain scopes override both.
 */
export function headerLayers(plain:unknown[],rules:unknown[]):HeaderLayer[] {
  return plain.flatMap((headers,scope)=>[
    {headers:mergeRequestHeaders(headers)},
    ...((rules[scope]??[]) as [string,unknown][]).map(([pattern,values])=>(
      {match:ruleTarget(pattern),headers:mergeRequestHeaders(values)})),
  ]);
}

function covers({origin,path}:NonNullable<HeaderLayer['match']>,url:URL) {
  return url.origin===origin&&(url.pathname===path||url.pathname.startsWith(path.endsWith('/')?path:path+'/'));
}

/**
 * Effective headers for one request. Without `plain`, unscoped values are withheld
 * (their removals still apply). `rule` marks an entry decided by a matching rule.
 */
export function composeHeaders(layers:HeaderLayer[],url:URL,plain:boolean) {
  const result=new Map<string,{name:string;value:string|number|boolean|null;rule:boolean}>();
  for(const layer of layers) {
    if(layer.match&&!covers(layer.match,url))continue;
    for(const [name,value] of Object.entries(layer.headers)) {
      if(!layer.match&&!plain&&value!==null)continue;
      const key=name.toLowerCase(),before=result.get(key);
      result.set(key,{name,value,rule:!!layer.match||value===null&&before?.value===null&&before.rule});
    }
  }
  return result;
}
