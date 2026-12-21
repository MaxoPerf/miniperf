import {apiCorrelationKey,locationKey,privateName,redirectStatus} from './api-location.js';
import {nativePayload,privateField,validateApiLiteral} from './api-native-payload.js';
import {isScalar,LineCounter,parseDocument,visit} from 'yaml';
import {redactProviderText} from '../assistant/provider.js';
import {redactEvidenceText} from '../evidence.js';
import {startURL} from './starter.js';
import {aiJson} from './ai-json.js';
import {parsePacing,parseThinkTime} from './pacing.js';
import {fields,list,only,positive,type Fields} from './project.js';
import {checkSourceActions} from './source-actions.js';
import {runtimeAction} from './twin.js';
import {apiAllow} from './api-destinations.js';
import {runtimeTools} from './runtime-tools.js';
import {resetNames} from './variables.js';
import {normalizeProjectKeys} from './yaml-keys.js';

export type ResponseSelector={header:string}|{location:string}|{form:string}|{text:string}|{setCookie:string}|{xml:string}|{html:string};

/** One runtime AI step on the response before it. */
export interface ApiNativeCheck {
  id:string;
  instruction:string;
  /** Absent for an assertion. */
  action?:'act'|'type'|'read';
  allow?:{origins:string[];methods:string[];calls:number};
  /** The follow-up request. Headers stay on the origin of the previous response. */
  headers?:Record<string,string>;
  body?:string;
  /** The reviewed type input. Never sent to the model. */
  input?:string;
  save?:string;
  tools?:unknown[];
}

export interface ApiNativePlan {
  scenario:string;
  isolateCookies?:boolean;
  /** Exact engine version the run requires. */
  driverVersion?:string;
  /** User N (from zero) starts after rampUpMs * N / users. */
  rampUpMs?:number;
  /** Authored rows. A user (or user iteration) owns one row by its global index. */
  datasets?:Record<string,{perIteration:boolean;rows:Record<string,string>[]}>;
  /** Set only for a worker's share, so shards never address the same row. */
  shard?:{index:number;count:number};
  users:number;
  iterations:number;
  /** Project tool and MCP declarations. Only the host reads them. */
  toolConfig?:{tools?:unknown;mcp?:unknown};
  steps:Array<{
    id:string;
    method:string;
    url:string;
    status:number;
    headers?:Record<string,string>;
    body?:string;
    /** Pause after this request passes. */
    thinkTimeMs?:number;
    extract?:Record<string,(string|number)[]|ResponseSelector>;
    query?:Record<string,string>;
    /** Milliseconds each extracted variable stays usable. Absent means the iteration. */
    ttl?:Record<string,number>;
    /** Run only while the extracted variable equals (or, with negate, differs from) the value. */
    when?:{var:string;equals:string;negate?:true};
    /** Journey spelling: send again while the status is listed, up to attempts sends in all, waiting delayMs between them. */
    retry?:{attempts:number;delayMs:number;statuses:number[]};
    /** Runs after the scenario's other steps, even when one failed. */
    cleanup?:true;
    /** One multipart file part. */
    upload?:{field:string;filename:string;contentType:string}&({content:string;base64?:undefined}|{base64:string;content?:undefined});
    /** Authored location of a step expanded from an if or repeat block. */
    path?:(string|number)[];
    /** Query parameter to dataset.column. */
    data?:Record<string,string>;
    assertions:ApiNativeCheck[];
  }>;
}

export {apiCorrelationKey} from './api-location.js';

type Datasets=NonNullable<ApiNativePlan['datasets']>;

function datasetRows(value:unknown,users:number,iterations:number):Datasets {
  const result:Datasets={};
  if(value===undefined)return result;
  let budget=100000;
  for(const [name,raw] of Object.entries(fields(value,'datasets'))){
    const where='datasets.'+name;
    if(!apiCorrelationVariable(name))throw Error('datasets requires public, non-reserved names');
    const spec=fields(raw,where);
    only(spec,['rows','file','allocation','exhaustion'],where+' (declare rows or file)');
    if(spec.file!==undefined)throw Error(where+': resolve CSV files with expandNativeApi before planning');
    const {allocation='unique-per-user',exhaustion='error'}=spec;
    if(allocation!=='unique-per-user'&&allocation!=='unique-per-iteration')
      throw Error(where+'.allocation must be unique-per-user or unique-per-iteration');
    if(exhaustion!=='error'&&exhaustion!=='reuse')throw Error(where+'.exhaustion must be error or reuse');
    const entries=list(spec.rows,where+'.rows');
    if(!entries.length||(budget-=entries.length)<0)throw Error(where+' requires 1–100000 total rows');
    let columns:string|undefined;
    const rows=entries.map(entry=>{
      const row=Object.entries(fields(entry,where+'.rows'));
      const names=row.map(([key])=>key).sort().join();
      if(!row.length||(columns??=names)!==names)throw Error(where+' rows require the same columns');
      return Object.fromEntries(row.map(([key,cell])=>{
        if(!locationKey(key))throw Error(where+' requires public column names');
        if(typeof cell!=='string'&&typeof cell!=='boolean'&&!Number.isFinite(cell))
          throw Error(where+' requires literal values');
        const text=String(cell);
        if(!text||text.length>4096||/[\r\n\t]/.test(text))throw Error(where+' requires non-empty single-line values');
        validateApiLiteral(text,where);
        return [key,text];
      }));
    });
    const perIteration=allocation==='unique-per-iteration';
    const required=perIteration?users*iterations:users;
    if(exhaustion==='error'&&rows.length<required)
      throw Error('Dataset exhausted: '+name+' needs '+required+' rows, found '+rows.length);
    result[name]={perIteration,rows};
  }
  return result;
}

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
  if(key==='setCookie')return {setCookie:field};
  if(key==='html')return {html:field};
}

// An absolute path of 1-8 unprefixed element names, optionally ending in /@attribute.
const xmlSteps=/^(?:\/[A-Za-z_][A-Za-z0-9_-]{0,63}){1,8}(?:\/@[A-Za-z_][A-Za-z0-9_-]{0,63})?$/;
function xmlSelector(value:unknown):{xml:string}|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return;
  const keys=Reflect.ownKeys(value);
  const path=keys.length===1&&keys[0]==='xml'?Object.getOwnPropertyDescriptor(value,'xml')?.value:undefined;
  if(typeof path!=='string'||!xmlSteps.test(path))return;
  if(path.split(/[\/@-]+/).some(part=>privateField.test(part)))return;
  return {xml:path};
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

function correlation(spec:Fields,url:string,where:string,origins:Map<string,string>,datasets:Datasets){
  const result:Pick<ApiNativePlan['steps'][number],'extract'|'query'|'data'|'url'>={url};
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
  for(const [key,value] of query){
    if(!apiCorrelationKey(key))throw Error(where+'.query requires public identifier keys');
    if(used.has(key.toLowerCase()))throw Error(where+'.query has a duplicate URL parameter');
    used.add(key.toLowerCase());
    const column=typeof value==='string'&&/^\$\{([A-Za-z_]\w*)\.([A-Za-z_]\w*)\}$/.exec(value);
    if(column){
      const [,name,field]=column;
      if(!Object.hasOwn(datasets,name))throw Error(where+'.query references an undeclared dataset');
      if(!Object.hasOwn(datasets[name].rows[0],field))throw Error(where+'.query references a missing dataset column');
      (result.data??={})[key]=name+'.'+field;
      continue;
    }
    const name=typeof value==='string'&&/^\$\{([A-Za-z_]\w*)\}$/.exec(value)?.[1];
    if(!name)throw Error(where+'.query requires whole variable references such as ${order}');
    const origin=origins.get(name);
    if(origin===undefined)throw Error(where+'.query requires a variable from an earlier request');
    if(origin!==target.origin)throw Error(where+'.query cannot reuse values across origins');
    (result.query??={})[key]=name;
  }
  if(extract.length){
    const formats=new Set<string>();
    result.extract=Object.fromEntries(extract.map(([name,value])=>{
      if(!apiCorrelationVariable(name))throw Error(where+'.extract requires public, non-reserved variable names');
      if(origins.has(name))throw Error(where+'.extract has a duplicate variable definition');
      const path=apiCorrelationPath(value)??responseSelector(value,spec.status)??xmlSelector(value);
      if(!path)
        throw Error(where+'.extract requires a JSON path with 1–16 public fields or array indices, e.g. $.orders[0].id, a public ID header such as {header: X-Order-Id}, {location: orderId} on a redirect, {form: orderId}, {text: orderId}, {setCookie: sid}, {xml: /orders/order/@id} or {html: formRef}');
      if(Array.isArray(path))formats.add('json');
      else if('form' in path)formats.add('form');
      else if('text' in path)formats.add('text');
      else if('xml' in path)formats.add('xml');
      else if('html' in path)formats.add('html');
      if(formats.size>1)throw Error(where+'.extract cannot mix JSON, form and text body formats');
      origins.set(name,target.origin);
      return [name,path];
    }));
  }
  return result;
}

function request(value:unknown,where:string,origins:Map<string,string>,datasets:Datasets,pause:number|undefined,...defaults:unknown[]) {
  const spec=fields(value,where);
  only(spec,['method','url','status','cookies','followRedirects','extract-jsonpath','extract','params','query','headers','body','json','thinkTime','think-time','retry','upload','cleanup','correlation'],where);
  if(spec.followRedirects!==undefined&&spec.followRedirects!==false)
    throw Error(where+'.followRedirects must be false. Native API exports check the direct response.');
  const {method='GET',url,status}=spec;
  if(typeof method!=='string'||!/^(GET|HEAD|POST|PUT|PATCH|DELETE)$/i.test(method))
    throw Error(where+'.method must be GET, HEAD, POST, PUT, PATCH or DELETE');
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
  const {url:resolved,...bindings}=correlation(spec,url,where,origins,datasets);
  const thinkTimeMs=parseThinkTime(spec,where,pause);
  return {method:method.toUpperCase(),url:resolved,status,...payload,...(thinkTimeMs&&{thinkTimeMs}),...bindings,
    ...intentExtras(spec,where,method.toUpperCase(),status,payload),...expiry(spec,where,bindings.extract)};
}

// Bindings are per user. Sharing across users or workers needs state no engine runner offers,
// so a declared shared scope is rejected rather than approximated.
function expiry(spec:Fields,where:string,extract?:Record<string,unknown>):{ttl?:Record<string,number>} {
  if(spec.correlation===undefined)return {};
  if(!spec.correlation||typeof spec.correlation!=='object'||Array.isArray(spec.correlation))
    throw Error(where+'.correlation must be a mapping of extracted variables');
  const ttl:Record<string,number>={};
  for(const [name,value] of Object.entries(spec.correlation)){
    if(!extract||!Object.hasOwn(extract,name))throw Error(where+'.correlation.'+name+' must name a variable extracted by this request');
    const option=fields(value,where+'.correlation.'+name);
    only(option,['ttl','scope'],where+'.correlation.'+name);
    if(option.scope==='shared')throw Error(where+'.correlation.'+name+'.scope shared is not supported: bindings are per user, and no engine shares values across users or workers');
    if(option.scope!==undefined&&option.scope!=='user')throw Error(where+'.correlation.'+name+'.scope must be user');
    if(option.ttl===undefined)continue;
    if(typeof option.ttl!=='number'||!Number.isInteger(option.ttl)||option.ttl<1||option.ttl>3600)
      throw Error(where+'.correlation.'+name+'.ttl must be an integer from 1 to 3600 seconds');
    ttl[name]=option.ttl*1000;
  }
  return Object.keys(ttl).length?{ttl}:{};
}

// Retries, uploads and cleanup are declared literally. Every bound is part of the review.
function intentExtras(spec:Fields,where:string,method:string,status:number,payload:{headers?:Record<string,string>;body?:string}){
  const result:Pick<ApiNativePlan['steps'][number],'retry'|'upload'|'cleanup'>={};
  if(spec.retry!==undefined){
    // The journey spelling: attempts count every send, including the first.
    const retry=fields(spec.retry,where+'.retry');
    only(retry,['attempts','delayMs','statuses'],where+'.retry');
    const {attempts,delayMs,statuses}=retry;
    if(typeof attempts!=='number'||!Number.isInteger(attempts)||attempts<2||attempts>5)throw Error(where+'.retry.attempts must be an integer from 2 to 5');
    if(typeof delayMs!=='number'||!Number.isInteger(delayMs)||delayMs<1||delayMs>60000)
      throw Error(where+'.retry.delayMs must be an integer from 1 to 60000');
    const codes=list(statuses,where+'.retry.statuses');
    if(!codes.length||codes.some(code=>![429,502,503,504].includes(code as number))||new Set(codes).size!==codes.length||codes.includes(status))
      throw Error(where+'.retry.statuses must list distinct statuses from 429, 502, 503, 504, other than the expected status');
    if(!/^(GET|HEAD)$/.test(method)||payload.body!==undefined)throw Error(where+'.retry requires a bodyless GET or HEAD');
    result.retry={attempts,delayMs,statuses:codes as number[]};
  }
  if(spec.upload!==undefined){
    const upload=fields(spec.upload,where+'.upload');
    only(upload,['field','filename','contentType','content','base64'],where+'.upload');
    const {field,filename,contentType='application/octet-stream',content,base64}=upload;
    // Exactly one body: literal text, or canonical base64 decoded to at most 32 KiB of raw bytes.
    const raw=typeof base64==='string'&&base64&&/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)?Buffer.from(base64,'base64'):undefined;
    const text=content as string,encoded=base64 as string;
    const body=(content===undefined)!==(base64===undefined)&&(base64===undefined?typeof content==='string'&&!!content&&Buffer.byteLength(text)<=32768:!!raw&&raw.length>0&&raw.length<=32768&&raw.toString('base64')===encoded);
    if(typeof field!=='string'||!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(field)||privateField.test(field)||
       typeof filename!=='string'||!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(filename)||
       typeof contentType!=='string'||!/^[a-z]+\/[a-z0-9.+-]+$/i.test(contentType)||
       !body)
      throw Error(where+'.upload requires a public field, filename, optional contentType and 1–32768 bytes of literal content or canonical base64');
    if(content!==undefined)validateApiLiteral(text,where+'.upload.content');
    if(!/^(POST|PUT|PATCH)$/.test(method)||payload.body!==undefined||payload.headers?.['content-type']!==undefined)
      throw Error(where+'.upload requires POST, PUT or PATCH without body, json or a content-type header');
    result.upload=base64===undefined?{field,filename,contentType,content:text}:{field,filename,contentType,base64:encoded};
  }
  if(spec.cleanup!==undefined){
    if(spec.cleanup!==true)throw Error(where+'.cleanup must be true when specified');
    result.cleanup=true;
  }
  return result;
}

function runtimeCheck(step:Fields,where:string,...defaults:unknown[]):Omit<ApiNativeCheck,'id'> {
  only(step,['id','mode','ai','save'],where);
  if(typeof step.ai==='string'&&/^\s*use\s+/i.test(step.ai))
    throw Error(where+': flow shorthand is unsupported. Use ai.instruction for literal text.');
  const ai=typeof step.ai==='string'?{instruction:step.ai}:fields(step.ai,where+'.ai');
  only(ai,['mode','action','instruction','allow','input','tools'],where+'.ai');
  if((step.mode!==undefined&&step.mode!=='runtime')||
     (ai.mode===undefined?step.mode:ai.mode)!=='runtime')
    throw Error(where+': set mode: runtime for an API runtime step');
  const action=runtimeAction(ai,where);
  const {instruction,input}=ai;
  const {save}=step;
  if(typeof instruction!=='string'||!instruction.trim()||instruction.length>2000||
     instruction.includes('${')||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(instruction))
    throw Error(where+'.ai.instruction must be literal, non-empty text of at most 2000 characters');
  try {
    if(redactProviderText(redactEvidenceText(instruction))!==instruction)throw Error();
    aiJson(instruction,new Set(),65536);
  }
  catch {throw Error(where+'.ai.instruction must contain only public text');}
  if(action!=='type'&&input!==undefined)throw Error(where+': input requires action: type');
  if((action==='read')!==(save!==undefined))throw Error(where+': action: read and save require each other');
  if(ai.tools!==undefined)runtimeTools(ai.tools);
  const result:Omit<ApiNativeCheck,'id'>={instruction,
    ...(Array.isArray(ai.tools)&&ai.tools.length&&{tools:ai.tools})};
  if(action==='act'||action==='type'){
    const allow=apiAllow.safeParse(ai.allow);
    if(!allow.success)
      throw Error(where+': act and type require allow: {origins: [exact HTTP(S) origins], methods, calls}');
    let payload;
    if(action==='type'){
      if(typeof input!=='string'||Buffer.byteLength(input)>32768)
        throw Error(where+': action: type requires a literal input of at most 32 KiB');
      let json:unknown;
      try {json=JSON.parse(input);} catch { /* Sent as text. */ }
      payload=nativePayload('POST',json===undefined?{body:input}:{json},where+'.ai.input',...defaults);
      result.input=input;
    }else payload=nativePayload('GET',{},where,...defaults);
    return {...result,action,allow:allow.data,...payload};
  }
  if(ai.allow!==undefined)throw Error(where+': allow applies only to act and type');
  if(action==='read'){
    if(typeof save!=='string'||!apiCorrelationVariable(save))
      throw Error(where+'.save requires a public, non-reserved variable name');
    return {...result,action,save};
  }
  return result;
}

type Flat={item:unknown;where:string;id:string;path?:(string|number)[];when?:ApiNativePlan['steps'][number]['when'];block?:boolean};

// An if or repeat block becomes ordered plain steps, so every engine sees one list.
// if: {var, equals} runs then, else runs when the value differs. repeat copies are numbered.
function flatten(actions:unknown[],scenario:string):Flat[] {
  const result:Flat[]=[];
  const plain=(item:unknown,where:string)=>{
    const step=fields(item,where);
    if(step.ai!==undefined||step.if!==undefined||step.repeat!==undefined)throw Error(where+': blocks hold plain request steps only');
    if(fields(step.request,where+'.request').extract!==undefined&&where.includes('.do'))
      throw Error(where+': a repeated step cannot extract');
    return step;
  };
  for(const [index,item] of actions.entries()){
    const where='steps['+index+']';
    const step=item&&typeof item==='object'&&!Array.isArray(item)?item as Fields:undefined;
    const path=['scenarios',scenario,'steps',index];
    if(step&&step.if!==undefined){
      only(step,['if','then','else'],where);
      const cond=fields(step.if,where+'.if');
      only(cond,['var','equals'],where+'.if');
      if(typeof cond.var!=='string'||!apiCorrelationVariable(cond.var)||typeof cond.equals!=='string'||!cond.equals||
         cond.equals.length>256||/[\x00-\x1f\x7f]/.test(cond.equals))
        throw Error(where+'.if requires var (an earlier extracted variable) and a literal equals text of 1–256 characters');
      validateApiLiteral(cond.equals,where+'.if.equals');
      for(const [branch,negate] of [['then',false],['else',true]] as const){
        if(step[branch]===undefined){if(!negate)throw Error(where+'.then is required');continue;}
        const block=list(step[branch],where+'.'+branch);
        if(!block.length||block.length>100)throw Error(where+'.'+branch+' requires 1–100 steps');
        for(const [j,child] of block.entries()){
          const at=where+'.'+branch+'['+j+']';
          const fieldsOf=plain(child,at);
          const id=fieldsOf.id??'step-'+(index+1)+'.'+branch+(j+1);
          if(fields(fieldsOf.request,at+'.request').cleanup!==undefined)throw Error(at+': cleanup runs at the end of the scenario, outside a block');
          result.push({item:{...fieldsOf,id},where:at,id:id as string,path:[...path,branch,j],block:true,
            when:{var:cond.var,equals:cond.equals,...(negate&&{negate:true as const})}});
        }
      }
    }else if(step&&step.repeat!==undefined){
      only(step,['repeat','do'],where);
      const {repeat}=step;
      if(typeof repeat!=='number'||!Number.isInteger(repeat)||repeat<1||repeat>20)throw Error(where+'.repeat must be an integer from 1 to 20');
      const block=list(step.do,where+'.do');
      if(!block.length||block.length>100)throw Error(where+'.do requires 1–100 steps');
      for(let k=1;k<=repeat;k++)for(const [j,child] of block.entries()){
        const at=where+'.do['+j+']';
        const fieldsOf=plain(child,at);
        const base=fieldsOf.id??'step-'+(index+1)+'.'+(j+1);
        if(fields(fieldsOf.request,at+'.request').cleanup!==undefined)throw Error(at+': cleanup runs at the end of the scenario, outside a block');
        result.push({item:{...fieldsOf,id:base+'.r'+k},where:at+' (repeat '+k+')',id:base+'.r'+k,path:[...path,'do',j],block:true});
      }
    }else result.push({item,where,id:'step-'+(index+1)});
  }
  return result;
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
  only(project,['version','execution','scenarios','headers','datasets','tools','mcp','driverVersion','driver-version'],'project');
  if(project.version!==1)throw Error('API plan requires version: 1');
  const execution=list(project.execution,'execution');
  if(execution.length!==1)throw Error('API plan requires exactly one execution');
  const row=fields(execution[0],'execution[0]');
  only(row,['executor','scenario','concurrency','iterations','rampUp','ramp-up'],'execution[0]');
  if(project.driverVersion!==undefined&&project['driver-version']!==undefined)throw Error('API plan declares driverVersion twice');
  const driverVersion=project.driverVersion??project['driver-version'];
  if(driverVersion!==undefined&&(typeof driverVersion!=='string'||!/^\d+\.\d+(\.\d+)?$/.test(driverVersion)))
    throw Error('driverVersion must be an exact version such as "1.2.3"');
  if(row.executor!=='http')throw Error('API plan requires executor: http');
  const users=positive(row.concurrency===undefined?1:row.concurrency,'concurrency',10000);
  const pacing=parsePacing(row);
  const iterations=pacing.iterations??1;
  const {rampMs}=pacing;
  if(rampMs>3600000)throw Error('rampUp must not exceed one hour');
  const {scenario}=row;
  const scenarios=fields(project.scenarios,'scenarios');
  if(typeof scenario!=='string'||!scenario.trim()||scenario.length>128||/[\x00-\x1f\x7f]/.test(scenario)||
     scenario.includes('${')||Object.keys(scenarios).length!==1||!Object.hasOwn(scenarios,scenario))
    throw Error('Define one literal scenario matching execution[0].scenario (1–128 characters)');
  checkSourceActions(doc,'API plan',lines,scenario);
  const source=fields(scenarios[scenario],'scenario');
  only(source,['steps','headers','thinkTime','think-time'],'scenario');
  const pause=parseThinkTime(source,'scenario');
  const actions=list(source.steps,'scenario.steps');
  if(!actions.length||actions.length>10000)throw Error('API plan requires 1–10000 steps');
  if(!Number.isSafeInteger(users*iterations*actions.length))
    throw Error('Total step count must be a safe integer');
  const datasets=datasetRows(project.datasets,users,iterations);
  let isolated=0;
  const steps:ApiNativePlan['steps']=[];
  const ids=new Set<string>();
  const origins=new Map<string,string>();
  // Origins the latest response can come from. A follow-up widens them to its allow list.
  let current:string[]=[];
  const flat=flatten(actions,scenario);
  if(flat.length>10000)throw Error('API plan requires 1–10000 steps');
  let cleaning=false;
  for(const {item,where,when,path,block,id:fallback} of flat){
    const step=fields(item,where);
    const {id=fallback}=step;
    if(typeof id!=='string'||!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(id)||ids.has(id))
      throw Error(where+': invalid or duplicate step id');
    ids.add(id);
    if(step.ai!==undefined){
      const latest=steps.at(-1);
      if(!latest)throw Error(where+': API runtime steps require a preceding request');
      if(latest.when||latest.retry||latest.cleanup||latest.upload)
        throw Error(where+': runtime steps cannot follow a conditional, retried, cleanup or upload request');
      const check=runtimeCheck(step,where,project.headers,source.headers);
      if(check.allow)current=check.allow.origins;
      if(check.save!==undefined){
        if(origins.has(check.save))throw Error(where+'.save has a duplicate variable definition');
        // A value from one of several origins can never be sent back to any.
        origins.set(check.save,current.length===1?current[0]:'');
      }
      latest.assertions.push({id,...check});
    }else{
      only(step,['id','request'],where);
      const cookies=fields(step.request,where+'.request').cookies;
      if(cookies!==undefined){
        if(cookies!==false)throw Error(where+'.request.cookies must be false when specified');
        isolated++;
      }
      const next=request(step.request,where+'.request',origins,datasets,pause,project.headers,source.headers);
      if(next.cleanup)cleaning=true;
      else if(cleaning)throw Error(where+': steps after a cleanup step must be cleanup steps');
      if(when){
        if(!origins.has(when.var))throw Error(where+': if requires an earlier extracted variable: '+when.var);
        if(next.extract)throw Error(where+': a conditional step cannot extract');
      }
      current=[new URL(next.url).origin];
      steps.push({id,...next,...(when&&{when}),...(block&&{path}),assertions:[]});
    }
  }
  if(isolated&&(isolated!==steps.length||!steps.some(s=>s.assertions.length)))
    throw Error('Native cookie isolation requires cookies: false on every request and a runtime assertion');
  const bound=new Set(steps.flatMap(step=>Object.values(step.data??{}).map(ref=>ref.split('.')[0])));
  const unused=Object.keys(datasets).find(name=>!bound.has(name));
  if(unused)throw Error('Unused dataset: '+unused);
  const granted=steps.some(step=>step.assertions.some(check=>check.tools));
  const toolConfig={...(project.tools!==undefined&&{tools:project.tools}),...(project.mcp!==undefined&&{mcp:project.mcp})};
  if(!granted&&Object.keys(toolConfig).length)throw Error('Unused tools: no runtime step lists ai.tools');
  if(granted&&project.tools===undefined)throw Error('ai.tools requires a project tools section');
  return {scenario,users,iterations,steps,...(granted&&{toolConfig}),...(rampMs&&{rampUpMs:rampMs}),...(bound.size&&{datasets}),...(isolated&&{isolateCookies:true}),...(typeof driverVersion==='string'&&{driverVersion})};
}
