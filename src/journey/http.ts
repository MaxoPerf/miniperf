import {AssertionError} from 'node:assert';
import {isDeepStrictEqual} from 'node:util';
import {fetch, FormData, getSetCookies, Headers, type BodyInit} from 'undici';
import {z} from 'zod';
import {durationMs} from '../plan.js';

type Context = {maxResponseBytes?:number; headers: Record<string,string>; signal: AbortSignal; cookies: Map<string,string>};
const value = z.union([z.string(),z.number(),z.boolean()]);
const fields = z.record(z.string(),value);
const path = z.string().regex(/^\$(?:\.[\w-]+|\[\d+\])*$/, 'Expected JSONPath using fields and array indices');
const extraction = z.union([
  path.transform(jsonpath => ({jsonpath})),
  z.strictObject({jsonpath:path, default:z.unknown().optional()}),
  z.strictObject({header:z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/), default:z.unknown().optional()}),
]);
const extracts = z.record(z.string().regex(/^[A-Za-z_]\w*$/),extraction);
const contains = z.union([z.string(),z.array(z.string()).min(1)]);
const check = z.strictObject({
  subject:z.enum(['http-code','body','headers']).optional(), contains:contains.optional(),
  status:z.number().int().optional(), not:z.boolean().optional(),
}).refine(row => row.contains !== undefined || row.status !== undefined);
const jsonCheck = z.strictObject({jsonpath:path,validate:z.boolean().optional(),'expected-value':z.unknown().optional()});
const schema = z.strictObject({
  url:z.string().min(1), label:z.string().optional(), method:z.string().regex(/^[a-z]+$/i).default('GET'),
  headers:z.record(z.string(),value.nullable()).optional(),params:fields.optional(),query:fields.optional(),
  json:z.json().optional(), body:z.string().optional(), form:fields.optional(),
  multipart:z.record(z.string(),z.union([value,z.strictObject({
    filename:z.string().min(1),content:z.string(),type:z.string().optional(),encoding:z.enum(['base64','utf8']).optional(),
  })])).optional(),
  auth:z.union([z.strictObject({bearer:z.string()}),z.strictObject({username:z.string(),password:z.string()})]).optional(),
  timeout:z.union([z.number(),z.string()]).optional(), 'follow-redirects':z.boolean().optional(),
  followRedirects:z.boolean().optional(), cookies:z.boolean().default(true),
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
function rememberCookies(jar:Map<string,string>,url:URL,headers:Headers) {
  for (const cookie of getSetCookies(headers)) {
    if (!cookie?.name) continue;
    if (cookie.secure && url.protocol !== 'https:') continue;
    if (cookie.domain && cookie.domain.replace(/^\./,'').toLowerCase() !== url.hostname) continue;
    const directory = url.pathname.slice(0,url.pathname.lastIndexOf('/')) || '/';
    const path = cookie.path?.startsWith('/') ? cookie.path : directory;
    const key = JSON.stringify([url.origin,path,cookie.name]);
    const expires = cookie.maxAge !== undefined ? Date.now()+cookie.maxAge*1000 : Number(cookie.expires);
    if (expires <= Date.now()) jar.delete(key);
    else jar.set(key, JSON.stringify({value:cookie.value, expires}));
  }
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

function inspect(spec:Spec, status:number, headers:Headers, body:string) {
  function fail(reason:string):never {
    throw Object.assign(new AssertionError({message:'HTTP assertion failed: '+reason}),{status});
  }
  let parsed:unknown;
  function lookup(expr:string) {
    if (parsed === undefined) {
      try { parsed = JSON.parse(body); } catch { fail('expected a JSON response'); }
    }
    let item:unknown = parsed;
    for (const [,key,index] of expr.matchAll(/\.([\w-]+)|\[(\d+)\]/g)) {
      const field = key ?? index;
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
  const pairs = Object.entries({...spec['extract-jsonpath'],...spec.extract}).map(([name,selector]) => {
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

export async function request(input:Record<string,unknown>, ctx:Context) {
  ctx.signal.throwIfAborted();
  const result = schema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    const message = issue.path[0] === 'extract' ? 'Expected JSONPath or header extraction' : issue.message;
    throw Error('Invalid HTTP request at '+issue.path.join('.')+': '+message);
  }
  const spec = result.data;
  if (spec.followRedirects !== undefined && spec['follow-redirects'] !== undefined)
    throw Error('HTTP request cannot specify both followRedirects and follow-redirects');
  if (Object.keys(spec.params ?? {}).some(key => Object.hasOwn(spec.query ?? {}, key)))
    throw Error('Duplicate HTTP query parameter in params and query');
  if (Object.keys(spec.extract ?? {}).some(key => Object.hasOwn(spec['extract-jsonpath'] ?? {}, key)))
    throw Error('Duplicate HTTP extraction name');
  const timeout = durationMs(spec.timeout ?? '30s');
  if (timeout < 1 || timeout > 2147483647) throw Error('Invalid HTTP timeout');
  const signal = AbortSignal.any([ctx.signal,AbortSignal.timeout(Math.ceil(timeout))]);
  let url = httpUrl(spec.url);
  for (const [key,v] of Object.entries({...spec.params,...spec.query})) url.searchParams.append(key,String(v));
  let method = spec.method.toUpperCase();
  let headers = new Headers();
  for (const scope of [ctx.headers,spec.headers ?? {}]) for (const [key,v] of Object.entries(scope))
    if (v === null) headers.delete(key); else headers.set(key,String(v));
  if (spec.auth) headers.set('authorization','bearer' in spec.auth ? 'Bearer '+spec.auth.bearer :
    'Basic '+Buffer.from(spec.auth.username+':'+spec.auth.password).toString('base64'));
  let body = payload(spec,headers);
  let includeCookies = spec.cookies;
  for (let hop=0;;hop++) {
    const outgoing = new Headers(headers);
    if (includeCookies && !outgoing.has('cookie')) {
      const cookies = cookieHeader(ctx.cookies,url);
      if (cookies) outgoing.set('cookie',cookies);
    }
    const response = await fetch(url,{headers:outgoing,method,body,redirect:'manual',signal});
    const {status} = response;
    if (includeCookies) rememberCookies(ctx.cookies,url,response.headers);
    const location = response.headers.get('location');
    if (!location || ![301,302,303,307,308].includes(status) || !(spec.followRedirects ?? spec['follow-redirects'] ?? true)) {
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
      return {status,body:text,headers:Object.fromEntries(response.headers),extracted:inspect(spec,status,response.headers,text)};
    }
    await response.body?.cancel();
    if (hop>=20) throw Error('HTTP redirect limit exceeded');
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
    }
    url=next;
  }
}
