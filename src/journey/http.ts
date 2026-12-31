import {failurePreview,type FailurePreview,type WireExchange} from './http-evidence.js';
import {requestEchoes} from './api-request-echoes.js';
import {replyOf} from './question-evidence.js';
import type {ProtocolReply} from './predicate.js';
import {privateField} from './api-native-payload.js';
import {markupByteLimit,matches,nativeMarkup,pick,selectorMarkup,type MarkupSelector} from './http-extract.js';
import {parseStrictJson} from './strict-json.js';
import {bodyFields,bodyFormat,locationKey,locationValues,redirectStatus} from './api-location.js';
import {setTimeout as delay} from 'node:timers/promises';
import {addAbortListener} from 'node:events';
import {createHmac} from 'node:crypto';
import {AssertionError} from 'node:assert';
import {noteFailure,type Detail} from './failures.js';
import {timeConnect} from './samples.js';
import {isDeepStrictEqual} from 'node:util';
import {entryLimit,nodeLimit,parseJsonPath,selectJsonPath} from './jsonpath.js';
import {errors, parseCookie, Headers} from 'undici';
import {z} from 'zod';
import {requestFields,requestKeys} from './declarations.js';
import type {BrowserContext} from 'playwright-core';
import {resolvedDuration} from './variables.js';
import type {TraceSession} from './trace.js';
import {composeHeaders,type HeaderLayer} from './header-rules.js';
import {badPorts,decodeBody,decoders,defaultTransport,encodeBody,nullBodyStatus,receivedHeaders,wireHeaders,type HeaderList,type TransportRequest,type Transport,
  afterResponse,beforeRequest,pluginError,pluginHeaders,pluginSend,withoutCredentials,type PluginRow,type RequestParts,type RunInspector} from './http-transport.js';

// Ordinary runs read at most this much of one response, so a hostile or broken server cannot exhaust worker memory.
const defaultResponseBytes=64*1024*1024;
const utf8=new TextDecoder();
type Context = {/** When the hold-for of a load run ends, on the clock of performance.now(). */ pollEnds?:number; onRetry?:(status:number,attempt:number)=>Promise<void>; onSensitive?:(value:unknown,explicit:boolean)=>void; timing?:{latencyMs?:number;bytes?:number;connectMs?:number}; onFailure?:(item:FailurePreview,wire?:WireExchange)=>void; trace?:TraceSession; headerOverrides?:unknown; scopedHeadersOnly?:boolean; maxResponseBytes?:number; headers?: Record<string,string|null>; layers?:HeaderLayer[]; signal: AbortSignal; cookies: Map<string,string>; parts?:RequestParts; /** A platform started this run: a text body gets no content type of its own. */ platformRun?:boolean; /** A failed request keeps its whole exchange for the caller to mask. */ fullExchange?:boolean;
  /** The default parts, as the engine took them from the registry. */ builtin?:{transport:Transport;response:ResponseParts}};
export const value = z.union([z.string(),z.number(),z.boolean()]);
const fields = z.record(z.string(),value);
const queryFields = z.union([fields,z.array(z.tuple([z.string().min(1),value])).min(1)]);

// Names are literals, just like mapping keys. Only values can reference
// variables. A resolved variable must not inject an entire pair or pair list.
export function checkQueryNames(template:unknown, resolved:Record<string,unknown>) {
  for (const field of ['params','query'] as const) {
    const pairs = resolved[field];
    if (!Array.isArray(pairs)) continue;
    const source = (template as Record<string,unknown>)?.[field];
    if (!Array.isArray(source) || pairs.some((pair,i) => {
      if (!Array.isArray(pair)) return false; // schema reports malformed entries
      const name = Array.isArray(source[i]) ? source[i][0] : undefined;
      return typeof name !== 'string' || name.replaceAll('$${','${') !== pair[0] ||
        name.replaceAll('$${','').includes('${');
    })) throw Error('HTTP '+field+' pairs require literal parameter names');
  }
}

function queryEntries(params?:z.infer<typeof queryFields>,query?:z.infer<typeof queryFields>) {
  const entries = (fields?:z.infer<typeof queryFields>) => Array.isArray(fields) ? fields : Object.entries(fields ?? {});
  const first = entries(params);
  const second = entries(query);
  const names = new Set(first.map(([name]) => name));
  if (second.some(([name]) => names.has(name)))
    throw Error('Duplicate HTTP query parameter in params and query');
  // Keep the original enumeration order for two mappings, including integer keys.
  if (!Array.isArray(params) && !Array.isArray(query)) return Object.entries({...params,...query});
  return [...first,...second];
}
const path = z.string().transform((expr,ctx)=>{
  const parsed=parseJsonPath(expr);
  if(parsed)return parsed;
  ctx.addIssue({code:'custom',message:'Expected JSONPath: fields, quoted keys, indices, [*], slices, unions, .. or [?filters] (32 segments maximum for lists)'});
  return z.NEVER;
});
const sensitive = z.boolean().optional();
// `first` takes the first match of a path that can match several values, and compares it with its type.
const first = z.literal(true).optional();
const extraction = z.union([
  path.transform((jsonpath):{jsonpath:typeof jsonpath;first?:true} => ({jsonpath})),
  z.strictObject({jsonpath:path, first, default:z.unknown().optional(), sensitive}),
  z.strictObject({form:z.string().refine(locationKey), sensitive}),
  z.strictObject({text:z.string().refine(locationKey), sensitive}),
  z.strictObject({location:z.string().refine(locationKey), sensitive}),
  z.strictObject({header:z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/), default:z.unknown().optional(), sensitive}),
  z.strictObject({cookie:z.string().min(1), default:z.unknown().optional(), sensitive}),
  ...nativeMarkup,
]);
const extractionName = z.string().regex(/^(?:user\.)?[A-Za-z_]\w*$/);
export const extracts = z.record(extractionName,extraction);
const pluginRow = {plugin:z.string(), with:z.record(z.string(),z.unknown()).optional()};
// Plugin rows are read under `extract` only, which the project check covers.
export const pluginExtracts = z.record(extractionName,z.union([extraction,z.strictObject({...pluginRow,sensitive})]));
const contains = z.union([z.string(),z.array(z.string()).min(1)]);
// The same pattern language, limits and time bound as the regex extractors.
const emptyResponse={body:'',headers:[],status:200,url:''};
const pattern = z.string().min(1).max(4096).refine(source=>{
  try {matches({kind:'regex',source,subject:'body',template:'$0$'},emptyResponse,false);return true;}
  catch {return false;}
},'Invalid regex');
const check = z.strictObject({
  subject:z.enum(['http-code','body','headers']).optional(), contains:contains.optional(),
  matches:z.array(pattern).min(1).optional(),
  status:z.number().int().optional(), not:z.boolean().optional(),
}).refine(row => row.contains !== undefined || row.status !== undefined || row.matches !== undefined);
const jsonCheck = z.strictObject({jsonpath:path,first,validate:z.boolean().optional(),'expected-value':z.unknown().optional()});
const anyCheck = z.union([check,z.strictObject(pluginRow)]);
// Shared with the WebSocket and gRPC steps.
export const responseChecks={assert:z.union([anyCheck,z.array(anyCheck)]).optional(),'assert-jsonpath':z.array(jsonCheck).optional()};
export const retryPolicy=z.strictObject({
  attempts:z.number().int().min(2).max(5),
  delayMs:z.number().int().min(1).max(60000),
  statuses:z.array(z.literal([429,502,503,504])).min(1).max(4)
    .refine(items=>new Set(items).size===items.length),
});

// A compiled line that waits for a job reads again until a field of a good answer holds the value that the line claims.
// MiniPerf adds it while it runs the line. A file cannot write it: validateRetry refuses it.
const pollPolicy=z.strictObject({attempts:z.number().int(),delayMs:z.number().int(),
  until:z.array(z.union([z.strictObject({kind:z.literal('json'),path:z.string(),equals:z.unknown()}),
    z.strictObject({kind:z.literal('status'),equals:z.number()}),z.strictObject({kind:z.literal('text'),contains:z.string()})])).min(1)});

// Check expanded flows before dispatch, and resolved inputs at the transport boundary.
export function validateRetry(input:Record<string,unknown>,compiled=false) {
  if(!Object.hasOwn(input,'retry'))return;
  if((input.method!==undefined&&(typeof input.method!=='string'||!/^(GET|HEAD)$/i.test(input.method)))||
      ['body','json','multipart','form'].some(key=>Object.hasOwn(input,key)))
    throw Error('HTTP retry requires a bodyless GET or HEAD');
  if(!retryPolicy.safeParse(input.retry).success&&!(compiled&&pollPolicy.safeParse(input.retry).success))
    throw Error('Invalid HTTP retry. Use attempts 2–5, delayMs 1–60000 and unique statuses from 429, 502, 503, 504.');
}

/** The first awaited check that this answer does not pass yet, in words. */
function unmet(status:number,body:string,until:z.infer<typeof pollPolicy>['until']){
  for(const test of until){
    if(test.kind==='status'){if(status!==test.equals)return 'the status was still not '+test.equals;continue;}
    if(test.kind==='text'){if(!body.includes(test.contains))return 'the body still did not contain '+JSON.stringify(test.contains);continue;}
    const parsed=parseJsonPath(test.path);
    let held=false;
    try {held=!!parsed&&selectJsonPath(parsed,JSON.parse(body),{entries:entryLimit,nodes:nodeLimit})[0]===test.equals;}
    catch {/* not JSON yet */}
    if(!held)return test.path+' was still not '+JSON.stringify(test.equals);
  }
}

// Never shorten a server's requested wait. If it cannot be honored, keep the
// current response and apply its normal assertion and error policy.
function retryDelay(header:string|null,minimum:number) {
  if(header===null)return minimum;
  const wait=/^\d+$/.test(header)?Number(header)*1000:
    header.endsWith(' GMT')?Date.parse(header)-Date.now():NaN;
  return Number.isFinite(wait)&&wait<=60000?Math.max(minimum,wait):undefined;
}
const schema = z.strictObject({
  // The names are `requestFields`: the check that runs in a browser reads them there.
  retry:z.union([retryPolicy,pollPolicy]).optional(),
  // The journey engine waits after the response. Loading checks the duration.
  thinkTime:value.optional(),
  url:z.string().min(1), label:z.string().optional(), method:z.string().regex(/^[a-z]+$/i).default('GET'),
  headers:z.record(z.string(),value.nullable()).optional(),params:queryFields.optional(),query:queryFields.optional(),
  json:z.json().optional(), body:z.string().optional(), form:fields.optional(),
  multipart:z.record(z.string(),z.union([value,z.strictObject({
    filename:z.string().min(1),content:z.string(),type:z.string().optional(),encoding:z.enum(['base64','utf8']).optional(),
  })])).optional(),
  auth:z.union([z.strictObject({bearer:z.string()}),z.strictObject({username:z.string(),password:z.string()})]).optional(),
  // HMAC-SHA256 over the request as it leaves, after variables, hooks and redirects.
  sign:z.strictObject({secret:z.string().min(1).max(4096),
    header:z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/).default('x-signature')}).optional(),
  timeout:z.union([z.number(),z.string()]).optional(), 'follow-redirects':z.boolean().optional(),
  followRedirects:z.boolean().optional(), cookies:z.boolean().default(true),
  cookieTransfer:z.enum(['from-browser','to-browser','both']).optional(),
  extract:pluginExtracts.optional(), 'extract-jsonpath':extracts.optional(), ...selectorMarkup,
  status:z.number().int().min(100).max(599).optional(),
  ...responseChecks,
} satisfies Record<typeof requestFields[number],z.ZodType>);
type Spec = z.infer<typeof schema>;
export {requestKeys};
const issueMessage=(issue:z.core.$ZodIssue)=>
  (issue.path[0] === 'extract' || issue.path[0] === 'extract-jsonpath') ? 'Expected JSONPath (up to 32 segments when it can match several values) or header extraction, a public Location parameter, form or text field, or a supported regex, xpath, css or cookie selector'
    : extractionKeys.some(key=>key===issue.path[0]) ? 'Unsupported or invalid selector: '+issue.message : issue.message;

/** The offline request check. A value holding ${...} is only known at run time, so it is not type checked.
 * Nothing here runs when a request is sent. */
export function checkRequest(input:unknown):{path:(string|number)[];unknown?:true;message:string}[] {
  const templated=(value:unknown)=>JSON.stringify(value)?.includes('${')??false;
  if(typeof input==='string'&&templated(input))return [];
  if(!input||typeof input!=='object'||Array.isArray(input))return [{path:[],message:'request must be a mapping with url'}];
  const {judge:_,...spec}=input as Record<string,unknown>;
  const found:ReturnType<typeof checkRequest>=[];
  if(['json','body','form','multipart'].filter(key=>spec[key]!==undefined).length>1)
    found.push({path:[],message:'HTTP request accepts only one of json, body, form or multipart'});
  if(spec.followRedirects!==undefined&&spec['follow-redirects']!==undefined)
    found.push({path:['follow-redirects'],message:'HTTP request cannot specify both followRedirects and follow-redirects'});
  for(const issue of schema.safeParse(spec).error?.issues??[]){
    const path=issue.path as (string|number)[];
    if(issue.code==='unrecognized_keys')for(const key of issue.keys)found.push({path:[...path,key],unknown:true,message:key});
    else if(!templated(path.reduce<any>((value,key)=>value?.[key],spec)))
      found.push({path,message:'Invalid HTTP request at '+path.join('.')+': '+issueMessage(issue)});
  }
  // A written address is sent as it is, after baseURL went in front of one that starts with /.
  const {url}=spec;
  if(typeof url==='string'&&url&&!url.includes('${')){
    const parsed=URL.parse(url);
    if(!parsed||!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password){
      const method=/^\s*([a-z]+)\s+\S/i.exec(url)?.[1];
      // The address is not quoted: it may hold a credential, and a managed run keeps this output.
      found.push({path:['url'],message:'Invalid HTTP request at url: '+(method
        ?'write the method apart, as request: {url: /path, method: '+method.toUpperCase()+'}'
        :'use an http or https address without credentials, or a path that starts with / when baseURL is set')});
    }
  }
  return found;
}
const extractionKeys=['extract-jsonpath','extract','extract-regexp','extract-xpath','extract-css-jquery'] as const;
type Selector = z.infer<typeof extraction>|MarkupSelector|(PluginRow&{sensitive?:boolean});
const selectorEntries=(spec:Pick<Spec,(typeof extractionKeys)[number]>)=>extractionKeys.flatMap(key=>Object.entries<Selector>(spec[key]??{}));

// Credentials by nature or by name. Short values are not marked automatically
// because masking them would blank unrelated text.
function markSensitive(name:string,selector:Selector,value:unknown,mark:Context['onSensitive']) {
  const flag='sensitive' in selector?selector.sensitive:undefined;
  if(!mark||flag===false)return;
  const source='header' in selector?selector.header:'form' in selector?selector.form:'text' in selector?selector.text:
    'location' in selector?selector.location:'';
  if(flag||'cookie' in selector||privateField.test(name)||privateField.test(source)||
    'jsonpath' in selector&&selector.jsonpath.keys.some(key=>typeof key==='string'&&privateField.test(key)))
    mark(value,!!flag);
}

function contentType(spec:Spec, headers:HeaderList) {
  if (spec.json !== undefined) {
    if (!headers.has('content-type')) headers.set('content-type',{name:'content-type',value:'application/json'});
  } else if (spec.multipart && !spec.form) headers.delete('content-type'); // The generated boundary must match the body.
}

// The same validation and normalization for a value added after composition.
const plainHeaderValue=/^(?:[!-~\x80-\xff](?:[\t -~\x80-\xff]*[!-~\x80-\xff])?)?$/;
function setHeader(headers:HeaderList,name:string,value:string) {
  headers.set(name.toLowerCase(),{name,value:plainHeaderValue.test(value)?value:new Headers([[name,value]]).get(name)!});
}

// The API jar is scoped to an exact origin and belongs to a single virtual user.
function rememberCookies(jar:Map<string,string>,url:URL,headers:Headers, active:Map<string,string>) {
  const updates:Parameters<BrowserContext['addCookies']>[0][number][]=[];
  for (const raw of headers.getSetCookie()) {
    // Normalize negative Max-Age to deletion since the parser only accepts unsigned digits.
    const cookie = parseCookie(raw.replace(/;\s*max-age\s*=\s*-\d+\s*(?=;|$)/ig,'; Max-Age=0'));
    if (!cookie?.name || cookie.unparsed?.some(field => /^partitioned=/i.test(field))) continue;
    if (cookie.name.startsWith('__Secure-') && !cookie.secure) continue;
    if (cookie.name.startsWith('__Host-') && (!cookie.secure || cookie.domain || cookie.path !== '/')) continue;
    if (cookie.sameSite === 'None' && !cookie.secure) continue;
    if (cookie.secure && url.protocol !== 'https:') continue;
    if (cookie.domain && cookie.domain.replace(/^\./,'').toLowerCase() !== url.hostname) continue;
    const directory = url.pathname.slice(0,url.pathname.lastIndexOf('/')) || '/';
    const path = cookie.path?.startsWith('/') ? cookie.path : directory;
    const key = JSON.stringify([url.origin,path,cookie.name]);
    const expires = cookie.maxAge !== undefined ? Date.now()+cookie.maxAge*1000 : Number(cookie.expires);
    const expired = expires <= Date.now();
    if (expired) {
      jar.delete(key);
      active.delete(key);
    } else {
      const entry = JSON.stringify({value:cookie.value, expires});
      jar.set(key,entry);
      if (active !== jar) active.set(key,entry);
    }
    updates.push({
      name:cookie.name, value:cookie.value, domain:url.hostname, path,
      secure:cookie.secure, httpOnly:cookie.httpOnly, sameSite:cookie.sameSite,
      expires:expired ? 1 : Number.isFinite(expires) ? Math.min(expires/1000,253402300799) : undefined,
    });
  }
  return updates;
}

// Snapshot only this origin's browser cookies into a request-local jar. Redirect
// responses update that snapshot, but browser values never seed unrelated API calls.
async function browserJar(context:BrowserContext, url:URL) {
  const jar = new Map<string,string>();
  for (const cookie of await context.cookies()) {
    if (cookie.partitionKey || (cookie.secure && url.protocol !== 'https:')) continue;
    const domain=cookie.domain.toLowerCase();
    if (domain.startsWith('.') ? !('.'+url.hostname).endsWith(domain) : domain !== url.hostname) continue;
    const expires=cookie.expires < 0 ? null : cookie.expires*1000;
    jar.set(JSON.stringify([url.origin,cookie.path,cookie.name]),JSON.stringify({value:cookie.value,expires}));
  }
  return jar;
}

export function cookieHeader(jar:Map<string,string>,url:URL) {
  const values:{path:string; pair:string}[]=[];
  for (const [key,entry] of jar) {
    const [origin,path,name] = JSON.parse(key);
    const {value,expires} = JSON.parse(entry);
    if (expires !== null && expires <= Date.now()) {jar.delete(key); continue;}
    if (origin === url.origin && (url.pathname === path || url.pathname.startsWith(path.endsWith('/') ? path : path+'/')))
      values.push({path,pair:name+'='+value});
  }
  return values.sort((a,b)=>b.path.length-a.path.length).map(x=>x.pair).join('; ');
}

/** One response, as the built-in checks and extractors read it. */
type Read={status:number; headers:Headers; body:string; url:string; cookies?:Map<string,string>;
  fail(reason:string,detail?:Detail):never; lookup(expr:z.infer<typeof path>,first?:boolean):unknown; fields?:Map<string,string>; redirect?:Map<string,string>};
const contained=(text:string,row:z.infer<typeof check>,read:Read,index:number,subject:'http-code'|'headers'|'body')=>{
  for (const [part,expected] of (typeof row.contains === 'string' ? [row.contains] : row.contains ?? []).entries())
    if (text.includes(expected) === !!row.not) read.fail('unexpected '+subject,{
      reason:row.not?'unwanted text found':'expected text not found',field:subject==='http-code'?'status':subject,check:index,part,expected,
      // Cookie and credential headers never reach a screen.
      actual:subject==='headers'?Array.from(read.headers,([key,v])=>key+': '+(privateField.test(key)?'[redacted]':v)).join('\n'):text});
};
function matched(row:z.infer<typeof check>,read:Read,index:number,subject:'http-code'|'headers'|'body'){
  for(const [part,source] of (row.matches??[]).entries()){
    let found:boolean;
    try {found=matches({kind:'regex',source,subject,template:'$0$'},{body:read.body,headers:read.headers,status:read.status,url:read.url},false).length>0;}
    catch(error) {return read.fail((error as Error).message+' (assert matches)',{reason:'pattern could not be evaluated',field:subject==='http-code'?'status':subject,check:index,part});}
    if(found===!!row.not)read.fail('unexpected '+subject,{
      reason:row.not?'unwanted pattern found':'expected pattern not found',field:subject==='http-code'?'status':subject,check:index,part,expected:source,
      actual:subject==='headers'?Array.from(read.headers,([key,v])=>key+': '+(privateField.test(key)?'[redacted]':v)).join('\n'):
        subject==='http-code'?String(read.status):read.body});
  }
}
const unread=(name:string):Detail=>({reason:'missing extraction',field:'extraction',name});
const missing=(name:string,selector:object,read:Read):[string,unknown][]=>
  'default' in selector?[[name,selector.default]]:read.fail('missing extraction for '+name,unread(name));
function found(name:string,selector:Selector,result:unknown,mark:Context['onSensitive']):[string,unknown][] {
  markSensitive(name,selector,result,mark);
  return [[name,result]];
}
function markup(name:string,selector:MarkupSelector,read:Read,mark:Context['onSensitive']):[string,unknown][] {
  let matched:string[];
  try {matched=matches(selector.find,{body:read.body,headers:read.headers,status:read.status,url:read.url},selector.lenient);}
  catch(error) {return read.fail((error as Error).message+' for '+name,unread(name));}
  const values=pick(name,selector,matched);
  if(!values)return read.fail('missing extraction for '+name,unread(name));
  // A default is authored text, not a value taken from the response.
  for(const [,value] of values)if(matched.includes(value))markSensitive(name,selector,value,mark);
  return values;
}
type Field<K extends string>=Extract<z.infer<typeof extraction>,Record<K,unknown>>;
function bodyField(name:string,selector:Selector,format:'form'|'text',key:string,read:Read,mark:Context['onSensitive']) {
  if(bodyFormat(read.headers.get('content-type')??'')!==format) return read.fail('unexpected content type for '+name,{...unread(name),reason:'unexpected content type'});
  read.fields ??= bodyFields(read.body,format);
  const result=read.fields?.get(key);
  if(result===undefined)return read.fail('missing or invalid '+format+' field for '+name,unread(name));
  return found(name,selector,result,mark);
}
/** `miniperf:` checks and extractors. The request keys select them, so none of them has a `plugin` form. */
export const builtinResponseParts={
  checks:{
    status:(expected:number,read:Read,not?:boolean,index?:number)=>{
      if((expected===read.status)===!!not) read.fail('status '+read.status,{reason:not?'status must differ':'unexpected status',field:'status',
        ...(index!==undefined&&{check:index}),expected,actual:read.status});
    },
    'http-code':(row:z.infer<typeof check>,read:Read,index:number)=>{
      contained(String(read.status),row,read,index,'http-code');matched(row,read,index,'http-code');
    },
    headers:(row:z.infer<typeof check>,read:Read,index:number)=>{
      contained(Array.from(read.headers,([key,v])=>key+': '+v).join('\n'),row,read,index,'headers');matched(row,read,index,'headers');
    },
    body:(row:z.infer<typeof check>,read:Read,index:number)=>{
      contained(read.body,row,read,index,'body');matched(row,read,index,'body');
    },
    jsonpath:(row:z.infer<typeof jsonCheck>,index:number,read:Read)=>{
      const value = read.lookup(row.jsonpath,row.first), expected = row['expected-value'];
      const matched = value !== undefined && (expected === undefined ||
        (typeof expected === 'string' && !row.jsonpath.project && !row.first ? (typeof value !== 'object' || value === null) && String(value) === expected : isDeepStrictEqual(value,expected)));
      if (matched !== (row.validate ?? true)) read.fail('JSONPath did not match (assert-jsonpath['+index+'])',{
        reason:row.validate===false?'JSON value must not match':value===undefined&&expected===undefined?'JSON value missing':'JSON value differs',
        field:'jsonpath',check:index,...(expected!==undefined&&{expected}),actual:value,
        sensitive:row.jsonpath.keys.some(key=>typeof key==='string'&&privateField.test(key))});
    },
  },
  extractors:{
    regex:markup, xpath:markup, css:markup,
    form:(name:string,selector:Field<'form'>,read:Read,mark:Context['onSensitive'])=>bodyField(name,selector,'form',selector.form,read,mark),
    text:(name:string,selector:Field<'text'>,read:Read,mark:Context['onSensitive'])=>bodyField(name,selector,'text',selector.text,read,mark),
    location:(name:string,selector:Field<'location'>,read:Read,mark:Context['onSensitive'])=>{
      read.redirect ??= locationValues(read.headers.get('location') ?? '',read.url);
      const result=read.redirect?.get(selector.location);
      return result===undefined?read.fail('missing or invalid Location for '+name,unread(name)):found(name,selector,result,mark);
    },
    cookie:(name:string,selector:Field<'cookie'>,read:Read,mark:Context['onSensitive'])=>{
      const result=read.cookies?.get(selector.cookie);
      return result===undefined?missing(name,selector,read):found(name,selector,result,mark);
    },
    header:(name:string,selector:Field<'header'>,read:Read,mark:Context['onSensitive'])=>{
      const result=read.headers.get(selector.header) ?? undefined;
      return result===undefined?missing(name,selector,read):found(name,selector,result,mark);
    },
    jsonpath:(name:string,selector:Field<'jsonpath'>,read:Read,mark:Context['onSensitive'])=>{
      const result=read.lookup(selector.jsonpath,selector.first);
      return result===undefined?missing(name,selector,read):found(name,selector,result,mark);
    },
  },
};
type ResponseParts=typeof builtinResponseParts;
const fieldSelectors=['form','text','location','cookie','header','jsonpath'] as const;

export function inspect(spec:Pick<Spec,'status'|'assert'|'assert-jsonpath'|(typeof extractionKeys)[number]>, status:number, headers:Headers,
  body:string, producerUrl:string, projecting:boolean,
  {protocol='HTTP',cookies,mark,plugin,builtin=builtinResponseParts}:{protocol?:string; cookies?:Map<string,string>; mark?:Context['onSensitive']; plugin?:RunInspector; builtin?:ResponseParts}={}) {
  function fail(reason:string,detail?:Detail):never {
    throw noteFailure(Object.assign(new AssertionError({message:protocol+' assertion failed: '+reason}),{status}),detail);
  }
  let parsed:unknown;
  const budget={entries:entryLimit,nodes:nodeLimit};
  function lookup(expr:z.infer<typeof path>,first?:boolean) {
    if (parsed === undefined) {
      try { parsed = projecting ? parseStrictJson(body) : JSON.parse(body); }
      catch { fail(projecting?'expected bounded JSON without duplicate keys':'expected a JSON response',{reason:'response is not JSON'}); }
    }
    let matches:unknown[];
    try {matches=selectJsonPath(expr,parsed,budget);}
    catch(error) {return fail((error as Error).message);}
    return expr.project && !first && matches.length ? matches : matches[0];
  }
  // Without its loaded part, a plugin row would match nothing and pass.
  function plugged(kind:'extractors'|'checks',row:PluginRow,key:string) {
    if(!plugin)throw Error('Plugin '+(kind==='checks'?'check ':'extractor ')+row.plugin+' is not available here');
    return plugin(kind,row,key,{status,headers:pluginHeaders(headers),body,url:producerUrl});
  }
  const read:Read={status,headers,body,url:producerUrl,cookies,fail,lookup};
  const {checks,extractors}=builtin;
  if (spec.status !== undefined) checks.status(spec.status,read);
  for (const [index,check] of (Array.isArray(spec.assert) ? spec.assert : spec.assert ? [spec.assert] : []).entries()) {
    if ('plugin' in check) {
      const result=plugged('checks',check,'assert'+(Array.isArray(spec.assert)?'['+index+']':''));
      if(typeof result==='string')fail(check.plugin+': '+result,{reason:'check '+check.plugin+' failed',check:index,actual:result});
      continue;
    }
    if (check.status !== undefined) checks.status(check.status,read,check.not,index);
    checks[check.subject ?? 'body'](check,read,index);
  }
  for (const [index,check] of (spec['assert-jsonpath'] ?? []).entries()) checks.jsonpath(check,index,read);
  function extracted(name:string,selector:Selector):[string,unknown][] {
    if ('plugin' in selector) {
      const result=plugged('extractors',selector,'extract.'+name);
      if(result===undefined)return fail('missing extraction for '+name,unread(name));
      markSensitive(name,selector,result,mark);
      return [[name,result]];
    }
    if ('find' in selector) return extractors[selector.find.kind](name,selector,read,mark);
    const kind=fieldSelectors.find(key=>key in selector)!;
    return (extractors[kind] as (name:string,selector:Selector,read:Read,mark:Context['onSensitive'])=>[string,unknown][])(name,selector,read,mark);
  }
  return Object.fromEntries(selectorEntries(spec).flatMap(([name,selector])=>extracted(name,selector))) as Record<string,unknown>;
}

function httpUrl(input:string, base?:URL) {
  const url = URL.parse(input,base);
  if (!url || !['https:','http:'].includes(url.protocol) || url.username || url.password)
    throw Error('Expected HTTP(S) URL without embedded credentials');
  return url;
}

/** Called after successful validation. A body-only check must not mask an HTTP error. */
export function expectsStatus(spec:Record<string,unknown>):boolean {
  if (typeof spec.status === 'number') return true;
  const checks = Array.isArray(spec.assert) ? spec.assert : [spec.assert];
  return checks.some(row => row && !row.not && (typeof row.status === 'number' ||
    (row.subject === 'http-code' && /^\d{3}$/.test(String(row.contains)))));
}

export type HttpRuntimeEvidence = {
  origin:string;
  response:{method?:string;status:number;body:string;headers:Record<string,string>;
    /** The reply of a WebSocket or gRPC step, as a rule reads it. `status` is then only a placeholder and no rule reads it. */
    reply?:ProtocolReply;statusless?:true};
  secrets:string[];
};

/** What a question after a WebSocket or gRPC step reads: the reply, and every value of the step that the reply could echo. */
export function protocolEvidence(kind:'websocket'|'grpc',url:string,payload:unknown,sent:ReadonlyMap<string,string|null>,
  reply:{status:number;body:string;headers:Headers}):HttpRuntimeEvidence {
  const target=new URL(url.replace(/^ws/,'http').replace(/^grpc/,'http'));
  const secrets=new Set<string>(),list:HeaderList=new Map();
  for(const [key,value] of sent)if(value!==null)list.set(key,{name:key,value});
  const authored=typeof payload==='string'?{body:payload}:payload===undefined?undefined:{json:payload};
  collectEchoes(secrets,target,list,reply.headers,authored as Spec|undefined);
  return {origin:target.origin,secrets:[...secrets],
    response:{status:200,statusless:true,body:reply.body,headers:{},reply:replyOf(kind,reply.status,reply.body)}};
}

/** What a question after a plugin step reads: the result as text, and the values of its arguments that it could echo. */
export function toolEvidence(args:unknown,result:unknown):HttpRuntimeEvidence|undefined {
  if(result===undefined)return;
  return {origin:'',secrets:[...requestEchoes([{body:JSON.stringify(args)}],128)],
    response:{status:200,statusless:true,body:typeof result==='string'?result:JSON.stringify(result),headers:{}}};
}

type Capture = {origin:string; method?:string; secrets?:Set<string>};

// Inspect effective wire values on every hop. Redirects can echo values from
// before credential stripping and a retry can receive a different trace ID.
function collectEchoes(secrets:Set<string>, url:URL, sent:HeaderList, response:Headers, spec?:Spec) {
  const outgoing=Array.from(sent,([key,{value}]):[string,string]=>[key,value]).sort(([a],[b])=>a<b?-1:1);
  function add(text:string) {
    if(text)secrets.add(text);
    if(text.length>32768||secrets.size>128)throw Error('API echo protection limit exceeded');
  }
  function parameters(encoded:string) {
    // Servers can echo either the original wire spelling or parsed fields.
    for(const pair of encoded.split('&')){
      const eq=pair.indexOf('=');
      if(eq<0)continue;
      const raw=pair.slice(eq+1);
      const key=decodeURIComponent(pair.slice(0,eq).replaceAll('+',' '));
      const decoded=decodeURIComponent(raw.replaceAll('+',' '));
      if(privateField.test(key)||decoded.trim().length>=12){
        add(raw);
        add(decoded.trim());
      }
    }
  }
  function cookie(pair:string) {
    const eq=pair.indexOf('=');
    if(eq<0)return;
    const value=pair.slice(eq+1).trim().replace(/^"(.*)"$/,'$1');
    add(value);
    if(value.includes('%'))add(decodeURIComponent(value));
  }
  for(const [key,value] of outgoing){
    // Hook and project headers need protection even for short opaque values.
    if(key!=='accept'&&key!=='content-type')add(value);
    if(key==='cookie')for(const pair of value.split(';'))cookie(pair);
    if(key==='authorization'||key==='proxy-authorization'){
      const token=value.replace(/^\S+\s+/,'');
      add(token);
      if(/^basic\s/i.test(value)){
        const plain=Buffer.from(token,'base64').toString('utf8');
        const colon=plain.indexOf(':');
        if(colon>=0){add(plain.slice(0,colon));add(plain.slice(colon+1));}
      }
    }
  }
  for(const line of response.getSetCookie())cookie(line.split(';',1)[0]);
  if(url.search)parameters(url.search.slice(1));
  const body=spec?.json!==undefined?JSON.stringify(spec.json):spec?.body;
  for(const secret of requestEchoes([{headers:Object.fromEntries(outgoing),body}],128))add(secret);
  if(!spec)return;

  // Native echo protection keeps short public literals. Also mask short
  // private fields in dynamic journey payloads and encoded form submissions.
  function credentials(value:unknown, sensitive=false) {
    if(value&&typeof value==='object'){
      for(const [key,item] of Object.entries(value))credentials(item,sensitive||privateField.test(key));
    }else if(sensitive&&value!=null)add(String(value));
  }
  if(spec.json!==undefined)credentials(spec.json);
  else if(body&&/^\s*[[{"]/.test(body))credentials(parseStrictJson(body));
  else if(body&&body.includes('='))parameters(body);
  if(spec.form){
    const params=new URLSearchParams();
    for(const [key,value] of Object.entries(spec.form))params.append(key,String(value));
    parameters(params.toString());
  }
  for(const [key,value] of Object.entries(spec.multipart??{})){
    if(typeof value!=='object'){
      const text=String(value).trim();
      if(privateField.test(key)||text.length>=12)add(text);
    }
    else{
      add(value.filename);
      add(value.content);
      if(value.encoding==='base64')add(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(value.content,'base64')));
    }
  }
}

export function request(input:Record<string,unknown>,ctx:Context,browser?:BrowserContext){
  return performRequest(input,ctx,browser);
}

const unsupported=new Set(['CONNECT','TRACE','TRACK']);
const failed=(cause:unknown)=>new TypeError('fetch failed',{cause});

/** One exchange, with the refusals and error shapes of `fetch`, which journeys and saved results rely on. */
async function fetchHop(url:URL,request:TransportRequest,parts?:RequestParts,fallback:Transport=defaultTransport){
  const {method,body,signal}=request;
  if(unsupported.has(method))throw new TypeError("'"+method+"' HTTP method is unsupported.");
  const plugin=parts?.transport;
  let handed=false;
  try{
    // The same code as in a browser, which refuses the same ports.
    if(badPorts.has(url.port))throw Object.assign(Error('bad port'),{code:'ERR_UNSAFE_PORT'});
    // Some Node versions refuse any other value, and some leave the header out without a word.
    for(const name in request.headers)
      if(name.length===10&&name.toLowerCase()==='connection'&&!/^\s*(close|keep-alive)\s*$/i.test(request.headers[name]!))
        throw new errors.InvalidArgumentError('The header Connection can only be close or keep-alive');
    handed=true;
    const response=plugin?await pluginSend(plugin,request):await fallback.send(request);
    const {status}=response;
    let responded:Headers|undefined;
    const discard=async()=>{
      try{await response.discard?.();}
      catch(error){
        if(!plugin||signal.aborted)throw error;
        throw pluginError(error,plugin.name,'send',plugin.at?.()??'',
          withoutCredentials(parts.redact,request.headers,responded&&pluginHeaders(responded)));
      }
    };
    try{
      const headers=responded=receivedHeaders(response.headers);
      if(status===407)throw Error('');
      return {status,headers,body:response.body,codings:decoders(method,status,headers.get('content-encoding')),discard};
    }catch(error){
      // The first error is the one to report.
      await discard().catch(()=>{});
      throw error;
    }
  }
  catch(thrown){
    const error=signal.aborted?thrown:failed(thrown);
    // No response headers after handing off a write. Delivery may have happened
    // even when the send fails, so never suggest replaying it on a timeout.
    const code=thrown instanceof Error&&'code' in thrown?thrown.code:undefined;
    // A plugin transport says `notSent` when the request never left. Any other error leaves delivery unknown.
    const unknown=plugin?handed&&(thrown as {notSent?:unknown}|undefined)?.notSent!==true:
      signal.aborted||code==='UND_ERR_SOCKET'||code==='ECONNRESET'||code==='EPIPE'||code==='UND_ERR_HEADERS_TIMEOUT';
    const failure=plugin&&!signal.aborted?pluginError(thrown,plugin.name,'send',plugin.at?.()??'',
      withoutCredentials(parts.redact,request.headers)):undefined;
    if(!['GET','HEAD','OPTIONS','TRACE'].includes(method)&&unknown)
      throw new DOMException('HTTP delivery uncertain. Check effects before retrying.'+(failure?' '+failure.message:''),'UncertainError');
    signal.throwIfAborted();
    throw failure??error;
  }
}

// One deadline for the whole exchange: redirects, retry waits and the body. One timer and one listener on the
// user signal, both released when the request ends.
// AbortSignal.any would leave a link on the user signal for every request. Node removes those only at a full garbage
// collection, each with a scan of all of them, so a fast run stood still after some 30,000 requests.
export function requestDeadline(user:AbortSignal,ms:number) {
  const deadline = new AbortController();
  const cancel = () => deadline.abort(user.reason);
  const listener = user.aborted ? (cancel(),undefined) : addAbortListener(user,cancel);
  const timer = setTimeout(()=>deadline.abort(new DOMException('The operation was aborted due to timeout','TimeoutError')),ms);
  return {signal:deadline.signal,[Symbol.dispose]() {clearTimeout(timer); listener?.[Symbol.dispose]();}};
}

const parsedRequests=new WeakSet<object>();
/** Marks a copy of a parsed request whose values were replaced by others that the schema accepts. */
export function reuseParsed<T extends object>(spec:T):T {
  parsedRequests.add(spec);
  return spec;
}

/** Validates a resolved request. A result is accepted again without another parse. */
export function parseRequest(input:Record<string,unknown>):Spec {
  if(parsedRequests.has(input))return input as Spec;
  validateRetry(input,true);
  const result = schema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw Error('Invalid HTTP request at '+issue.path.join('.')+': '+issueMessage(issue));
  }
  return reuseParsed(result.data);
}

// A step without templates keeps one parsed request, so its timeout and address are worked out once.
const targets=new WeakMap<Spec,{timeout:number;address:URL}>();
function stepTarget(spec:Spec,parameters:ReturnType<typeof queryEntries>) {
  let target=targets.get(spec);
  if(target)return target;
  const timeout=resolvedDuration(spec.timeout??'30s','HTTP timeout');
  if(timeout<1||timeout>2147483647)throw Error('Invalid HTTP timeout');
  const address=httpUrl(spec.url);
  // Redirects replace the address and never change it.
  for(const [key,item] of parameters)address.searchParams.append(key,String(item));
  targets.set(spec,target={timeout:Math.ceil(timeout),address});
  return target;
}

async function performRequest(input:Record<string,unknown>,ctx:Context,browser?:BrowserContext,capture?:Capture) {
  ctx.signal.throwIfAborted();
  const spec = parseRequest(input);
  if (spec.followRedirects !== undefined && spec['follow-redirects'] !== undefined)
    throw Error('HTTP request cannot specify both followRedirects and follow-redirects');
  const parameters = queryEntries(spec.params,spec.query);
  const entries=selectorEntries(spec);
  if (new Set(entries.map(([name])=>name)).size!==entries.length)
    throw Error('Duplicate HTTP extraction name');
  const selectors=entries.map(([,selector])=>selector);
  const projections=selectors.filter(s=>'jsonpath' in s&&s.jsonpath.project).length+
    (spec['assert-jsonpath']??[]).filter(s=>s.jsonpath.project).length;
  if(projections>16)throw Error('HTTP request exceeds 16 JSONPath projections');
  const parsed=projections>0||selectors.some(s=>'find' in s);
  const maxBytes=parsed ? Math.min(ctx.maxResponseBytes??defaultResponseBytes,markupByteLimit) : ctx.maxResponseBytes??defaultResponseBytes;
  const formats=new Set(selectors.flatMap(s=>'form' in s?['form']:'text' in s?['text']:'jsonpath' in s?['json']:[]));
  if(formats.size>1)throw Error('HTTP extraction cannot mix JSON, form and text body formats');
  const captureLocation=selectors.some(s=>'location' in s);
  const follow=spec.followRedirects ?? spec['follow-redirects'] ?? !captureLocation;
  if(captureLocation && (follow || !spec.status || !redirectStatus(spec.status)))
    throw Error('Location extraction requires a redirect status and cannot follow redirects');
  const {timeout,address} = stepTarget(spec,parameters);
  using deadline = requestDeadline(ctx.signal,timeout);
  const {signal} = deadline;
  let url = address;
  let method = spec.method.toUpperCase();
  const layers:HeaderLayer[] = [...(ctx.layers ?? [{headers:ctx.headers ?? {}}]), {headers:spec.headers ?? {}}];
  if (spec.auth) layers.push({headers:{authorization:'bearer' in spec.auth ? 'Bearer '+spec.auth.bearer :
    'Basic '+Buffer.from(spec.auth.username+':'+spec.auth.password).toString('base64')}});
  if(ctx.headerOverrides!==undefined){
    const overrides=z.record(z.string(),value.nullable()).safeParse(ctx.headerOverrides);
    if(!overrides.success) throw Error('Expected HTTP header overrides from hook');
    layers.push({headers:overrides.data});
  }
  // Recompute for every hop, since rules depend on the URL. Unscoped values
  // never return after a cross-origin redirect.
  let crossed = !!ctx.scopedHeadersOnly, rewritten = false;
  function hopHeaders() {
    // `check` rejects what a request cannot carry. The list keeps spelling and order, which Headers does not.
    const check = new Headers(), headers:HeaderList = new Map();
    // Explicit removals suppress automatic cookie and trace headers.
    const removed = new Set<string>();
    for (const [key,{name,value:v}] of composeHeaders(layers,url,!crossed)) {
      try {
        if (v === null) {
          check.delete(name);
          headers.delete(key);
          removed.add(key);
        } else {
          check.set(name,String(v));
          headers.set(key,{name,value:check.get(name)!});
        }
      } catch {
        // Undici's diagnostic can include the entire rejected credential.
        throw Error('Invalid HTTP header name or value');
      }
    }
    if (rewritten)
      for (const key of ['content-length','content-type','content-encoding','content-language','content-location'])
        headers.delete(key);
    else contentType(spec,headers);
    return {headers,removed};
  }
  let {headers,removed} = hopHeaders();
  const fromBrowser = spec.cookieTransfer === 'from-browser' || spec.cookieTransfer === 'both';
  const toBrowser = spec.cookieTransfer === 'to-browser' || spec.cookieTransfer === 'both';
  if (spec.cookieTransfer && !spec.cookies) throw Error('cookieTransfer requires cookies enabled');
  if (spec.cookieTransfer && !browser) throw Error('cookieTransfer requires a browser context');
  if (fromBrowser && headers.has('cookie')) throw Error('Cannot combine browser cookie transfer with an explicit Cookie header');
  // Only multipart is async. No other request may yield before it is sent, so a same-tick abort stays uncertain.
  const encoded = encodeBody(spec);
  let {body,type} = encoded instanceof Promise ? await encoded : encoded;
  if (ctx.platformRun && spec.body !== undefined) type = undefined;
  if (spec.sign && spec.multipart) throw Error('sign cannot cover a multipart body. Use json, body or form.');
  if (spec.sign) ctx.onSensitive?.(spec.sign.secret,true);
  let trace = ctx.trace;
  const active = fromBrowser && !removed.has('cookie') ? await browserJar(browser!,url) : ctx.cookies;
  let includeCookies = spec.cookies;
  let attempts=1,latencyMs=0;
  // Cookies this exchange set, across redirect hops.
  const received=new Map<string,string>();
  for (let hop=0;;) {
    signal.throwIfAborted();
    const outgoing:HeaderList = new Map(headers);
    if (includeCookies && !removed.has('cookie') && !outgoing.has('cookie')) {
      const cookies = cookieHeader(active,url);
      if (cookies) setHeader(outgoing,'cookie',cookies);
    }
    let span;
    if (trace) {
      // Generate a new context per hop, leaving the user's header set unchanged.
      const existing = Object.fromEntries(Array.from(outgoing,([key,{value}])=>[key,value]));
      for (const key of removed) existing[key] = '';
      span=trace.prepare('miniperf-http',existing);
      for (const [key,v] of Object.entries(span.additions)) setHeader(outgoing,key,v);
    }
    // Hooks see only the authored origins: after leaving them, what a hook adds could be a credential.
    let target=url,payload=body,changed=false;
    if (ctx.parts?.hooks && !crossed)
      ({url:target,body:payload,changed}=await beforeRequest(ctx.parts,url,method,outgoing,body,signal));
    // A redirect to another origin gets no signature, like any other scoped credential.
    if (spec.sign && !crossed)
      setHeader(outgoing,spec.sign.header,createHmac('sha256',spec.sign.secret)
        .update(method+'\n'+target.pathname+target.search+'\n').update(payload ?? '').digest('hex'));
    // Measure only dispatch through response headers for each exchange.
    const dispatched=performance.now();
    let response:Awaited<ReturnType<typeof fetchHop>>;
    const wire=wireHeaders(outgoing,target.protocol==='https:',method,payload,type);
    try{response=await timeConnect(ctx.timing,()=>fetchHop(target,{url:target.href,method,body:payload,signal,headers:wire},ctx.parts,ctx.builtin?.transport));}
    catch(error){
      // DNS, reset and timeout errors have no response, so say the evidence is unavailable. The request is known.
      const full=ctx.platformRun||ctx.fullExchange;
      if(!signal.aborted||full&&(signal.reason as Error|undefined)?.name==='TimeoutError')
        ctx.onFailure?.(failurePreview(method,!!payload?.length,null,null,''),full?{url:target.href,requestHeaders:wire,
          requestBody:payload===undefined?undefined:Buffer.from(payload),responseHeaders:{}}:undefined);
      throw error;
    }
    latencyMs+=performance.now()-dispatched;
    span?.received();
    if(capture?.secrets){
      capture.origin=target.origin;
      capture.method=method;
      // A body that a hook changed replaces the authored one.
      const authored=changed?{body:payload===undefined?undefined:Buffer.from(payload).toString()} as Spec:
        hop===0&&attempts===1?spec:undefined;
      try{collectEchoes(capture.secrets,target,outgoing,response.headers,authored);}
      catch{
        // Fail closed for AI without changing the outcome of an ordinary HTTP request.
        capture.secrets=undefined;
      }
    }
    const {status} = response;
    for (const raw of response.headers.getSetCookie()) {
      const cookie=parseCookie(raw);
      if(cookie?.name)received.set(cookie.name,cookie.value);
    }
    const policy=spec.retry;
    if(policy && 'statuses' in policy && attempts<policy.attempts && policy.statuses.some(code=>code===status)){
      const wait=retryDelay(response.headers.get('retry-after'),policy.delayMs);
      if(wait!==undefined){
        await response.discard();
        try {await delay(wait,undefined,{signal});}
        catch(error){signal.throwIfAborted();throw error;}
        attempts++;
        await ctx.onRetry?.(status,attempts);
        continue;
      }
    }
    if (includeCookies) {
      const updates = rememberCookies(ctx.cookies,target,response.headers,active);
      if (toBrowser && updates.length) {
        try {
          signal.throwIfAborted();
          await browser!.addCookies(updates);
        } catch {
          await response.discard().catch(()=>{});
          signal.throwIfAborted();
          throw Error('Failed to apply API cookies to the browser context');
        }
      }
    }
    const location = response.headers.get('location');
    if (!location || !redirectStatus(status) || !follow) {
      // A discarded redirect or retry alone is not a terminal response.
      if(ctx.timing)ctx.timing.latencyMs=Math.round(latencyMs);
      let text:string,bytes:Buffer;
      {
        const chunks:Uint8Array[]=[];
        const empty=method==='HEAD'||nullBodyStatus.has(status);
        let size=0;
        try {
          for await(const chunk of decodeBody(response.body,response.codings)) {
            if(empty) continue; // Read, so the connection is reused.
            size+=chunk.byteLength;
            if(size>maxBytes) break;
            chunks.push(chunk);
          }
        } catch(error) {
          signal.throwIfAborted();
          const plugin=ctx.parts?.transport;
          if(plugin)throw pluginError(error,plugin.name,'send',plugin.at?.()??'',
            withoutCredentials(ctx.parts!.redact,wire,pluginHeaders(response.headers)));
          throw new TypeError('terminated',{cause:error});
        }
        if(ctx.timing)ctx.timing.bytes=size;
        if(size>maxBytes) throw Error('HTTP response exceeded the configured byte limit');
        bytes=Buffer.concat(chunks);
        text=utf8.decode(bytes);
      }
      // A good answer that does not hold the awaited value yet is read again. A bad status is judged below.
      const awaited=policy&&'until' in policy?policy.until:undefined;
      // So is the answer of a gateway that cannot reach the job for a moment.
      const gateway=[502,503,504].includes(status)&&spec.status!==status&&!awaited?.some(test=>test.kind==='status'&&test.equals===status);
      const pending=!awaited?undefined:gateway?'the answer was still '+status:status<300?unmet(status,text,awaited):undefined;
      // A load run starts no further read after the end of its hold-for.
      if(pending&&attempts<policy!.attempts&&performance.now()+policy!.delayMs<(ctx.pollEnds??Infinity)){
        try {await delay(policy!.delayMs,undefined,{signal});}
        catch(error){signal.throwIfAborted();throw error;}
        attempts++;
        await ctx.onRetry?.(status,attempts);
        continue;
      }
      const details=spec.retry?{attempts}:{};
      let shown=response.headers;
      if(ctx.parts?.hooks)({headers:shown,body:text}=await afterResponse(ctx.parts,status,shown,text,signal,wire));
      // A platform run keeps the whole exchange as it crossed the wire. The caller masks it.
      const preview=()=>ctx.onFailure?.(failurePreview(method,!!payload?.length,status,shown.get('content-type'),text),ctx.platformRun||ctx.fullExchange?{
        url:target.href,requestHeaders:wire,requestBody:payload===undefined?undefined:Buffer.from(payload),
        responseHeaders:Object.fromEntries(shown),responseBody:ctx.parts?.hooks?Buffer.from(text):bytes}:undefined);
      let extracted;
      try {
        extracted=inspect(spec,status,shown,text,target.href,projections>0,
          {cookies:received,mark:ctx.onSensitive,plugin:ctx.parts?.inspect,builtin:ctx.builtin?.response});
        if(pending)throw new AssertionError({message:'HTTP assertion failed: '+pending+' after '+attempts+' requests'});
      } catch(error) {
        if(error instanceof AssertionError){
          Object.assign(error,details);
          preview();
          // What this exchange sent can come back in the answer. Hide it from the terminal too.
          const echoes=new Set<string>();
          try {collectEchoes(echoes,url,outgoing,response.headers,hop===0&&attempts===1?spec:undefined);
            noteFailure(error,{secrets:[...echoes]});}
          catch {noteFailure(error,{sensitive:true});}
        }
        throw error;
      }
      if(ctx.onFailure&&status>=400&&!expectsStatus(spec))preview();
      return {status,...details,body:text,headers:Object.fromEntries(shown),extracted};
    }
    await response.discard();
    if (hop++>=20) throw Error('HTTP redirect limit exceeded');
    const next = httpUrl(location,target);
    if ((status === 303 && method !== 'HEAD') || ((status === 301 || status === 302) && method === 'POST')) {
      method='GET';
      body=type=undefined;
      rewritten=true;
    }
    if (next.origin !== url.origin) {
      if (body !== undefined || !['GET','HEAD'].includes(method)) throw Error('Refusing cross-origin HTTP mutation redirect');
      // Arbitrary injected headers may be credentials. Never carry them across origins, even on a later hop back.
      // Only a headerRules entry naming the destination adds headers from here on.
      crossed = true;
      includeCookies = false;
      trace = undefined;
    }
    url=next;
    ({headers,removed} = hopHeaders());
  }
}

/** Shared status policy for live compilation and measured requests. */
export async function checkedRequest(input:Record<string,unknown>,ctx:Context,browser?:BrowserContext,
  step?:Record<string,unknown>,onEvidence?:(data:HttpRuntimeEvidence)=>void){
  const capture:Capture|undefined=onEvidence?{origin:'',secrets:new Set()}:undefined;
  // The request as sent, for the terminal of a local run.
  const sent=(error:unknown)=>noteFailure(error,{method:String(input.method??'GET').toUpperCase(),url:String(input.url)});
  const response=await performRequest(input,ctx,browser,capture).catch(error=>{throw sent(error);});
  const summary={status:response.status,...(response.attempts!==undefined&&{attempts:response.attempts})};
  if(step) step.response=summary;
  if(response.status>=400&&!expectsStatus(input))
    throw sent(noteFailure(Object.assign(Error('HTTP '+response.status),summary),
      {reason:'unexpected status',field:'status',actual:response.status}));
  // Never attach these inputs to a saved response, hook summary or error.
  if(capture?.secrets)onEvidence?.({
    origin:capture.origin,secrets:[...capture.secrets],
    response:{...(capture.method==='HEAD'&&{method:capture.method}),status:response.status,body:response.body,headers:{...response.headers}},
  });
  return response;
}
