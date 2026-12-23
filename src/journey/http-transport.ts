import {addAbortListener} from 'node:events';
import {pipeline,Transform} from 'node:stream';
import zlib from 'node:zlib';
import {Dispatcher,FormData,getGlobalDispatcher,Response,type Headers} from 'undici';

export interface TransportRequest {
  readonly url:string; readonly method:string; readonly headers:Readonly<Record<string,string>>;
  readonly body?:string|Uint8Array; readonly signal:AbortSignal;
}
export interface TransportResponse {
  readonly status:number; readonly headers:Readonly<Record<string,string|readonly string[]>>;
  /** Bytes as received. The host decodes content-encoding and enforces the size limit. */
  readonly body:AsyncIterable<Uint8Array>;
  /** Release the connection without reading the body. */
  discard?():void|PromiseLike<void>;
}
/** Sends one request. The host owns redirects, cookies, retries, signing and timeouts. */
export interface Transport { send(request:TransportRequest):Promise<TransportResponse>; close?():void|PromiseLike<void> }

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
