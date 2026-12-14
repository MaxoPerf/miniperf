import {failurePreview,type FailurePreview} from './http-evidence.js';
import {requestEchoes} from './api-request-echoes.js';
import {privateField} from './api-native-payload.js';
import {parseStrictJson} from './strict-json.js';
import {bodyFields,bodyFormat,locationKey,locationValues,redirectStatus} from './api-location.js';
import {setTimeout as delay} from 'node:timers/promises';
import {AssertionError} from 'node:assert';
import {isDeepStrictEqual} from 'node:util';
import {fetch, FormData, parseCookie, Headers, type BodyInit} from 'undici';
import {z} from 'zod';
import type {BrowserContext} from 'playwright-core';
import {resolvedDuration} from './variables.js';
import type {TraceSession} from './trace.js';

type Context = {onFailure?:(item:FailurePreview)=>void; trace?:TraceSession; headerOverrides?:unknown; maxResponseBytes?:number; headers: Record<string,string|null>; signal: AbortSignal; cookies: Map<string,string>};
const value = z.union([z.string(),z.number(),z.boolean()]);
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
// Consume one complete selector at a time. Never skip malformed segments or
// treat dots and brackets inside a quoted field as another traversal.
function pathFields(expr:string):(string|number)[] | undefined {
  if (!expr.startsWith('$')) return;
  const segment=/\.([\w-]+)|\[(\d+)\]|\['((?:[^'\\\p{Cc}]|\\['\\])*)'\]|\["((?:[^"\\\p{Cc}]|\\["\\])*)"\]/uy;
  const keys:(string|number)[]=[];
  segment.lastIndex=1;
  while (segment.lastIndex<expr.length) {
    const match=segment.exec(expr);
    if (!match) return;
    keys.push(match[2]!==undefined ? Number(match[2]) : match[1] ?? (match[3] ?? match[4]!).replace(/\\(.)/g,'$1'));
  }
  return keys;
}
const path = z.string().refine(expr=>pathFields(expr)!==undefined,
  'Expected JSONPath using fields, quoted keys or array indices');
const extraction = z.union([
  path.transform(jsonpath => ({jsonpath})),
  z.strictObject({jsonpath:path, default:z.unknown().optional()}),
  z.strictObject({form:z.string().refine(locationKey)}),
  z.strictObject({text:z.string().refine(locationKey)}),
  z.strictObject({location:z.string().refine(locationKey)}),
  z.strictObject({header:z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/), default:z.unknown().optional()}),
]);
const extracts = z.record(z.string().regex(/^[A-Za-z_]\w*$/),extraction);
const contains = z.union([z.string(),z.array(z.string()).min(1)]);
const check = z.strictObject({
  subject:z.enum(['http-code','body','headers']).optional(), contains:contains.optional(),
  status:z.number().int().optional(), not:z.boolean().optional(),
}).refine(row => row.contains !== undefined || row.status !== undefined);
const jsonCheck = z.strictObject({jsonpath:path,validate:z.boolean().optional(),'expected-value':z.unknown().optional()});
export const retryPolicy=z.strictObject({
  attempts:z.number().int().min(2).max(5),
  delayMs:z.number().int().min(1).max(60000),
  statuses:z.array(z.literal([429,502,503,504])).min(1).max(4)
    .refine(items=>new Set(items).size===items.length),
});

// Check expanded flows before dispatch, and resolved inputs at the transport boundary.
export function validateRetry(input:Record<string,unknown>) {
  if(!Object.hasOwn(input,'retry'))return;
  if((input.method!==undefined&&(typeof input.method!=='string'||!/^(GET|HEAD)$/i.test(input.method)))||
      ['body','json','multipart','form'].some(key=>Object.hasOwn(input,key)))
    throw Error('HTTP retry requires a bodyless GET or HEAD');
  if(!retryPolicy.safeParse(input.retry).success)
    throw Error('Invalid HTTP retry. Use attempts 2–5, delayMs 1–60000 and unique statuses from 429, 502, 503, 504.');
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
  retry:retryPolicy.optional(),
  url:z.string().min(1), label:z.string().optional(), method:z.string().regex(/^[a-z]+$/i).default('GET'),
  headers:z.record(z.string(),value.nullable()).optional(),params:queryFields.optional(),query:queryFields.optional(),
  json:z.json().optional(), body:z.string().optional(), form:fields.optional(),
  multipart:z.record(z.string(),z.union([value,z.strictObject({
    filename:z.string().min(1),content:z.string(),type:z.string().optional(),encoding:z.enum(['base64','utf8']).optional(),
  })])).optional(),
  auth:z.union([z.strictObject({bearer:z.string()}),z.strictObject({username:z.string(),password:z.string()})]).optional(),
  timeout:z.union([z.number(),z.string()]).optional(), 'follow-redirects':z.boolean().optional(),
  followRedirects:z.boolean().optional(), cookies:z.boolean().default(true),
  cookieTransfer:z.enum(['from-browser','to-browser','both']).optional(),
  extract:extracts.optional(), 'extract-jsonpath':extracts.optional(),
  status:z.number().int().min(100).max(599).optional(),
  assert:z.union([check,z.array(check)]).optional(),'assert-jsonpath':z.array(jsonCheck).optional(),
});
type Spec = z.infer<typeof schema>;

function payload(spec:Spec, headers:Headers):BodyInit | undefined {
  if ([spec.json,spec.body,spec.form,spec.multipart].filter(x=>x!==undefined).length>1)
    throw Error('HTTP request accepts only one of json, body, form or multipart');
  if (spec.json !== undefined) {
    if (!headers.has('content-type')) headers.set('content-type','application/json');
    return JSON.stringify(spec.json);
  }
  if (spec.form) {
    const data = new URLSearchParams();
    for (const [key,item] of Object.entries(spec.form)) data.append(key,String(item));
    return data;
  }
  if (spec.multipart) {
    headers.delete('content-type'); // The generated boundary must match the body.
    const data = new FormData();
    for (const [key,item] of Object.entries(spec.multipart)) {
      if (typeof item !== 'object') data.append(key,String(item));
      else data.append(key,new Blob([Buffer.from(item.content,item.encoding ?? 'utf8')],{type:item.type}),item.filename);
    }
    return data;
  }
  return spec.body;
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

function cookieHeader(jar:Map<string,string>,url:URL) {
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

function inspect(spec:Spec, status:number, headers:Headers, body:string, producerUrl:string) {
  function fail(reason:string):never {
    throw Object.assign(new AssertionError({message:'HTTP assertion failed: '+reason}),{status});
  }
  let parsed:unknown;
  function lookup(expr:string) {
    if (parsed === undefined) {
      try { parsed = JSON.parse(body); } catch { fail('expected a JSON response'); }
    }
    let item:unknown = parsed;
    for (const field of pathFields(expr)!) {
      if (typeof field === 'number' && !Array.isArray(item)) return undefined;
      if (item === null || typeof item !== 'object' || !Object.hasOwn(item,field)) return undefined;
      item = (item as Record<string,unknown>)[field];
    }
    return item;
  }
  if (spec.status !== undefined && spec.status !== status) fail('status '+status);
  for (const check of Array.isArray(spec.assert) ? spec.assert : spec.assert ? [spec.assert] : []) {
    if (check.status !== undefined && (check.status === status) === !!check.not) fail('status '+status);
    const text = check.subject === 'http-code' ? String(status) : check.subject === 'headers'
      ? Array.from(headers,([key,v])=>key+': '+v).join('\n') : body;
    for (const part of typeof check.contains === 'string' ? [check.contains] : check.contains ?? [])
      if (text.includes(part) === !!check.not) fail('unexpected '+(check.subject ?? 'body'));
  }
  for (const check of spec['assert-jsonpath'] ?? []) {
    const found = lookup(check.jsonpath), expected = check['expected-value'];
    const matched = found !== undefined && (expected === undefined ||
      (typeof expected === 'string' ? String(found) === expected : isDeepStrictEqual(found,expected)));
    if (matched !== (check.validate ?? true)) fail('JSONPath did not match');
  }
  let redirect:Map<string,string>|undefined, fields:Map<string,string>|undefined;
  const pairs = Object.entries({...spec['extract-jsonpath'],...spec.extract}).map(([name,selector]) => {
    if ('form' in selector || 'text' in selector) {
      const format='form' in selector?'form':'text';
      if(bodyFormat(headers.get('content-type')??'')!==format) return fail('unexpected content type for '+name);
      fields ??= bodyFields(body,format);
      const value=fields?.get('form' in selector?selector.form:selector.text);
      if(value===undefined)return fail('missing or invalid '+format+' field for '+name);
      return [name,value];
    }
    if ('location' in selector) {
      redirect ??= locationValues(headers.get('location') ?? '',producerUrl);
      const value=redirect?.get(selector.location);
      if (value===undefined) return fail('missing or invalid Location for '+name);
      return [name,value];
    }
    const result = 'header' in selector ? headers.get(selector.header) ?? undefined : lookup(selector.jsonpath);
    if (result !== undefined) return [name,result];
    if ('default' in selector) return [name,selector.default];
    return fail('missing extraction for '+name);
  });
  return Object.fromEntries(pairs) as Record<string,unknown>;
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
  response:{status:number;body:string;headers:Record<string,string>};
  secrets:string[];
};

type Capture = {origin:string; secrets?:Set<string>};

// Inspect effective wire values on every hop. Redirects can echo values from
// before credential stripping and a retry can receive a different trace ID.
function collectEchoes(secrets:Set<string>, url:URL, outgoing:Headers, response:Headers, spec?:Spec) {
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

async function performRequest(input:Record<string,unknown>,ctx:Context,browser?:BrowserContext,capture?:Capture) {
  ctx.signal.throwIfAborted();
  validateRetry(input);
  const result = schema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    const message = issue.path[0] === 'extract' ? 'Expected JSONPath or header extraction, a public Location parameter, form or text field' : issue.message;
    throw Error('Invalid HTTP request at '+issue.path.join('.')+': '+message);
  }
  const spec = result.data;
  if (spec.followRedirects !== undefined && spec['follow-redirects'] !== undefined)
    throw Error('HTTP request cannot specify both followRedirects and follow-redirects');
  const parameters = queryEntries(spec.params,spec.query);
  if (Object.keys(spec.extract ?? {}).some(key => Object.hasOwn(spec['extract-jsonpath'] ?? {}, key)))
    throw Error('Duplicate HTTP extraction name');
  const selectors=Object.values({...spec['extract-jsonpath'],...spec.extract});
  const formats=new Set(selectors.flatMap(s=>'form' in s?['form']:'text' in s?['text']:'jsonpath' in s?['json']:[]));
  if(formats.size>1)throw Error('HTTP extraction cannot mix JSON, form and text body formats');
  const captureLocation=selectors.some(s=>'location' in s);
  const follow=spec.followRedirects ?? spec['follow-redirects'] ?? !captureLocation;
  if(captureLocation && (follow || !spec.status || !redirectStatus(spec.status)))
    throw Error('Location extraction requires a redirect status and cannot follow redirects');
  const timeout = resolvedDuration(spec.timeout ?? '30s','HTTP timeout');
  if (timeout < 1 || timeout > 2147483647) throw Error('Invalid HTTP timeout');
  const signal = AbortSignal.any([ctx.signal,AbortSignal.timeout(Math.ceil(timeout))]);
  let url = httpUrl(spec.url);
  for (const [key,v] of parameters) url.searchParams.append(key,String(v));
  let method = spec.method.toUpperCase();
  let headers = new Headers();
  // Explicit removals suppress automatic cookie and trace headers until a later override.
  const removed = new Set<string>();
  function setHeader(key:string, v:string|number|boolean|null) {
    try {
      if (v === null) {
        headers.delete(key);
        removed.add(key.toLowerCase());
      } else {
        headers.set(key,String(v));
        removed.delete(key.toLowerCase());
      }
    } catch {
      // Undici's diagnostic can include the entire rejected credential.
      throw Error('Invalid HTTP header name or value');
    }
  }
  for (const scope of [ctx.headers,spec.headers ?? {}]) {
    for (const [key,v] of Object.entries(scope)) setHeader(key,v);
  }
  if (spec.auth) setHeader('authorization','bearer' in spec.auth ? 'Bearer '+spec.auth.bearer :
    'Basic '+Buffer.from(spec.auth.username+':'+spec.auth.password).toString('base64'));
  if(ctx.headerOverrides!==undefined){
    const overrides=z.record(z.string(),value.nullable()).safeParse(ctx.headerOverrides);
    if(!overrides.success) throw Error('Expected HTTP header overrides from hook');
    for (const [key,v] of Object.entries(overrides.data)) setHeader(key,v);
  }
  const fromBrowser = spec.cookieTransfer === 'from-browser' || spec.cookieTransfer === 'both';
  const toBrowser = spec.cookieTransfer === 'to-browser' || spec.cookieTransfer === 'both';
  if (spec.cookieTransfer && !spec.cookies) throw Error('cookieTransfer requires cookies enabled');
  if (spec.cookieTransfer && !browser) throw Error('cookieTransfer requires a browser context');
  if (fromBrowser && headers.has('cookie')) throw Error('Cannot combine browser cookie transfer with an explicit Cookie header');
  let body = payload(spec,headers);
  let trace = ctx.trace;
  const cookieRemoved = removed.has('cookie');
  const active = fromBrowser && !cookieRemoved ? await browserJar(browser!,url) : ctx.cookies;
  let includeCookies = spec.cookies;
  let attempts=1;
  for (let hop=0;;) {
    signal.throwIfAborted();
    const outgoing = new Headers(headers);
    if (includeCookies && !cookieRemoved && !outgoing.has('cookie')) {
      const cookies = cookieHeader(active,url);
      if (cookies) outgoing.set('cookie',cookies);
    }
    let span;
    if (trace) {
      // Generate a new context per hop, leaving the user's header set unchanged.
      const existing = Object.fromEntries(outgoing);
      for (const key of removed) existing[key] = '';
      span=trace.prepare('miniperf-http',existing);
      for (const [key,v] of Object.entries(span.additions)) outgoing.set(key,v);
    }
    const response = await fetch(url,{headers:outgoing,method,body,redirect:'manual',signal});
    span?.received();
    if(capture?.secrets){
      capture.origin=url.origin;
      try{collectEchoes(capture.secrets,url,outgoing,response.headers,hop===0&&attempts===1?spec:undefined);}
      catch{
        // Fail closed for AI without changing the outcome of an ordinary HTTP request.
        capture.secrets=undefined;
      }
    }
    const {status} = response;
    const policy=spec.retry;
    if(policy && attempts<policy.attempts && policy.statuses.some(code=>code===status)){
      const wait=retryDelay(response.headers.get('retry-after'),policy.delayMs);
      if(wait!==undefined){
        await response.body?.cancel();
        try {await delay(wait,undefined,{signal});}
        catch(error){signal.throwIfAborted();throw error;}
        attempts++;
        continue;
      }
    }
    if (includeCookies) {
      const updates = rememberCookies(ctx.cookies,url,response.headers,active);
      if (toBrowser && updates.length) {
        try {
          signal.throwIfAborted();
          await browser!.addCookies(updates);
        } catch {
          await response.body?.cancel().catch(()=>{});
          signal.throwIfAborted();
          throw Error('Failed to apply API cookies to the browser context');
        }
      }
    }
    const location = response.headers.get('location');
    if (!location || !redirectStatus(status) || !follow) {
      let text:string;
      if(ctx.maxResponseBytes===undefined) text=await response.text();
      else {
        const chunks:Uint8Array[]=[];
        let size=0;
        if(response.body) for await(const chunk of response.body) {
          size+=chunk.byteLength;
          if(size>ctx.maxResponseBytes) throw Error('HTTP response exceeded the configured byte limit');
          chunks.push(chunk);
        }
        text=new TextDecoder().decode(Buffer.concat(chunks));
      }
      const details=spec.retry?{attempts}:{};
      const failed=()=>ctx.onFailure?.(failurePreview(method,body!=null&&String(body)!=='',status,response.headers.get('content-type'),text));
      let extracted;
      try {
        extracted=inspect(spec,status,response.headers,text,url.href);
      } catch(error) {
        if(error instanceof AssertionError){Object.assign(error,details);failed();}
        throw error;
      }
      if(ctx.onFailure&&status>=400&&!expectsStatus(spec))failed();
      return {status,...details,body:text,headers:Object.fromEntries(response.headers),extracted};
    }
    await response.body?.cancel();
    if (hop++>=20) throw Error('HTTP redirect limit exceeded');
    const next = httpUrl(location,url);
    if ((status === 303 && method !== 'HEAD') || ((status === 301 || status === 302) && method === 'POST')) {
      method='GET';
      body=undefined;
      for (const key of ['content-length','content-type','content-encoding','content-language','content-location'])
        headers.delete(key);
    }
    if (next.origin !== url.origin) {
      if (body !== undefined || !['GET','HEAD'].includes(method)) throw Error('Refusing cross-origin HTTP mutation redirect');
      // Arbitrary injected headers may be credentials. Never carry them across origins, even on a later hop back.
      headers = new Headers();
      includeCookies = false;
      trace = undefined;
    }
    url=next;
  }
}

/** Shared status policy for live compilation and measured requests. */
export async function checkedRequest(input:Record<string,unknown>,ctx:Context,browser?:BrowserContext,
  step?:Record<string,unknown>,onEvidence?:(data:HttpRuntimeEvidence)=>void){
  const capture:Capture|undefined=onEvidence?{origin:'',secrets:new Set()}:undefined;
  const response=await performRequest(input,ctx,browser,capture);
  const summary={status:response.status,...(response.attempts!==undefined&&{attempts:response.attempts})};
  if(step) step.response=summary;
  if(response.status>=400&&!expectsStatus(input))
    throw Object.assign(Error('HTTP '+response.status),summary);
  // Never attach these inputs to a saved response, hook summary or error.
  if(capture?.secrets)onEvidence?.({
    origin:capture.origin,secrets:[...capture.secrets],
    response:{status:response.status,body:response.body,headers:{...response.headers}},
  });
  return response;
}
