import {noteFailure} from './failures.js';
import {addAbortListener} from 'node:events';
import {AssertionError} from 'node:assert';
import {pipeline,Transform} from 'node:stream';
import {setImmediate as pause} from 'node:timers/promises';
import zlib from 'node:zlib';
import type {Extractor,RequestHook,ResponseCheck,ResponseView,Transport,TransportRequest,TransportResponse} from '@maxoperf/miniperf-sdk';
import {Dispatcher,FormData,getGlobalDispatcher,Headers,Response} from 'undici';
import type {EngineParts} from './engine-parts.js';

export type {TransportRequest,TransportResponse,Transport};

export const defaultTransport:Transport={
  async send({url,method,headers,body,signal}) {
    const {origin}=new URL(url);
    // `request(url)` would drop the `?` of an empty query. The fragment is never sent.
    const path=url.slice(origin.length).split('#',1)[0];
    // The installed dispatcher can be the one bundled with Node, whose own `request` reads header bytes as UTF-8.
    // This package's `request` reads them as latin1, like `fetch`.
    const {statusCode,headers:received,body:stream}=await Dispatcher.prototype.request.call(getGlobalDispatcher(),{origin,path,
      method:method as Dispatcher.HttpMethod,headers,signal,body:body===undefined?undefined:await framed(headers,body,signal)});
    // A connection that fails before the body is read must not end the process.
    stream.on('error',()=>{});
    return {status:statusCode,headers:received as TransportResponse['headers'],body:stream,
      // Does not wait for a body that never ends.
      discard() { stream.destroy(); }};
  },
};

// A journey can declare a length that differs from the body. Both cases behave as with `fetch`: a longer one
// fails while the bytes are written, and with a shorter one nothing is sent and only an abort ends the request.
async function framed(headers:TransportRequest['headers'],body:string|Uint8Array,signal:AbortSignal) {
  for(const name in headers) {
    if(name.length!==14||name.toLowerCase()!=='content-length')continue;
    const actual=Buffer.byteLength(body);
    if(headers[name]===String(actual))break;
    if(Number(headers[name])<actual) {
      signal.throwIfAborted();
      await new Promise((_,reject)=>addAbortListener(signal,()=>reject(signal.reason)));
    }
    return (async function*(){yield Buffer.from(body);})() as unknown as Dispatcher.DispatchOptions['body'];
  }
  return body;
}

/**
 * Response headers as `fetch` exposes them: repeated values folded, names sorted and each set-cookie apart.
 * `Headers.append` would trim the values, so this reads them as received.
 */
export function receivedHeaders(received:TransportResponse['headers']):Headers {
  const values=new Map<string,string>(),cookies:string[]=[];
  for(const name in received) {
    const key=name.toLowerCase(),item=received[name],separator=key==='cookie'?'; ':', ';
    if(key==='set-cookie')cookies.push(...typeof item==='string'?[item]:item);
    const joined=typeof item==='string'?item:item.join(separator),before=values.get(key);
    values.set(key,before===undefined?joined:before+separator+joined);
  }
  return {
    get:(name:string)=>values.get(name.toLowerCase())??null,
    getSetCookie:()=>[...cookies],
    *[Symbol.iterator]() {
      for(const key of [...values.keys()].sort()) {
        if(key==='set-cookie')for(const cookie of cookies)yield [key,cookie];
        else yield [key,values.get(key)!];
      }
    },
  } as unknown as Headers;
}

/** Headers by lowercase name, in the order they were first set, with the latest spelling. */
export type HeaderList=Map<string,{name:string;value:string}>;
const conditional=['if-modified-since','if-none-match','if-unmodified-since','if-match','if-range'];

/** Everything that is sent: the composed headers, then what `fetch` would add. */
export function wireHeaders(headers:HeaderList,https:boolean,method:string,body?:string|Uint8Array,type?:string) {
  const wire:Record<string,string>={};
  for(const [key,{name,value}] of headers) {
    if(key==='sec-fetch-mode')wire[key]='cors';
    else if(key!=='host')wire[name]=value; // The URL decides the host.
  }
  const add=(name:string,value:string)=>{if(!headers.has(name))wire[name]=value;};
  if(type!==undefined)add('content-type',type);
  add('accept','*/*');
  add('accept-language','*');
  add('sec-fetch-mode','cors');
  add('user-agent','undici');
  if(conditional.some(name=>headers.has(name))) {
    add('pragma','no-cache');
    add('cache-control','no-cache');
  }
  if(headers.has('range')) {
    const accepted=headers.get('accept-encoding');
    if(accepted)wire[accepted.name]=accepted.value+', identity';
    else wire['accept-encoding']='identity';
  } else add('accept-encoding',https?'br, gzip, deflate':'gzip, deflate');
  if(body!==undefined)add('content-length',String(Buffer.byteLength(body)));
  else if(method==='POST'||method==='PUT')add('content-length','0');
  return wire;
}

/** Ports that `fetch` never connects to. */
export const badPorts:ReadonlySet<string>=new Set(('1 7 9 11 13 15 17 19 20 21 22 23 25 37 42 43 53 69 77 79 87 95 101 102 103 '+
  '104 109 110 111 113 115 117 119 123 135 137 139 143 161 179 389 427 465 512 513 514 515 526 530 531 532 540 548 554 556 '+
  '563 587 601 636 989 990 993 995 1719 1720 1723 2049 3659 4045 4190 5060 5061 6000 6566 6665 6666 6667 6668 6669 6679 '+
  '6697 10080').split(' '));

type Fields={json?:unknown; body?:string; form?:Record<string,string|number|boolean>;
  multipart?:Record<string,string|number|boolean|{filename:string;content:string;type?:string;encoding?:'base64'|'utf8'}>};
type Payload={body?:string|Uint8Array; type?:string};

/** The bytes of a request body, and the content type to use when the journey sets none. */
export function encodeBody({json,body,form,multipart}:Fields):Payload|Promise<Payload> {
  if([json,body,form,multipart].filter(x=>x!==undefined).length>1)
    throw Error('HTTP request accepts only one of json, body, form or multipart');
  if(json!==undefined)return {body:JSON.stringify(json),type:'application/json'};
  if(form) {
    const data=new URLSearchParams();
    for(const [key,item] of Object.entries(form))data.append(key,String(item));
    return {body:data.toString(),type:'application/x-www-form-urlencoded;charset=UTF-8'};
  }
  if(multipart) {
    const data=new FormData();
    for(const [key,item] of Object.entries(multipart)) {
      if(typeof item!=='object')data.append(key,String(item));
      else data.append(key,new Blob([Buffer.from(item.content,item.encoding??'utf8')],{type:item.type}),item.filename);
    }
    const encoded=new Response(data),type=encoded.headers.get('content-type')!;
    return encoded.arrayBuffer().then(bytes=>({body:new Uint8Array(bytes),type}));
  }
  return body===undefined?{}:{body,type:'text/plain;charset=UTF-8'};
}

// Some servers send "deflate" without the zlib wrapper, so the first byte decides.
function inflate(options:zlib.ZlibOptions) {
  let inner:zlib.Inflate|zlib.InflateRaw|undefined;
  return new Transform({
    transform(chunk:Buffer,_encoding,done) {
      if(!inner) {
        if(!chunk.length)return done();
        inner=(chunk[0]&0x0f)===0x08?zlib.createInflate(options):zlib.createInflateRaw(options);
        inner.on('data',data=>this.push(data)).on('error',error=>this.destroy(error));
      }
      inner.write(chunk,done);
    },
    flush(done) {
      if(!inner)return done();
      inner.on('end',()=>done()).end();
    },
    destroy(error,done) {inner?.destroy(); done(error);},
  });
}

// Lenient like browsers and curl, which accept truncated responses.
const lenient={flush:zlib.constants.Z_SYNC_FLUSH,finishFlush:zlib.constants.Z_SYNC_FLUSH};
const gunzip=()=>zlib.createGunzip(lenient);
const codings:Record<string,()=>Transform>={
  gzip:gunzip,'x-gzip':gunzip,deflate:()=>inflate(lenient),
  br:()=>zlib.createBrotliDecompress({flush:zlib.constants.BROTLI_OPERATION_FLUSH,finishFlush:zlib.constants.BROTLI_OPERATION_FLUSH}),
  ...(zlib.createZstdDecompress&&{zstd:()=>zlib.createZstdDecompress(
    {flush:zlib.constants.ZSTD_e_continue,finishFlush:zlib.constants.ZSTD_e_end})}),
};
/** Statuses that carry no body. */
export const nullBodyStatus:ReadonlySet<number>=new Set([101,103,204,205,304]);

/** Decoder stack for a response, last coding first. One unknown coding leaves the bytes as received. */
export function decoders(method:string,status:number,encoding:string|null):(()=>Transform)[] {
  if(!encoding||method==='HEAD'||nullBodyStatus.has(status))return [];
  const names=encoding.toLowerCase().split(',');
  if(names.length>5)throw Error('too many content-encodings in response: '+names.length+', maximum allowed is 5');
  const stack:(()=>Transform)[]=[];
  for(const name of names.reverse()) {
    const coding=name.trim();
    if(!Object.hasOwn(codings,coding))return [];
    stack.push(codings[coding]);
  }
  return stack;
}

export function decodeBody(body:AsyncIterable<Uint8Array>,stack:(()=>Transform)[]):AsyncIterable<Uint8Array> {
  // pipeline forwards a cut connection to the reader. The reader reports it, so the callback does nothing.
  return stack.length?pipeline([body,...stack.map(create=>create())] as unknown as [NodeJS.ReadableStream,...NodeJS.ReadWriteStream[]],
    ()=>{}) as unknown as AsyncIterable<Uint8Array>:body;
}

// Everything below runs plugin code on the request path. A journey without plugins never calls it.

/** Waits for a plugin call, but never past `signal`. A plugin can ignore the signal it was given. */
export function until<T>(call:()=>T|PromiseLike<T>,signal:AbortSignal):Promise<T> {
  return new Promise<T>((resolve,reject)=>{
    signal.throwIfAborted();
    const listener=addAbortListener(signal,()=>reject(signal.reason));
    new Promise<T>(done=>done(call())).then(resolve,reject).finally(()=>listener[Symbol.dispose]());
  });
}

/** A plugin's error, naming the plugin, the call and the place, and masked. The original is dropped, since it can hold
 *  secrets. `at` is ` at <path> (<file:line>)`, built only when a part fails. */
export function pluginError(error:unknown,name:string,call:string,at:string,redact:(text:string)=>string):Error {
  const reason=name+' '+call+'() failed',actual=redact(String(error instanceof Error?error.message:error));
  const message=reason+at+': '+actual;
  // The plugin's own words stay on the terminal of a local run. The saved summary keeps the fixed reason.
  return noteFailure(error instanceof Error&&error.name==='AssertionError'?new AssertionError({message}):Error(message),{reason,actual});
}

const credentialHeaders=new Set(['cookie','set-cookie','authorization','proxy-authorization']);

/** `redact`, which also hides the credentials of one exchange. A plugin can repeat them in its error text.
 *  Built only when a part has failed. */
export function withoutCredentials(redact:(text:string)=>string,...exchange:(object|undefined)[]) {
  return (text:string)=>{
    const hidden=new Set<string>();
    // Declared secrets go first, as whole values, so hide each credential in the form that leaves. A shorter value would blank out ordinary words.
    const add=(value:string)=>{if(value.length>=4)for(const form of [value,JSON.stringify(value).slice(1,-1)])hidden.add(redact(form));};
    for(const headers of exchange)for(const [name,value] of Object.entries(headers??{})) {
      const key=name.toLowerCase();
      if(!credentialHeaders.has(key))continue;
      for(const line of [value].flat().flatMap(item=>String(item).split('\n'))) {
        add(line);
        // Also each cookie and the credential after the scheme, which can be repeated alone.
        const items=key==='cookie'?line.split(';'):key==='set-cookie'?[line.split(';',1)[0]]:[line.slice(line.indexOf(' ')+1)];
        for(const item of items) {
          const pair=item.trim(),alone=key.endsWith('cookie')?pair.slice(pair.indexOf('=')+1):pair;
          add(pair);
          add(alone);
        }
      }
    }
    return [...hidden].sort((a,b)=>b.length-a.length).reduce((out,value)=>out.replaceAll(value,'[REDACTED]'),redact(text));
  };
}

/** Response headers for a plugin. Repeated `set-cookie` values are joined with a newline, since a cookie can hold a comma. */
export function pluginHeaders(headers:Headers):Record<string,string> {
  const cookies=headers.getSetCookie();
  return {...Object.fromEntries(headers),...(cookies.length&&{'set-cookie':cookies.join('\n')})};
}

export type PluginRow={plugin:string;with?:Record<string,unknown>};
/** Runs the extractor or check of one row. `key` is its place under the request, such as `assert[0]`. */
export type RunInspector=(kind:'extractors'|'checks',row:PluginRow,key:string,response:ResponseView)=>unknown;

// The request is already resolved, so a row without templates is the same object every time and is checked once.
const checked=new WeakMap<PluginRow,{parts:EngineParts;options:Record<string,unknown>}>();

/** `path` is the request in the project, such as `scenarios.buy.steps[0].request`. */
export function inspectors(parts:EngineParts,path:string,redact:(text:string)=>string,
  place:(path:string)=>string=path=>' at '+path):RunInspector {
  return (kind,row,key,response)=>{
    let known=checked.get(row);
    if(known?.parts!==parts)checked.set(row,known={parts,
      options:parts.options(kind,row,path+'.'+key,value=>structuredClone(value))});
    const part=parts.get(kind,row,path+'.'+key) as Extractor|ResponseCheck;
    const mask=withoutCredentials(redact,response.headers);
    const failed=(error:unknown)=>
      pluginError(error,row.plugin,kind==='checks'?'check':'extract',place(path+'.'+key),mask);
    let result:unknown;
    try {result='extract' in part?part.extract(response,known.options):part.check(response,known.options);}
    catch(error) {throw failed(error);}
    if(typeof (result as PromiseLike<unknown>|undefined)?.then==='function') {
      (result as PromiseLike<unknown>).then(undefined,()=>{});
      throw failed('it must return a value, not a promise.');
    }
    if(kind==='checks'&&result!==true&&typeof result!=='string')throw failed('it must return true or a reason.');
    return kind==='checks'&&typeof result==='string'?mask(result):result;
  };
}

/** The request parts of one execution row, and who is asking. */
export type RequestParts={
  transport?:{name:string;transport:Transport;at?:()=>string};
  hooks?:readonly {name:string;hook:RequestHook;at?:()=>string}[];
  inspect?:RunInspector;
  step:{user:number;iteration:number;label:string};
  redact:(text:string)=>string;
};

/** Runs the `beforeRequest` hooks on copies. `headers` is replaced by what they leave. */
export async function beforeRequest(parts:RequestParts,url:URL,method:string,headers:HeaderList,
  body:string|Uint8Array|undefined,signal:AbortSignal) {
  const request={url:url.href,method,headers:Object.fromEntries(Array.from(headers.values(),row=>[row.name,row.value])),
    body:body instanceof Uint8Array?new Uint8Array(body):body};
  const copy=request.body,authored={...request.headers};
  let target=url,list=headers;
  for(const {name,hook,at} of parts.hooks!) {
    if(!hook.beforeRequest)continue;
    const failed=(error:unknown)=>
      pluginError(error,name,'beforeRequest',at?.()??'',withoutCredentials(parts.redact,authored,request.headers));
    try {await until(()=>hook.beforeRequest!(request,{...parts.step,signal}),signal);}
    catch(error) {signal.throwIfAborted(); throw failed(error);}
    if(request.method!==method||body===undefined&&request.body!==undefined)
      throw failed('it cannot change the method or add a body.');
    const next=URL.parse(request.url);
    if(next?.origin!==url.origin||next.username||next.password)
      throw failed('it changed the request origin. Set the address in the journey.');
    target=next;
    if(request.body!==undefined&&typeof request.body!=='string'&&!(request.body instanceof Uint8Array))
      throw failed('it set a request body that is not text or bytes.');
    try {
      const check=new Headers();
      list=new Map(Object.entries(request.headers).map(([key,value])=>{
        if(typeof value!=='string')throw Error();
        check.set(key,value);
        return [key.toLowerCase(),{name:key,value:check.get(key)!}];
      }));
    } catch {throw failed('it set an invalid HTTP header name or value.');}
  }
  signal.throwIfAborted();
  const sent=request.body;
  const changed=sent!==copy||sent instanceof Uint8Array&&Buffer.compare(sent,body as Uint8Array)!==0;
  if(list!==headers) {
    headers.clear();
    for(const [key,row] of list)headers.set(key,row);
  }
  // The length of the authored body no longer applies.
  if(changed)headers.delete('content-length');
  return {url:target,body:sent,changed};
}

/** Runs the `afterResponse` hooks on a copy of the final response. `sent` are the request headers of the exchange. */
export async function afterResponse(parts:RequestParts,status:number,headers:Headers,body:string,signal:AbortSignal,
  sent?:object) {
  if(!parts.hooks!.some(({hook})=>hook.afterResponse))return {headers,body};
  const cookies=headers.getSetCookie(),view={status,headers:pluginHeaders(headers),body};
  const folded=view.headers['set-cookie'];
  for(const {name,hook,at} of parts.hooks!) {
    if(!hook.afterResponse)continue;
    try {
      await until(()=>hook.afterResponse!(view,{...parts.step,signal}),signal);
      if(typeof view.body!=='string'||Object.values(view.headers).some(value=>typeof value!=='string'))
        throw Error('afterResponse must keep the headers and body as text');
    } catch(error) {
      signal.throwIfAborted();
      const redact=withoutCredentials(parts.redact,sent,pluginHeaders(headers),view.headers);
      throw Object.assign(pluginError(error,name,'afterResponse',at?.()??'',redact),{status});
    }
  }
  // An untouched set-cookie keeps each cookie apart.
  const left=view.headers['set-cookie'];
  return {body:view.body,headers:receivedHeaders({...view.headers,
    ...(left!==undefined&&{'set-cookie':left===folded&&cookies.length?cookies:left.split('\n')})})};
}

// Ends the wait for a body that a plugin never finishes, and refuses what would slip past the size limit.
async function* guarded(name:string,body:any,signal:AbortSignal,discard:()=>unknown) {
  const iterator=body[Symbol.asyncIterator]?.()??body[Symbol.iterator]();
  let done=false,count=0;
  try {
    for(;;) {
      const next:IteratorResult<unknown>=await until(()=>iterator.next(),signal);
      if(next.done){done=true; return;}
      if(!(next.value instanceof Uint8Array))throw Error(name+' returned a body chunk that is not bytes');
      // Chunks that arrive without a pause would keep the timeout from firing.
      if(!(++count%256))await pause();
      yield next.value;
    }
  } finally {
    if(!done) {
      // Neither call is awaited: a stuck body would never let them finish.
      void (async()=>iterator.return?.())().catch(()=>{});
      void (async()=>discard())().catch(()=>{});
    }
  }
}

/** `send` of a plugin transport, checked and bounded like the default one. */
export async function pluginSend({name,transport}:NonNullable<RequestParts['transport']>,request:TransportRequest):Promise<TransportResponse> {
  const {signal}=request;
  const call=(async()=>transport.send({...request,headers:{...request.headers}}))();
  let response:TransportResponse;
  try {response=await until(()=>call,signal);}
  catch(error) {
    // A response that arrives after the wait ended still holds a connection.
    call.then(late=>late?.discard?.()).catch(()=>{});
    throw error;
  }
  const {status,headers,body}=(response??{}) as Partial<TransportResponse> as any;
  if(!Number.isInteger(status)||status<100||status>999||!headers||typeof headers!=='object'||
    typeof (body?.[Symbol.asyncIterator]??body?.[Symbol.iterator])!=='function')
    throw Error(name+' returned an invalid response');
  const discard=()=>response.discard?.();
  return {status,headers,body:guarded(name,body,signal,discard),async discard() {
    const pending=(async()=>discard())();
    await until(()=>pending,signal);
  }};
}
