import {apiCorrelationKey,locationKey,privateName,redirectStatus} from './api-location.js';
import {nativePayload,privateField,validateApiLiteral} from './api-native-payload.js';
import {isScalar,LineCounter,parseDocument,visit} from 'yaml';
import {redactProviderText} from '../assistant/provider.js';
import {redactEvidenceText} from '../evidence.js';
import {startURL} from './starter.js';
import {aiJson} from './ai-json.js';
import {parsePacing} from './pacing.js';
import {fields,list,only,positive,type Fields} from './project.js';
import {checkSourceActions} from './source-actions.js';
import {runtimeAction} from './twin.js';
import {resetNames} from './variables.js';
import {normalizeProjectKeys} from './yaml-keys.js';

export type ResponseSelector={header:string}|{location:string}|{form:string}|{text:string};

export interface ApiNativePlan {
  scenario:string;
  isolateCookies?:boolean;
  users:number;
  iterations:number;
  steps:Array<{
    id:string;
    method:string;
    url:string;
    status:number;
    headers?:Record<string,string>;
    body?:string;
    extract?:Record<string,(string|number)[]|ResponseSelector>;
    query?:Record<string,string>;
    assertions:Array<{id:string;instruction:string}>;
  }>;
}

export {apiCorrelationKey} from './api-location.js';

// A response ID crosses into a URL, so never allow arbitrary header capture.
export function apiCorrelationHeader(value:unknown):string|undefined {
  if(typeof value!=='string'||!/^x-(?:[a-z][a-z0-9]{0,30}-){1,3}id$/i.test(value))return;
  const parts=value.split('-').slice(1,-1);
  if([...parts,parts.join('')].some(part=>privateName.test(part)||privateField.test(part)))return;
  return value.toLowerCase();
}

export function responseSelector(value:unknown,status:unknown):ResponseSelector|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return;
  const keys=Reflect.ownKeys(value);
  if(keys.length!==1)return;
  const key=keys[0];
  const field=Object.getOwnPropertyDescriptor(value,key)?.value;
  if(key==='header'){
    const header=apiCorrelationHeader(field);
    if(header)return {header};
  }
  if(!locationKey(field))return;
  if(key==='location'&&typeof status==='number'&&redirectStatus(status))return {location:field};
  if(key==='form')return {form:field};
  if(key==='text')return {text:field};
}

export function apiCorrelationSegment(value:unknown):value is string|number {
  return typeof value==='string'?apiCorrelationKey(value):
    typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=65535;
}

// Numeric segments always select an array. Accept only canonical spellings so
// the approved path, candidate identity and every engine see the same rule.
export function apiCorrelationPath(value:unknown) {
  if(typeof value!=='string'||value[0]!=='$'||value.length<2)return;
  const segment=/\.([A-Za-z_]\w{0,63})|\[(0|[1-9]\d{0,4})\]/y;
  const parts:(string|number)[]=[];
  segment.lastIndex=1;
  while(segment.lastIndex<value.length){
    const match=segment.exec(value);
    if(!match||parts.length===16)return;
    const key=match[1]??Number(match[2]);
    if(!apiCorrelationSegment(key))return;
    parts.push(key);
  }
  return parts;
}

export function apiCorrelationVariable(value:string):boolean {
  if(!apiCorrelationKey(value))return false;
  try {resetNames([value]);return true;}
  catch {return false;}
}

// Match HTTP journey ordering. Keep duplicate entries until validation so a
// second spelling can never overwrite an approved binding.
function bindings(spec:Fields,where:string,...keys:string[]) {
  return keys.flatMap(key=>{
    if(spec[key]===undefined)return [];
    const pairs=Object.entries(fields(spec[key],where+'.'+key));
    if(!pairs.length)throw Error(where+'.'+key+' must be a non-empty mapping');
    return pairs;
  });
}

// Resolve an ordered literal list once. Native emitters already preserve the
// resulting URL, while their variable bindings can only represent unique keys.
function orderedQuery(target:URL,pairs:unknown,where:string,used:Set<string>,extract:boolean){
  if(!Array.isArray(pairs)||!pairs.length)throw Error(where+' requires a non-empty list of [name, value] pairs');
  const names=new Map<string,string>();
  for(const pair of pairs){
    if(!Array.isArray(pair)||pair.length!==2||!locationKey(pair[0]))
      throw Error(where+' requires [name, value] pairs with public identifier keys');
    const [key,value]=pair;
    const lower=key.toLowerCase();
    // Portable workers revalidate the resolved URL. A correlated request
    // must still have unambiguous parameters, including at that boundary.
    if(used.has(lower)||names.has(lower)&&(extract||names.get(lower)!==key))
      throw Error(where+' has a duplicate parameter across sources, spellings or with extraction');
    names.set(lower,key);
    if(typeof value!=='string'&&typeof value!=='boolean'&&
       !(Number.isFinite(value)&&(!Number.isInteger(value)||Number.isSafeInteger(value))))
      throw Error(where+' requires literal strings, numbers or booleans');
    const text=String(value);
    if(/[\r\n\t]/.test(text))throw Error(where+' requires single-line literal values');
    validateApiLiteral(text,where);
    target.searchParams.append(key,text);
  }
  try {return startURL(target.href);}
  catch {throw Error(where+' requires public query parameters');}
}

function correlation(spec:Fields,url:string,where:string,origins:Map<string,string>){
  const result:Pick<ApiNativePlan['steps'][number],'extract'|'query'|'url'>={url};
  const ordered=Array.isArray(spec.params)?'params':Array.isArray(spec.query)?'query':undefined;
  if(ordered&&spec.params!==undefined&&spec.query!==undefined)
    throw Error(where+' cannot combine params and query when using a list');
  const query=ordered?[]:bindings(spec,where,'params','query');
  const extract=bindings(spec,where,'extract-jsonpath','extract');
  if(!ordered&&!query.length&&!extract.length)return result;
  const target=new URL(url);
  // Different engines can resolve shorthand IPv4, escaped hosts or Unicode
  // differently. Compare canonical HTTP origins only for correlated requests.
  const authority=url.split(/[/?]/,3)[2].toLowerCase();
  const defaultPort=target.protocol==='http:'?'80':'443';
  if(authority!==target.host&&authority!==target.hostname+':'+defaultPort)
    throw Error(where+'.url must use a canonical origin for correlation');

  try {decodeURIComponent(target.search);}
  catch {throw Error(where+'.url contains an invalid query encoding');}
  const used=new Set<string>();
  for(const key of target.searchParams.keys()){
    if(privateName.test(key))throw Error(where+'.url must not contain sensitive query parameters');
    if(used.has(key.toLowerCase()))throw Error(where+'.query has a duplicate URL parameter');
    used.add(key.toLowerCase());
  }

  if(ordered)result.url=orderedQuery(target,spec[ordered],where+'.'+ordered,used,!!extract.length);

  // A request can both read a prior result and produce the next one. Bind its
  // inputs first so neither a self-reference nor a previous iteration can win.
  if(query.length){
    result.query=Object.fromEntries(query.map(([key,value])=>{
      if(!apiCorrelationKey(key))throw Error(where+'.query requires public identifier keys');
      if(used.has(key.toLowerCase()))throw Error(where+'.query has a duplicate URL parameter');
      used.add(key.toLowerCase());
      const name=typeof value==='string'&&/^\$\{([A-Za-z_]\w*)\}$/.exec(value)?.[1];
      if(!name)throw Error(where+'.query requires whole variable references such as ${order}');
      const origin=origins.get(name);
      if(!origin)throw Error(where+'.query requires a variable from an earlier request');
      if(origin!==target.origin)throw Error(where+'.query cannot reuse values across origins');
      return [key,name];
    }));
  }
  if(extract.length){
    const formats=new Set<string>();
    result.extract=Object.fromEntries(extract.map(([name,value])=>{
      if(!apiCorrelationVariable(name))throw Error(where+'.extract requires public, non-reserved variable names');
      if(origins.has(name))throw Error(where+'.extract has a duplicate variable definition');
      const path=apiCorrelationPath(value)??responseSelector(value,spec.status);
      if(!path)
        throw Error(where+'.extract requires a JSON path with 1–16 public fields or array indices, e.g. $.orders[0].id, a public ID header such as {header: X-Order-Id}, {location: orderId} on a redirect, {form: orderId} or {text: orderId}');
      if(Array.isArray(path))formats.add('json');
      else if('form' in path)formats.add('form');
      else if('text' in path)formats.add('text');
      if(formats.size>1)throw Error(where+'.extract cannot mix JSON, form and text body formats');
      origins.set(name,target.origin);
      return [name,path];
    }));
  }
  return result;
}

function request(value:unknown,where:string,origins:Map<string,string>,...defaults:unknown[]) {
  const spec=fields(value,where);
  only(spec,['method','url','status','cookies','followRedirects','extract-jsonpath','extract','params','query','headers','body','json'],where);
  if(spec.followRedirects!==undefined&&spec.followRedirects!==false)
    throw Error(where+'.followRedirects must be false. Native API exports check the direct response.');
  const {method='GET',url,status}=spec;
  if(typeof method!=='string'||!/^(GET|POST|PUT|DELETE)$/i.test(method))
    throw Error(where+'.method must be GET, POST, PUT or DELETE');
  if(typeof url!=='string'||!/^https?:\/\/[^/]/i.test(url)||/[\s\\#\x00-\x1f\x7f]/.test(url)||
      url.includes('${')||/^https?:\/\/[^/?]*@/i.test(url))
    throw Error(where+'.url must be a literal HTTP(S) URL without credentials or fragments');
  try {startURL(url);}
  catch {throw Error(where+'.url must be a public HTTP(S) URL without sensitive parameters');}
  // Omitting status in the journey engine accepts a range of responses. An
  // emitter enforcing a single code must never silently narrow that to 200.
  if(typeof status!=='number'||!Number.isInteger(status)||status<100||status>599)
    throw Error(where+'.status must be an explicit integer from 100 to 599');
  const payload=nativePayload(method.toUpperCase(),spec,where,...defaults);
  const {url:resolved,...bindings}=correlation(spec,url,where,origins);
  return {method:method.toUpperCase(),url:resolved,status,...payload,...bindings};
}

function assertion(step:Fields,where:string) {
  only(step,['id','mode','ai'],where);
  if(typeof step.ai==='string'&&/^\s*use\s+/i.test(step.ai))
    throw Error(where+': flow shorthand is unsupported. Use ai.instruction for literal text.');
  const ai=typeof step.ai==='string'?{instruction:step.ai}:fields(step.ai,where+'.ai');
  only(ai,['mode','action','instruction'],where+'.ai');
  if((step.mode!==undefined&&step.mode!=='runtime')||
     (ai.mode===undefined?step.mode:ai.mode)!=='runtime')
    throw Error(where+': set mode: runtime for an API assertion');
  if(runtimeAction(ai,where)!=='assert')throw Error(where+': API runtime requires action: assert');
  const {instruction}=ai;
  if(typeof instruction!=='string'||!instruction.trim()||instruction.length>2000||
     instruction.includes('${')||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(instruction))
    throw Error(where+'.ai.instruction must be literal, non-empty text of at most 2000 characters');
  try {
    if(redactProviderText(redactEvidenceText(instruction))!==instruction)throw Error();
    aiJson(instruction,new Set(),65536);
  }
  catch {throw Error(where+'.ai.instruction must contain only public text');}
  return instruction;
}

/** Validate the complete source before any native emitter runs. Do not expand
 * flows or load referenced files while parsing untrusted project text. */
export function apiNativePlan(yaml:string):ApiNativePlan {
  const lines=new LineCounter();
  const doc=parseDocument(yaml,{prettyErrors:false,lineCounter:lines});
  const issue=doc.errors[0]??doc.warnings[0];
  if(issue){
    const {line,col}=lines.linePos(issue.pos[0]);
    throw Error('API plan:'+line+':'+col+' '+issue.code);
  }
  // toJS stringifies mapping keys. Reject a boolean next to the same quoted
  // name before the conversion can silently discard a producer or consumer.
  visit(doc,{Pair(_,pair){
    if(!isScalar(pair.key)||typeof pair.key.value!=='string')throw Error('API plan requires string mapping keys');
  }});
  const project=fields(normalizeProjectKeys(doc.toJS({maxAliasCount:50})),'project');
  only(project,['version','execution','scenarios','headers'],'project');
  if(project.version!==1)throw Error('API plan requires version: 1');
  const execution=list(project.execution,'execution');
  if(execution.length!==1)throw Error('API plan requires exactly one execution');
  const row=fields(execution[0],'execution[0]');
  only(row,['executor','scenario','concurrency','iterations'],'execution[0]');
  if(row.executor!=='http')throw Error('API plan requires executor: http');
  const users=positive(row.concurrency===undefined?1:row.concurrency,'concurrency',10000);
  const iterations=parsePacing(row).iterations??1;
  const {scenario}=row;
  const scenarios=fields(project.scenarios,'scenarios');
  if(typeof scenario!=='string'||!scenario.trim()||scenario.length>128||/[\x00-\x1f\x7f]/.test(scenario)||
     scenario.includes('${')||Object.keys(scenarios).length!==1||!Object.hasOwn(scenarios,scenario))
    throw Error('Define one literal scenario matching execution[0].scenario (1–128 characters)');
  checkSourceActions(doc,'API plan',lines,scenario);
  const source=fields(scenarios[scenario],'scenario');
  only(source,['steps','headers'],'scenario');
  const actions=list(source.steps,'scenario.steps');
  if(!actions.length||actions.length>10000)throw Error('API plan requires 1–10000 steps');
  if(!Number.isSafeInteger(users*iterations*actions.length))
    throw Error('Total step count must be a safe integer');
  let isolated=0;
  const steps:ApiNativePlan['steps']=[];
  const ids=new Set<string>();
  const origins=new Map<string,string>();
  for(const [index,item] of actions.entries()){
    const where='steps['+index+']';
    const step=fields(item,where);
    const {id='step-'+(index+1)}=step;
    if(typeof id!=='string'||!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(id)||ids.has(id))
      throw Error(where+': invalid or duplicate step id');
    ids.add(id);
    if(step.ai!==undefined){
      const latest=steps.at(-1);
      if(!latest)throw Error(where+': API assertions require a preceding request');
      latest.assertions.push({id,instruction:assertion(step,where)});
    }else{
      only(step,['id','request'],where);
      const cookies=fields(step.request,where+'.request').cookies;
      if(cookies!==undefined){
        if(cookies!==false)throw Error(where+'.request.cookies must be false when specified');
        isolated++;
      }
      steps.push({id,...request(step.request,where+'.request',origins,project.headers,source.headers),assertions:[]});
    }
  }
  if(isolated&&(isolated!==steps.length||!steps.some(s=>s.assertions.length)))
    throw Error('Native cookie isolation requires cookies: false on every request and a runtime assertion');
  return {scenario,users,iterations,steps,...(isolated&&{isolateCookies:true})};
}
