// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners,once} from 'node:events';
import {createServer} from 'node:net';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer as createHttpServer} from 'node:http';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import zlib from 'node:zlib';
import {checkedRequest,request} from '../dist/journey/http.js';
import {badPorts,defaultTransport,wireHeaders} from '../dist/journey/http-transport.js';

const context=(signal=new AbortController().signal,extra={})=>({signal,cookies:new Map(),...extra});

async function http(t,handler){
  const server=createHttpServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}
/** Answers each request with fixed bytes, then ends, resets or holds the connection. */
async function raw(t,send,then){
  const sockets=new Set();
  const server=createServer(socket=>{
    sockets.add(socket);
    socket.on('error',()=>{});
    socket.once('data',()=>{
      if(send)socket.write(send);
      if(then==='end')socket.end();
      if(then==='reset')setTimeout(()=>socket.resetAndDestroy(),send?100:0);
    });
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{for(const socket of sockets)socket.destroy();server.close();});
  return 'http://127.0.0.1:'+server.address().port+'/';
}

const list=headers=>new Map(Object.entries(headers).map(([name,value])=>[name.toLowerCase(),{name,value}]));
const wire=(headers,{https=false,method='GET',body,type}={})=>Object.entries(wireHeaders(list(headers),https,method,body,type));

test('wireHeaders adds the defaults of fetch after the journey headers',()=>{
  assert.deepEqual(wire({'X-Zed':'1','B-b':'2',Authorization:'t'}),[['X-Zed','1'],['B-b','2'],['Authorization','t'],
    ['accept','*/*'],['accept-language','*'],['sec-fetch-mode','cors'],['user-agent','undici'],['accept-encoding','gzip, deflate']]);
  assert.equal(Object.fromEntries(wire({},{https:true}))['accept-encoding'],'br, gzip, deflate');
  assert.deepEqual(wire({Accept:'a','Accept-Language':'fr','User-Agent':'u','Accept-Encoding':'identity'}),
    [['Accept','a'],['Accept-Language','fr'],['User-Agent','u'],['Accept-Encoding','identity'],['sec-fetch-mode','cors']]);
});
test('wireHeaders overwrites sec-fetch-mode in place and drops host',()=>{
  assert.deepEqual(wire({'Sec-Fetch-Mode':'navigate',Host:'other.invalid'}).slice(0,2),[['sec-fetch-mode','cors'],['accept','*/*']]);
});
test('wireHeaders disables caching for conditional requests and appends identity for ranges',()=>{
  for(const name of ['if-none-match','if-modified-since','if-match','if-unmodified-since','if-range']){
    const sent=Object.fromEntries(wire({[name]:'v'}));
    assert.equal(sent.pragma,'no-cache',name);
    assert.equal(sent['cache-control'],'no-cache',name);
  }
  assert.equal(Object.fromEntries(wire({'if-match':'v','Cache-Control':'max-age=1'}))['cache-control'],undefined);
  assert.equal(Object.fromEntries(wire({range:'bytes=0-1'}))['accept-encoding'],'identity');
  assert.equal(Object.fromEntries(wire({range:'bytes=0-1','Accept-Encoding':'br'}))['Accept-Encoding'],'br, identity');
});
test('wireHeaders names the body type and length',()=>{
  const sent=Object.fromEntries(wire({},{method:'POST',body:'é',type:'text/plain;charset=UTF-8'}));
  assert.equal(sent['content-type'],'text/plain;charset=UTF-8');
  assert.equal(sent['content-length'],'2');
  assert.equal(Object.fromEntries(wire({'Content-Type':'a/b'},{method:'POST',body:'x',type:'c/d'}))['content-type'],undefined);
  assert.equal(Object.fromEntries(wire({},{method:'PUT'}))['content-length'],'0');
  assert.equal(Object.fromEntries(wire({},{method:'DELETE'}))['content-length'],undefined);
});
test('the blocked ports are those of fetch',()=>{
  const undici=dirname(createRequire(import.meta.url).resolve('undici'));
  const {badPortsSet}=createRequire(import.meta.url)(join(undici,'lib','web','fetch','constants.js'));
  assert.equal(badPorts.size,badPortsSet.size);
  assert.deepEqual([...badPorts].sort(),[...badPortsSet].sort());
});

test('a 421 reaches the server once and the journey sees it, also for a write',async t=>{
  let requests=0;
  const origin=await http(t,(req,res)=>{requests++;req.resume();res.writeHead(421).end('elsewhere');});
  const response=await request({url:origin,method:'POST',json:{a:1}},context());
  assert.equal(response.status,421);
  assert.equal(requests,1);
});
test('evidence capture sees journey headers only, so no default value is masked',async t=>{
  const origin=await http(t,(req,res)=>res.end('ok'));
  let evidence;
  await checkedRequest({url:origin,headers:{'x-token':'opaque-value'}},context(),undefined,undefined,data=>{evidence=data;});
  assert.ok(evidence.secrets.includes('opaque-value'));
  for(const value of ['cors','*','*/*','undici','gzip, deflate'])assert.ok(!evidence.secrets.includes(value),value);
});

const text='transport response '.repeat(20);
const encodings={
  gzip:[zlib.gzipSync(text),'gzip'],'x-gzip':[zlib.gzipSync(text),'X-Gzip'],deflate:[zlib.deflateSync(text),'deflate'],
  'raw deflate':[zlib.deflateRawSync(text),'deflate'],br:[zlib.brotliCompressSync(text),'br'],
  stacked:[zlib.brotliCompressSync(zlib.gzipSync(text)),'gzip, br'],
  'truncated gzip':[zlib.gzipSync(text).subarray(0,-8),'gzip'],
};
for(const [name,[content,coding]] of Object.entries(encodings))test('decodes '+name+' and keeps the headers',async t=>{
  const origin=await http(t,(req,res)=>res.writeHead(200,{'content-encoding':coding,'content-length':content.length}).end(content));
  const response=await request({url:origin},context());
  assert.equal(response.body,text);
  assert.equal(response.headers['content-encoding'],coding);
  assert.equal(response.headers['content-length'],String(content.length));
});
test('the size limit counts decoded bytes',async t=>{
  const bomb=zlib.gzipSync(Buffer.alloc(8*1024*1024));
  const origin=await http(t,(req,res)=>res.writeHead(200,{'content-encoding':'gzip'}).end(bomb));
  await assert.rejects(request({url:origin},context(undefined,{maxResponseBytes:65536})),
    {name:'Error',message:'HTTP response exceeded the configured byte limit'});
});
test('corrupt encoded bytes terminate the response',async t=>{
  const origin=await http(t,(req,res)=>res.writeHead(200,{'content-encoding':'gzip'}).end('not gzip at all'));
  await assert.rejects(request({url:origin},context()),
    error=>error.name==='TypeError'&&error.message==='terminated'&&error.cause.code==='Z_DATA_ERROR');
});
test('a repeated response header keeps every value and each set-cookie',async t=>{
  const url=await raw(t,'HTTP/1.1 200 OK\r\nX-Dup: one\r\nx-dup: two\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\ncontent-length: 0\r\n\r\n','end');
  const cookies=new Map(),response=await request({url},context(undefined,{cookies}));
  assert.equal(response.headers['x-dup'],'one, two');
  assert.equal(cookies.size,2);
});

test('header bytes are read as latin1 and keep their trailing space, also on the dispatcher bundled with Node',async t=>{
  const url=await raw(t,Buffer.from('HTTP/1.1 200 OK\r\nx-a: caf\xe9 \t\r\ncontent-length: 0\r\n\r\n','latin1'),'end');
  const script=`new Response();const {request}=await import(process.argv[1]);
    const {headers}=await request({url:process.argv[2]},{signal:new AbortController().signal,cookies:new Map()});
    process.stdout.write(JSON.stringify(headers['x-a']));process.exit();`;
  const {stdout}=await promisify(execFile)(process.execPath,
    ['--input-type=module','-e',script,new URL('../dist/journey/http.js',import.meta.url).href,url],{timeout:20000});
  assert.equal(JSON.parse(stdout),'caf\xe9 \t');
});

const short='HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\npartial';
const uncertain={name:'UncertainError',message:'HTTP delivery uncertain. Check effects before retrying.'};
const failed=code=>error=>error.name==='TypeError'&&error.message==='fetch failed'&&error.cause.code===code;
const terminated=code=>error=>error.name==='TypeError'&&error.message==='terminated'&&error.cause.code===code;
const timedOut={name:'TimeoutError',message:'The operation was aborted due to timeout'};
for(const [name,send,then,fields,expected] of [
  ['reset before a read is answered','','reset',{},failed('ECONNRESET')],
  ['reset before a write is answered','','reset',{method:'POST',body:'x'},uncertain],
  ['reset during the body of a write',short,'reset',{method:'POST',body:'x'},terminated('ECONNRESET')],
  ['close during a body',short,'end',{},terminated('UND_ERR_SOCKET')],
  ['header timeout of a read','','hold',{timeout:'100ms'},timedOut],
  ['header timeout of a write','','hold',{timeout:'100ms',method:'POST',body:'x'},uncertain],
  // As with fetch: nothing is sent, and the request waits for its timeout.
  ['declared length shorter than the body','','hold',{timeout:'100ms',method:'POST',body:'payload',headers:{'content-length':'2'}},uncertain],
  ['body timeout',short,'hold',{timeout:'100ms',method:'POST',body:'x'},timedOut],
])test(name,async t=>{
  const url=await raw(t,send,then),stop=new AbortController();
  await assert.rejects(request({url,...fields},context(stop.signal)),expected);
  assert.equal(getEventListeners(stop.signal,'abort').length,0);
});
for(const [name,send] of [['before the headers',''],['during the body',short]])test('a cancelled user keeps its own reason '+name,async t=>{
  const url=await raw(t,send,'hold'),stop=new AbortController(),reason=new DOMException('stopped by user','AbortError');
  setTimeout(()=>stop.abort(reason),100);
  await assert.rejects(request({url},context(stop.signal)),error=>error===reason);
});
test('a refused connection keeps its code',async()=>{
  const server=createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const {port}=server.address();
  server.close();
  await once(server,'close');
  await assert.rejects(request({url:'http://127.0.0.1:'+port},context()),failed('ECONNREFUSED'));
});

test('listeners on the user signal do not accumulate',{timeout:60000},async t=>{
  const origin=await http(t,(req,res)=>res.end('ok'));
  const stop=new AbortController();
  const run=async count=>{
    for(let done=0;done<count;done+=50)
      await Promise.all(Array.from({length:Math.min(50,count-done)},()=>request({url:origin},context(stop.signal))));
    return getEventListeners(stop.signal,'abort').length;
  };
  const after10=await run(10);
  assert.ok(await run(10000)<=after10);
});

test('the default transport sends the headers it is given, unchanged',async t=>{
  let received;
  const origin=await http(t,(req,res)=>{received=req.rawHeaders;res.writeHead(201,{'x-a':'b'}).end('made');});
  const response=await defaultTransport.send({url:origin+'/p?#f',method:'GET',headers:{'X-Only':'1'},signal:new AbortController().signal});
  const chunks=[];
  for await(const chunk of response.body)chunks.push(chunk);
  assert.equal(response.status,201);
  assert.equal(response.headers['x-a'],'b');
  assert.equal(Buffer.concat(chunks).toString(),'made');
  assert.deepEqual(received.filter((_,i)=>i%2===0),['host','connection','X-Only']);
});
