#!/usr/bin/env node
// Golden record of what the built-in HTTP executor sends and saves. A raw socket server keeps header order,
// spelling and defaults visible. Usage:
//   node scripts/http-golden.mjs --write [DIST]   record test/fixtures/http-engine/golden.json from a build
import {execFile,execFileSync,fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createServer as createTlsServer} from 'node:tls';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import zlib from 'node:zlib';

const root=resolve(import.meta.dirname,'..');
export const fixture=join(root,'test','fixtures','http-engine','golden.json');

// ---- raw responses ----------------------------------------------------------------------------------------------
function reply(status=200,headers=[],body='ok',length=Buffer.byteLength(body)){
  const lines=['HTTP/1.1 '+status+' X',...headers,...(length===null?[]:['content-length: '+length]),'',''];
  return Buffer.concat([Buffer.from(lines.join('\r\n'),'latin1'),Buffer.from(body)]);
}
const ok=()=>reply();
const json=(value,headers=[])=>reply(200,['content-type: application/json',...headers],JSON.stringify(value));
const redirect=(status,location,headers=[])=>reply(status,['location: '+location,...headers],'');
// Headers and a first chunk, never the end.
const endless=(status,headers=[])=>({send:reply(status,[...headers,'transfer-encoding: chunked'],'4\r\nbusy\r\n',null),then:'hold'});
// A declared length the connection never delivers.
const short=(then,headers=[],body=Buffer.from('partial'))=>({send:reply(200,headers,body,body.length+100),then});
const sequence=(...items)=>(_,n)=>items[Math.min(n,items.length-1)];

// ---- cases ------------------------------------------------------------------------------------------------------
const cases={};
/**
 * steps and project are values or functions of the server URLs {a,b,closed}. respond(request,index) returns bytes
 * or {send,then:'end'|'reset'|'hold'}. direct:false skips the second run that records responses and error names.
 */
const add=(name,steps,extra={})=>{
  if(cases[name])throw Error('Duplicate golden case '+name);
  cases[name]={steps,...extra};
};
const request=fields=>({url:'__A__/',...fields});
const one=(name,fields,extra)=>add(name,[{request:request(fields)}],extra);
const body=(content,headers=[])=>()=>reply(200,headers,content);

for(const method of ['TRACE','TRACK','CONNECT'])one('refused: method '+method,{method});
one('refused: port 25',{url:'http://127.0.0.1:25/'});
one('refused: redirect to port 25',{},{respond:()=>redirect(302,'http://127.0.0.1:25/')});
one('refused: 407 response',{},{respond:()=>reply(407,['proxy-authenticate: Basic'],'proxy')});

one('address: empty query',{url:'__A__/a?'});
one('address: empty query and fragment',{url:'__A__/a?#x'});
one('address: escaped path',{url:'__A__/a%20b%2Fc d/é?q=%23+x y'});
one('address: query from params',{url:'__A__/p?z=1',params:{b:'x y&=',a:2},query:{c:true}});

for(const method of ['GET','get','PROPFIND','HEAD','DELETE','OPTIONS'])
  one('method: '+method,{method},method==='HEAD'?{respond:()=>reply(200,[],'',2)}:{});
const post=fields=>({method:'POST',...fields});
one('body: json',post({json:{name:'é',list:[1,true,null]}}));
one('body: string',post({body:'plain é text'}));
one('body: form',post({form:{a:'x y&=é',b:2}}));
one('body: multipart with a file',post({multipart:{field:'value é',n:3,
  file:{filename:'a b.txt',content:'aGVsbG8=',encoding:'base64',type:'text/plain'},raw:{filename:'r.bin',content:'raw'}}}));
one('body: empty POST',post({}));
one('body: GET with a body',{json:{a:1}});

one('headers: mixed case order',{headers:{'X-Zed':'1','B-b':'2',Authorization:'Bearer token-value','a-A':'4'}});
add('headers: set twice in different case',[{request:request({headers:{'x-dup':'second'}})}],
  {project:{headers:{'X-Dup':'first','X-Other':'o'}},direct:false});
one('headers: defaults',{});
const overrides={accept:'text/x-golden','accept-language':'fr','user-agent':'golden-agent','accept-encoding':'identity',
  'sec-fetch-mode':'navigate'};
for(const [name,value] of Object.entries(overrides))one('headers: override '+name,{headers:{[name]:value}});
add('headers: removal with null',[{request:request({headers:{Accept:null,'user-agent':null,'x-drop':null}})}],
  {project:{headers:{accept:'text/x','user-agent':'project','x-drop':'1','x-keep':'1'}},direct:false});
add('headers: header rules',[{request:request({url:'__A__/api/x'})},{request:request({url:'__A__/other'})},
  {request:request({url:'__A__/api/go'})}],{direct:false,
  project:urls=>({headers:{'x-plain':'p'},headerRules:{[urls.a+'/api']:{'x-rule':'r','x-plain':'ruled'},
    [urls.b]:{'x-b':'for-b'}}}),
  respond:(req,n)=>req.port==='A'&&req.path==='/api/go'?redirect(302,'__B__/landing'):ok()});
one('headers: duplicate response headers',{extract:{dup:{header:'x-dup'}},assert:{subject:'headers',contains:'x-dup: one, two'}},
  {respond:()=>reply(200,['X-Dup: one','Set-Cookie: a=1','x-dup: two','Set-Cookie: b=2'])});
one('headers: invalid value',{headers:{'x-bad':'a\nb'}});
one('headers: value outside latin1',{headers:{'x-bad':'☃'}});

const text='golden response '.repeat(8);
const gzip=zlib.gzipSync(text);
const encodings={
  gzip:[gzip,'gzip'],'x-gzip':[gzip,'x-gzip'],deflate:[zlib.deflateSync(text),'deflate'],
  'raw deflate':[zlib.deflateRawSync(text),'deflate'],br:[zlib.brotliCompressSync(text),'br'],
  // Bytes, so a server Node without zstd still sends the same response.
  zstd:[Buffer.from('KLUv/SCAvQAAgGdvbGRlbiByZXNwb25zZSABANqkcwk=','base64'),'zstd'],
  'two encodings':[zlib.brotliCompressSync(gzip),'gzip, br'],
  'six encodings':[Array.from({length:6}).reduce(value=>zlib.gzipSync(value),Buffer.from(text)),'gzip,gzip,gzip,gzip,gzip,gzip'],
  'known with unknown':[Buffer.from(text),'gzip, golden'],
  'truncated gzip':[gzip.subarray(0,gzip.length-8),'gzip'],
};
for(const [name,[content,coding]] of Object.entries(encodings))
  one('encoding: '+name,{},{respond:body(content,['content-encoding: '+coding])});
one('encoding: gzip on 404',{},{respond:()=>reply(404,['content-encoding: gzip'],gzip)});
one('encoding: gzip on HEAD',{method:'HEAD'},{respond:()=>reply(200,['content-encoding: gzip'],'',gzip.length)});
one('encoding: gzip on 204',{},{respond:()=>reply(204,['content-encoding: gzip'],'',null)});

const tlsSteps=[{request:request({})},{request:request(post({json:{a:1}}))}];
for(const [name,value] of Object.entries(overrides))for(const fields of [{},post({json:{a:1}})])
  tlsSteps.push({request:request({...fields,headers:{[name]:value}})});
add('https: defaults and overrides',tlsSteps,{tls:true,respond:body(gzip,['content-encoding: gzip'])});

const sensitive={authorization:'Bearer token-value','x-custom':'c'};
for(const status of [301,302,303,307,308])
  one('redirect: '+status,post({json:{a:1},headers:{'x-custom':'c','content-language':'en'},followRedirects:true}),
    {respond:sequence(redirect(status,'/next'),ok())});
one('redirect: body never ends',{timeout:'2s'},{respond:sequence(endless(302,['location: /next']),ok())});
one('redirect: retried 503 body never ends',{timeout:'2s',retry:{attempts:2,delayMs:1,statuses:[503]}},
  {respond:sequence(endless(503),ok())});
one('redirect: cross-origin GET',{headers:sensitive,sign:{secret:'golden-secret'}},
  {respond:req=>req.port==='B'?ok():req.path==='/'?redirect(302,'__B__/other',['set-cookie: s=1; Path=/']):ok()});
one('redirect: cross-origin POST refused',post({json:{a:1},headers:sensitive}),{respond:()=>redirect(307,'__B__/other')});
one('redirect: loop limit',{},{respond:()=>redirect(302,'/')});

add('cookies: set, send, delete, path and expiry',
  ['/x/login','/sub/page','/x/deeper','/subway','/x/logout','/x/after'].map(path=>({request:request({url:'__A__'+path})})),
  {respond:req=>req.path==='/x/login'?reply(200,['set-cookie: root=1; Path=/','set-cookie: sub=2; Path=/sub',
    'set-cookie: dir=3','set-cookie: zero=4; Max-Age=0','set-cookie: past=5; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/',
    'set-cookie: future=6; Expires=Wed, 01 Jan 2200 00:00:00 GMT; Path=/','set-cookie: aged=7; Max-Age=3600; Path=/',
    'set-cookie: secure=8; Secure; Path=/']):
    req.path==='/x/logout'?reply(200,['set-cookie: root=; Max-Age=-1; Path=/']):ok()});

const special={host:'golden.invalid',range:'bytes=0-1','if-none-match':'"v1"',
  'if-modified-since':'Wed, 01 Jan 2020 00:00:00 GMT','if-match':'"v1"',
  'if-unmodified-since':'Wed, 01 Jan 2020 00:00:00 GMT','if-range':'"v1"','content-length':'999',connection:'close',
  expect:'100-continue','transfer-encoding':'chunked'};
for(const [name,value] of Object.entries(special)){
  one('special header: '+name,{headers:{[name]:value}});
  one('special header: '+name+' on POST',post({body:'payload',headers:{[name]:value}}));
}
one('special header: content-length too short',post({body:'payload',headers:{'content-length':'2'}}));
one('special header: connection upgrade',{headers:{connection:'upgrade'}});

// Every lifecycle event a plugin sees, in order.
add('feature: lifecycle plugin',[{request:request({})},{request:request({url:'__A__/second'})}],{plugin:true,direct:false});
function library(req){
  if(req.path==='/api/catalog')return json({'book.list':[{'catalog number':17,'in stock':true}]});
  if(req.path==='/api/books')return json({books:[{id:17}]});
  return reply(200,['content-type: text/html'],'<title>Library</title><button>Reserve book</button><output>Available</output>');
}
const example=(name,extra={})=>add('example: '+name,null,{example:name,respond:library,direct:false,...extra});
example('journey/quoted-fields.yaml');
example('journey/retry.yaml',{respond:sequence(reply(503),reply(200))});
example('journey/outputs.yaml');
example('journey/datasets.yaml',{unordered:true});
const token={secrets:{API_TOKEN:'golden-token',CATALOG_TOKEN:'golden-token'}};
example('secret-binding/catalog.yaml',{...token,env:urls=>({SITE:urls.a})});
example('guided/secrets.yaml',{...token,env:urls=>({LIBRARY_URL:urls.a})});

one('failure: cut during body',{},{respond:()=>short('end')});
one('failure: cut during gzip body',{},{respond:()=>short('end',['content-encoding: gzip'],gzip.subarray(0,10))});
one('failure: connection refused',{url:'__CLOSED__/'});
one('failure: connection refused on POST',post({url:'__CLOSED__/',body:'x'}));
for(const fields of [{},post({body:'write'})]){
  const method=fields.method??'GET';
  one('failure: reset before response, '+method,fields,{respond:()=>({send:'',then:'reset'})});
  one('failure: reset during body, '+method,fields,{respond:()=>short('reset')});
  one('failure: timeout before headers, '+method,{...fields,timeout:'1s'},{respond:()=>({send:'',then:'hold'})});
  one('failure: timeout during body, '+method,{...fields,timeout:'1s'},{respond:()=>short('hold')});
}
one('failure: oversized body',{},{maxResponseBytes:1024,respond:()=>reply(200,[],'x'.repeat(2048))});
one('failure: malformed response',{},{respond:()=>({send:'HTTP/1.1 abc\r\n\r\n',then:'end'})});

const retry={attempts:3,delayMs:1,statuses:[503]};
one('policy: retry on 503 with Retry-After',{retry,status:200},{respond:sequence(reply(503,['retry-after: 0']),ok())});
one('policy: Retry-After too long',{retry},{respond:()=>reply(503,['retry-after: 120'])});
one('policy: HMAC sign',post({url:'__A__/signed?b=2',json:{a:1},sign:{secret:'golden-secret',header:'X-Sig'}}));
one('policy: managed trace headers',{},{trace:{v:1,samplePercent:100,
  baggage:'maxoperf.run_id=golden,maxoperf.test_id=golden',tracestate:'maxoperf=golden'}});
add('policy: cookies false',[{request:request({})},{request:request({cookies:false})},{request:request({})}],
  {respond:sequence(reply(200,['set-cookie: kept=1; Path=/']),reply(200,['set-cookie: ignored=2; Path=/']),ok())});

// ---- recorder ---------------------------------------------------------------------------------------------------
/** Splits one connection's bytes into requests. A partial request is kept until the case ends. */
function listener(port,log,respond,fill){
  return socket=>{
    let pending=Buffer.alloc(0);
    const connection={flush(){if(pending.length)log.push({port,raw:pending.toString('latin1')});pending=Buffer.alloc(0);}};
    socket.connection=connection;
    socket.on('error',()=>{});
    socket.on('data',chunk=>{
      pending=Buffer.concat([pending,chunk]);
      for(;;){
        const end=pending.indexOf('\r\n\r\n');
        if(end<0)return;
        const head=pending.toString('latin1',0,end);
        let size=end+4+Number(/\r\ncontent-length: *(\d+)/i.exec(head)?.[1]??0);
        if(/\r\ntransfer-encoding: *chunked/i.test(head)){
          const last=pending.indexOf('0\r\n\r\n',end+4);
          size=last<0?Infinity:last+5;
        }
        if(pending.length<size)return;
        const raw=pending.toString('latin1',0,size),index=log.length;
        pending=pending.subarray(size);
        log.push({port,raw});
        const answer=respond({port,path:head.split(' ')[1]},index);
        const {send,then}=Buffer.isBuffer(answer)?{send:answer}:answer;
        if(send.length)socket.write(Buffer.isBuffer(send)?fill(send):send);
        if(then==='end')socket.end();
        // A reset discards data still in flight, so let the client read the first part.
        if(then==='reset')setTimeout(()=>socket.resetAndDestroy(),send.length?200:0);
      }
    });
  };
}

async function listen(server){
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
}

async function servers(spec,certificate,work){
  const log=[],sockets=new Set(),list=[],ports={},urls={};
  const scheme=spec.tls?'https':'http';
  // Only Location headers name a server, so only they are filled in.
  const fill=bytes=>bytes.includes('__B__')?Buffer.from(bytes.toString('latin1').replaceAll('__B__',urls.b),'latin1'):bytes;
  try {
    for(const port of ['A','B']){
      const handle=listener(port,log,spec.respond??ok,fill);
      const server=spec.tls?createTlsServer(certificate,handle):createServer(handle);
      server.on(spec.tls?'secureConnection':'connection',socket=>{sockets.add(socket);socket.on('close',()=>{socket.connection?.flush();sockets.delete(socket);});});
      list.push(server);
      ports[port]=await listen(server);
      urls[port.toLowerCase()]=scheme+'://127.0.0.1:'+ports[port];
    }
    const unused=createServer();
    ports.closed=await listen(unused);
    urls.closed=scheme+'://127.0.0.1:'+ports.closed;
    unused.close();
    await once(unused,'close');
    const result=await work(urls);
    await sleep(20);
    for(const socket of sockets)socket.connection?.flush();
    // Only ports, multipart boundaries and random trace ids differ between runs.
    const clean=value=>{
      let text=JSON.stringify(value)??'null';
      for(const [name,port] of Object.entries(ports))text=text.replaceAll(':'+port,':{'+name+'}');
      return JSON.parse(text.replace(/formdata-undici-0\d+/g,'formdata-undici-{boundary}')
        .replace(/00-[0-9a-f]{32}-[0-9a-f]{16}-0([01])/g,'00-{trace}-{span}-0$1'));
    };
    const requests=log.map(({port,raw})=>[port,...raw.split('\r\n')]);
    if(spec.unordered)requests.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return {requests:clean(requests),result:clean(result)};
  } finally {
    for(const socket of sockets)socket.destroy();
    for(const server of list)server.close();
  }
}

const substitute=(value,urls)=>JSON.parse(JSON.stringify(value)
  .replaceAll('__A__',urls.a).replaceAll('__B__',urls.b).replaceAll('__CLOSED__',urls.closed));
function failure(error){
  if(!(error instanceof Error))return error;
  return {name:error.name,message:error.message,...(error.code!==undefined&&{code:error.code}),
    ...(error.status!==undefined&&{status:error.status}),...(error.cause!==undefined&&{cause:failure(error.cause)})};
}
// Saved totals: every saved row without its times and durations.
async function savedTotals(directory){
  const totals=new Map();
  for(const file of await readdir(directory)){
    if(!/^maxoperf-(kpis|errors)\..*ldjson$/.test(file))continue;
    for(const line of (await readFile(join(directory,file),'utf8')).split('\n').filter(Boolean)){
      const row=JSON.parse(line);
      const key=JSON.stringify([file.split('.')[0],...['scenario_ref','executor','label','sample_kind','step_label',
        'outcome','responseCode','responseMessage','errorType'].map(name=>row[name])]);
      totals.set(key,(totals.get(key)??0)+(row.count??row.sample_count??0));
    }
  }
  return [...totals].sort(([a],[b])=>a.localeCompare(b)).map(([key,count])=>[...JSON.parse(key),count]);
}

async function captureCase(dist,spec,certificate,work){
  const load=file=>import(pathToFileURL(join(dist,file)).href);
  const [{executeProject},{parseProject},{checkedRequest},{PluginHookRunner,pluginHookEvents},{traceSession}]=await Promise.all(
    ['journey/engine.js','journey/project.js','journey/http.js','plugin-hooks.js','journey/trace.js'].map(load));
  const file=spec.example&&join(root,'examples',spec.example);
  const source=file&&await readFile(file,'utf8');
  const directory=await mkdtemp(join(work,'run-'));
  const samples=[],events=[];
  const journey=await servers(spec,certificate,async urls=>{
    const {steps,project}=spec;
    const plan=parseProject(source?source.replaceAll('http://127.0.0.1:41417',urls.a):JSON.stringify(substitute({version:1,
      ...(typeof project==='function'?project(urls):project),
      execution:[{scenario:'golden',executor:'http',concurrency:1,iterations:1}],scenarios:{golden:{steps}}},urls)),
      file||join(directory,'project.yaml'));
    const plugins=spec.plugin&&new PluginHookRunner(new Map([['golden:log',
      {events:[...pluginHookEvents],run:({event})=>{events.push(event);}}]]));
    let run;
    try {
      const report=await executeProject(plan,{directory,signal:AbortSignal.timeout(10000),secrets:spec.secrets,env:spec.env?.(urls),
        maxResponseBytes:spec.maxResponseBytes,pluginHooks:plugins||undefined,sample:row=>{
          const {timestampMs,elapsedMs,latencyMs,wallMs,connectMs,...rest}=row;
          samples.push(rest);
        }},spec.trace&&{runId:'golden',runnerId:'golden',trace:spec.trace});
      const {directory:_,...summary}=report;
      run=summary;
    } catch(error){run={error:failure(error)};}
    if(spec.unordered)samples.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return {run,samples,totals:await savedTotals(directory),...(spec.plugin&&{events})};
  });
  if(spec.direct===false)return {requests:journey.requests,...journey.result};
  // The journey keeps only a generic message, so the same steps run again to record responses and error names.
  const direct=await servers(spec,certificate,async urls=>{
    const cookies=new Map(),results=[];
    for(const {request} of substitute(spec.steps,urls)){
      try {
        results.push(await checkedRequest(request,{cookies,signal:AbortSignal.timeout(5000),
          maxResponseBytes:spec.maxResponseBytes,...(spec.trace&&{trace:traceSession(spec.trace)})}));
      } catch(error){results.push({error:failure(error)});break;}
    }
    return results;
  });
  return {requests:journey.requests,...journey.result,responses:direct.result};
}

/** Records every case against a built `dist` directory, in a child that trusts a throwaway TLS certificate. */
export async function capture(dist){
  const work=await mkdtemp(join(tmpdir(),'http-golden-'));
  const stop=new AbortController();
  const abort=()=>stop.abort();
  process.once('SIGINT',abort).once('SIGTERM',abort);
  try {
    await promisify(execFile)('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes',
      '-days','1','-subj','/CN=golden','-addext','subjectAltName=IP:127.0.0.1','-keyout','key.pem','-out','cert.pem'],
      {cwd:work,timeout:10000,signal:stop.signal});
    const child=fork(import.meta.filename,['--child',resolve(dist),work],{timeout:90000,signal:stop.signal,
      env:{PATH:process.env.PATH,NODE_EXTRA_CA_CERTS:join(work,'cert.pem')},stdio:['ignore','ignore','inherit','ipc']});
    let result;
    child.once('message',message=>{result=message;});
    const [code,signal]=await once(child,'close');
    if(code!==0||!result)throw Error('Golden capture failed ('+(signal??code)+')');
    return result;
  } finally {
    process.off('SIGINT',abort).off('SIGTERM',abort);
    await rm(work,{recursive:true,force:true});
  }
}

if(process.argv[1]===import.meta.filename){
  const [mode,target,work]=process.argv.slice(2);
  if(mode==='--child'){
    const certificate={key:await readFile(join(work,'key.pem')),cert:await readFile(join(work,'cert.pem'))};
    const results={};
    for(const [name,spec] of Object.entries(cases))results[name]=await captureCase(target,spec,certificate,work);
    process.send(results,()=>process.exit(0));
  } else if(mode==='--write'){
    const dist=resolve(target??join(root,'dist'));
    const base=execFileSync('git',['-C',dist,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
    const results=await capture(dist);
    await writeFile(fixture,'{"base":"'+base+'","cases":{\n'+Object.entries(results)
      .map(([name,result])=>JSON.stringify(name)+':'+JSON.stringify(result)).join(',\n')+'\n}}\n');
    console.log('Recorded '+Object.keys(results).length+' cases from '+base);
  } else throw Error('Usage: node scripts/http-golden.mjs --write [DIST]');
}
