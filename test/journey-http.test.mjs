// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {expectsStatus,request} from '../dist/journey/http.js';

const context = (headers = {}) => ({headers, signal: new AbortController().signal, cookies: new Map()});

async function fixture(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return 'http://127.0.0.1:' + server.address().port;
}

test('journey sends resolved headers, JSON and query, extracts typed values and checks assertions', async t => {
  let received;
  const url = await fixture(t, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received = {headers:req.headers, url:req.url, method:req.method, body};
    res.writeHead(201, {'x-request-id':'abc'});
    res.end('{"orders":[{"id":42}]}');
  });
  const result = await request({
    url, method:'POST', params:{title:'a b'}, json:{item:7}, auth:{bearer:'token'},
    headers:{'x-team':'new','X-Remove':null},
    assert:{status:201, contains:'orders'},
    'assert-jsonpath':[{jsonpath:'$.orders[0].id', validate:true, 'expected-value':'42'}],
    extract:{orderId:{jsonpath:'$.orders[0].id'}, trace:{header:'X-Request-ID'}},
    'extract-jsonpath':{fallback:{jsonpath:'$.missing',default:'missing'}},
  }, context({'X-Team':'old','x-remove':'secret'}));
  assert.deepEqual(result.extracted, {orderId:42, trace:'abc', fallback:'missing'});
  assert.equal(received.url, '/?title=a+b');
  assert.equal(received.method, 'POST');
  assert.equal(received.body, '{"item":7}');
  assert.equal(received.headers['content-type'], 'application/json');
  assert.equal(received.headers['x-team'], 'new');
  assert.equal(received.headers['x-remove'], undefined);
  assert.equal(received.headers.authorization,'Bearer token');
  await assert.rejects(request({url, assert:{status:200}}, context()), {name:'AssertionError',status:201});
  await assert.rejects(request({url, extract:{bad:'$.absent'}},context()), /missing/i);
});

test('same-origin redirects preserve session and path restrictions, and another user sees no cookies', async t => {
  const url = await fixture(t, (req,res) => {
    if (req.url === '/login') res.writeHead(303, {location:'/orders/show','set-cookie':['sid=alice; Path=/orders', 'hidden=1; Path=/other']});
    if (req.url === '/orders/logout') res.setHeader('Set-Cookie','sid=; Max-Age=0; Path=/orders');
    res.end(req.method + ':' + (req.headers.cookie ?? ''));
  });
  const user = context();
  assert.equal((await request({url:url+'/login',method:'POST',form:{a:'b'}},user)).body, 'GET:sid=alice');
  assert.equal((await request({url:url+'/orders/show'},context())).body, 'GET:');
  assert.equal((await request({url:url+'/orders2'},user)).body, 'GET:');
  await request({url:url+'/orders/logout'},user);
  assert.equal((await request({url:url+'/orders/show'},user)).body, 'GET:');
});

test('foreign redirect cannot forward scenario or request secrets or replay a private payload', async t => {
  const received = [];
  const other = await fixture(t,(req,res) => {received.push(req.headers); res.end('ok');});
  const first = await fixture(t,(req,res) => {
    res.writeHead(Number(req.url.slice(1)), {location:other,'set-cookie':'sid=x; Path=/'});
    res.end();
  });
  const ctx = context({'X-Secret':'private',Authorization:'Bearer token'});
  const spec = {method:'POST',body:'private',headers:{Cookie:'original=x'}};
  assert.equal((await request({...spec,url:first+'/302'},ctx)).body,'ok');
  assert.equal(received[0]['x-secret'], undefined);
  assert.equal(received[0].authorization, undefined);
  assert.equal(received[0].cookie, undefined);
  await assert.rejects(request({...spec,url:first+'/307'},ctx), /cross-origin/i);
  assert.equal((await request({url:first+'/302','follow-redirects':false},ctx)).status,302);
  assert.equal(received.length,1);
});

test('reject invalid plans before dispatch, enforce cancellation and a response body deadline', async t => {
  let calls = 0;
  const url = await fixture(t, (req,res)=>{calls++; res.write('partial');});
  await assert.rejects(request({url,unknown:true},context()), /unknown/i);
  await assert.rejects(request({url, extract:{x:'$.a[?()]'}},context()), /jsonpath/i);
  await assert.rejects(request({url},{...context(),signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.equal(calls,0);
  await assert.rejects(request({url,timeout:'100ms'},context()),{name:'TimeoutError'});
  assert.equal(calls,1);
});

test('form and upload bodies use correct encoding and request-specific authentication', async t=>{
  const received = [];
  const url = await fixture(t,async (req,res)=>{
    let body='';
    for await (const chunk of req) body+=chunk;
    received.push({body,headers:req.headers});
    res.end('ok');
  });
  const ctx=context();
  await request({url,method:'POST',form:{text:'A+B', count:1},auth:{username:'a',password:'b'}},ctx);
  await request({url,method:'PUT',multipart:{note:'ok',file:{filename:'test.txt',content:'Zm9v',encoding:'base64'}}},ctx);
  assert.equal(received[0].body,'text=A%2BB&count=1');
  assert.match(received[0].headers['content-type'],/^application\/x-www-form-urlencoded/);
  assert.equal(received[0].headers.authorization,'Basic YTpi');
  assert.equal(received[1].headers.authorization,undefined);
  assert.match(received[1].headers['content-type'],/^multipart\/form-data; boundary=/);
  assert.match(received[1].body,/filename="test.txt"/);
  assert.match(received[1].body,/foo/);
});

test('reject ambiguous cases and invalid header extractors before a mutating request',async t=>{
  let calls=0;
  const url=await fixture(t,(_,res)=>{calls++; res.end('ok');});
  for (const spec of [
    {extract:{result:{header:'bad header'}}},
    {extract:{item:'$.a'},'extract-jsonpath':{item:'$.b'}},
    {followRedirects:true,'follow-redirects':false},
    {params:{q:1},query:{q:2}},
  ]) await assert.rejects(request({url,method:'DELETE',...spec},context()));
  assert.equal(calls,0);
});

test('only explicit positive status checks acknowledge HTTP error responses', async t=>{
  const url=await fixture(t,(_,res)=>{res.writeHead(404); res.end('missing');});
  for (const spec of [{status:404},{assert:{status:404}},{assert:[{subject:'http-code',contains:['404']}]}]) {
    assert.equal(expectsStatus(spec),true);
    assert.equal((await request({url,...spec},context())).status,404);
  }
  assert.equal(expectsStatus({assert:{contains:'missing'}}),false);
  assert.equal(expectsStatus({assert:{status:200,not:true}}),false);
  await assert.rejects(request({url,status:200},context()),{name:'AssertionError',status:404});
});

test('debug byte limit counts the complete response before returning content',async t=>{
  const url=await fixture(t,(_,res)=>{res.write('123');res.end('é');});
  assert.equal((await request({url},{...context(),maxResponseBytes:5})).body,'123é');
  await assert.rejects(request({url},{...context(),maxResponseBytes:4}),/byte limit/);
});

test('quoted JSONPath keys retain punctuation, escapes and array boundaries', async t => {
  let calls=0;
  const url=await fixture(t,(_,res)=>{
    calls++;
    res.end(JSON.stringify({'order.id':[{"a'b":{'key "value"':17},'x]y':false}], '':{'a\\b':'yes'}}));
  });
  const result=await request({
    url,
    'assert-jsonpath':[
      {jsonpath:"$['order.id'][0]['x]y']", 'expected-value':false},
      {jsonpath:'$["constructor"]',validate:false},
    ],
    extract:{
      item:String.raw`$["order.id"][0]['a\'b']["key \"value\""]`,
      empty:String.raw`$['']['a\\b']`,
      fallback:{jsonpath:"$['order.id'][0]['absent']",default:0},
    },
  },context());
  assert.deepEqual(result.extracted,{item:17,empty:'yes',fallback:0});
  for(const path of ["$['bad']", "$['missing']"]) {
    await assert.rejects(request({url,'assert-jsonpath':[{jsonpath:path}]},context()),/JSONPath did not match/);
  }
  for(const path of ["$['bad]", "$['a','b']", '$["a"]tail', "$['a']..b", "$['a'][*x]", String.raw`$['a\q']`, "$['a\nb']"]) {
    await assert.rejects(request({url,extract:{id:path}},context()),/JSONPath/);
  }
  assert.equal(calls,3);
});

test('catalog example runs quoted selectors through the CLI and reuses the result', async t=>{
  const {libraryRequest}=await import('../examples/api/journey/server.mjs');
  const calls=[];
  const origin=await fixture(t,(req,res)=>{calls.push(req.url);libraryRequest(req,res);});
  const cwd=await mkdtemp(join(tmpdir(),'mp-catalog-'));
  t.after(()=>rm(cwd,{force:true,recursive:true}));
  const yaml=await readFile('examples/api/journey/quoted-fields.yaml','utf8');
  await writeFile(join(cwd,'catalog.yaml'),yaml.replace('http://127.0.0.1:41417',origin));
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run','catalog.yaml','--output','results','--json'],{cwd,timeout:20000});
  assert.deepEqual(calls,['/api/catalog','/books/17']);
});

test('an array selector cannot accidentally bind an object field named zero',async t=>{
  const url=await fixture(t,(_,res)=>res.end('{"orders":{"0":{"id":"wrong"}}}'));
  const {extracted}=await request({url,extract:{
    value:{jsonpath:'$.orders[0].id',default:'missing'},literal:'$.orders["0"].id',
  }},context());
  assert.deepEqual(extracted,{value:'missing',literal:'wrong'});
});

test('Location query extraction uses the direct response and never navigates the supplied URL',async t=>{
  const hits=[];
  let location='/done?orderId=A%2B%26%3D+%25';
  const base=await fixture(t,(req,res)=>{
    hits.push(req.url);
    res.writeHead(303,{location}).end();
  });
  const spec={url:base+'/issue',status:303,extract:{order:{location:'orderId'}}};
  assert.deepEqual((await request(spec,context())).extracted,{order:'A+&= %'});
  for(const invalid of [{followRedirects:true},{'follow-redirects':true},{status:200},{status:undefined},
    {extract:{order:{location:'token'}}},{extract:{order:{location:'csrf'}}}]){
    await assert.rejects(request({...spec,...invalid},context()));
  }
  assert.deepEqual(hits,['/issue']);
  for(const bad of ['//example.test/?orderId=A','/done?orderId=A&ORDERID=B','/done?orderId=%GG',
    '/done?orderId=%FF','https://other.invalid/?orderId=A','/done?orderId=','/done?orderId=x#fragment',
    '/done?orderId=a,b','/done?orderId=x&code=%0A','/done?orderId=%7F','/done?orderId=x&bad']){
    location=bad;
    await assert.rejects(request(spec,context()),/invalid Location/);
  }
  location=base+'/accepted?orderId=final';
  assert.deepEqual((await request(spec,context())).extracted,{order:'final'});
  assert.ok(hits.every(hit=>hit==='/issue'));
});

test('typed body selectors preserve raw text and decode form values once, or fail before reuse',async t=>{
  let type,body,hits=0;
  const base=await fixture(t,(_,res)=>{
    hits++;
    res.writeHead(200,{'Content-Type':type,'X-Order-Id':'public'}).end(body);
  });
  for(const [format,media,raw] of [
    ['form','Application/X-WWW-form-urlencoded ; charset=UTF-8','ref=A%2B%26%3D+%25&sku=red'],
    ['text','text/plain; charset=UTF-8','ref=A+&= %\r\nsku=red\n'],
  ]){
    type=media;
    body=raw;
    const spec={url:base,extract:{id:{[format]:'ref'},part:{[format]:'sku'},order:{header:'X-Order-Id'}}};
    assert.deepEqual((await request(spec,context())).extracted,{id:'A+&= %',part:'red',order:'public'});
    type='application/json';
    await assert.rejects(request(spec,context()),/unexpected content type/);
    type=media;
    body+=format==='form'?'&SKU=x':'SKU=x';
    await assert.rejects(request(spec,context()),/missing or invalid/);
    const before=hits;
    for(const invalid of [{item:{[format]:'apiKey'}},{a:{form:'ref'},b:{text:'sku'}},{a:'$.ref',b:{[format]:'ref'}}]){
      await assert.rejects(request({url:base,extract:invalid},context()));
    }
    assert.equal(hits,before);
  }
});

test('JSONPath projects typed values in document order without expanding literal keys or matched arrays',async t=>{
  const data={'order.list':[{rows:[{id:0},{},{id:false},{id:null}]},{rows:[{id:[2,3]},{id:0}]}],
    '*':'literal','[*]':'also literal',object:{0:'wrong'}};
  const url=await fixture(t,(_,res)=>res.end(JSON.stringify(data)));
  const path='$["order.list"][*].rows[*].id', values=[0,false,null,[2,3],0];
  const {extracted}=await request({url,
    'assert-jsonpath':[{jsonpath:path,'expected-value':values},{jsonpath:'$.object[*]',validate:false}],
    extract:{values:path,literal:'$["*"]',other:'$["[*]"]',fallback:{jsonpath:'$.object[*]',default:[]},
      single:'$["order.list"][*].rows[3].id',missing:{jsonpath:'$["order.list"][*].constructor',default:false}},
  },context());
  assert.deepEqual(extracted,{values,literal:'literal',other:'also literal',fallback:[],single:[null],missing:false});
  await assert.rejects(request({url,'assert-jsonpath':[{jsonpath:path,'expected-value':[0]}]},context()),/JSONPath did not match/);
  await assert.rejects(request({url,'assert-jsonpath':[{jsonpath:'$["order.list"][*].rows[2].id','expected-value':'false'}]},context()),/JSONPath did not match/);
  await assert.rejects(request({url,extract:{bad:'$.object[*]'}},context()),/missing extraction/);
});

test('projections bound response bytes and total expansion, fail closed and keep private data out of errors and evidence',async t=>{
  let body='[]',calls=0;
  const url=await fixture(t,(_,res)=>{calls++;res.writeHead(200,{'Content-Type':'application/json'}).end(body);});
  const evidence=[],ctx={...context(),onFailure:item=>evidence.push(item)};
  const read=(path,more={})=>request({url,method:'POST',extract:{result:{jsonpath:path,default:[]},...more}},ctx);
  for(const path of ['$[*]..id','$[*][?(@.private)]','$[*]'+'.a'.repeat(32)])
    await assert.rejects(read(path),/JSONPath/);
  await assert.rejects(read('$[*]',{'shared.ids':'$[*]'}),/Invalid HTTP request/);
  await assert.rejects(read('$[*]',Object.fromEntries(Array.from({length:16},(_,i)=>['id'+i,'$[*]']))),/16 JSONPath/);
  assert.equal(calls,0);
  assert.deepEqual((await read('$[*]')).extracted.result,[]);
  body=JSON.stringify(Array(4096).fill('private-item'));
  assert.equal((await read('$[*]')).extracted.result.length,4096);
  await assert.rejects(request({url,'assert-jsonpath':[{jsonpath:'$[*]'}],extract:{again:'$[*]'}},ctx),/JSONPath.*4096/);
  body='[{"id":"private-item","id":0}]';
  await assert.rejects(read('$[*].id'),/JSON/);
  body='["private-item'+'é'.repeat(524288)+'"]';
  await assert.rejects(read('$[*]'),/byte limit/);
  assert.equal(evidence.length,2);
  assert.doesNotMatch(JSON.stringify(evidence),/private-item/);
});

test('SDK and frozen CLI keep projected arrays per user and restore defaults on reset',async t=>{
  const {compileJourney,runJourney}=await import('@maxoperf/miniperf');
  const {stringify}=await import('yaml');
  let missing=false;
  const seen=[];
  const base=await fixture(t,(req,res)=>{
    const [,action,user]=req.url.split('/');
    if(action==='list')return res.end(JSON.stringify(missing?[{other:'private-secret'}]:[{id:'private-'+user},{id:'other-'+user}]));
    seen.push(req.url);
    res.end('ok');
  });
  const cwd=await mkdtemp(join(tmpdir(),'mp-projection-'));
  t.after(()=>rm(cwd,{force:true,recursive:true}));
  const file=join(cwd,'shop.yaml');
  const project={variables:{ids:['initial']},variablesLifetime:'virtualUser',
    execution:[{scenario:'shop',executor:'http',concurrency:2,iterations:2}],
    scenarios:{shop:{steps:[
      {request:{url:base+'/before/${user.id}/${ids.0}'}},
      {resetVariables:['ids']},
      {request:{url:base+'/reset/${user.id}/${ids.0}'}},
      {request:{url:base+'/list/${user.id}',extractJsonpath:{ids:'$[*].id'}}},
      {request:{url:base+'/after/${user.id}/${ids.1}'}},
    ]}}};
  const expected=[1,2].flatMap(id=>['/before/'+id+'/initial','/before/'+id+'/private-'+id,
    ...Array(2).fill(['/reset/'+id+'/initial','/after/'+id+'/other-'+id]).flat()]).sort();
  await writeFile(file,stringify(project));
  const result=await runJourney(file,{directory:join(cwd,'sdk'),signal:t.signal});
  assert.equal(result.completed,4);
  assert.deepEqual(seen.sort(),expected);
  seen.length=0;
  await writeFile(file,stringify(project).replace('extractJsonpath:','extract-jsonpath:'));
  await compileJourney(file,{signal:t.signal,live:true});
  assert.deepEqual(seen,['/before/1/initial','/reset/1/initial','/after/1/other-1']);
  seen.length=0;
  const manifestPath=join(cwd,'assignment.json');
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'http',executionIndex:0,
    scenarioId:'scn-0000000000',scenarioRef:'shop',artifactStem:'00-scn-0000000000'}]}));
  await runJourney(file,{directory:join(cwd,'worker'),signal:t.signal,frozen:true,
    assignment:{runId:'run-1',runnerId:'worker-1',manifestPath}});
  assert.deepEqual(seen.sort(),expected);
  seen.length=0;
  const cli=()=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run',file,'--frozen','--output','results','--json'],{cwd,timeout:20000});
  const {stdout,stderr}=await cli();
  assert.equal(JSON.parse(stdout).completed,4);
  assert.doesNotMatch(stdout+stderr,/private-/);
  assert.deepEqual(seen.sort(),expected);
  seen.length=0;
  missing=true;
  await assert.rejects(cli(),error=>{
    assert.equal(error.code,1);
    assert.match(error.stdout+error.stderr,/missing extraction for ids/);
    assert.doesNotMatch(error.stdout+error.stderr,/private-/);
    return true;
  });
  assert.ok(seen.length>0&&seen.every(url=>!url.startsWith('/after/')));
});

test('an ordinary run bounds one response body even without a configured limit', async t => {
  const chunk = Buffer.alloc(1024 * 1024, 97);
  const url = await fixture(t, (req, res) => {
    res.writeHead(200);
    let left = 70;
    const send = () => { while (left > 0) { left--; if (!res.write(chunk)) return res.once('drain', send); } res.end(); };
    send();
  });
  await assert.rejects(request({url}, context()), /byte limit/);
});

test('JSONPath failures identify the assertion index without exposing path or values',async t=>{
  const url=await fixture(t,(_req,res)=>res.end('{"public":1,"secret-field":"secret-body"}'));
  const checks=[{jsonpath:'$.public','expected-value':1},{jsonpath:'$["secret-field"]','expected-value':'secret-expected'}];
  await assert.rejects(request({url,'assert-jsonpath':checks},context()),error=>{
    assert.match(error.message,/JSONPath did not match.*assert-jsonpath\[1\]/);
    for(const secret of ['secret-field','secret-body','secret-expected']) assert.ok(!error.message.includes(secret));
    return true;
  });
  await request({url,'assert-jsonpath':[{jsonpath:'$.public','expected-value':1}]},context());
});
