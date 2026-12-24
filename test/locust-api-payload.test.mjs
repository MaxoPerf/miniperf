// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {locustApiExport} from '../dist/executors/load/locust-api-export.js';
import {runNativeApi} from '../dist/journey/api-native-run.js';

const native={skip:!process.env.MINIPERF_LOCUST_PATH && 'Requires native Locust',timeout:45000};
const text='Crème 🦉 "paperback" & + / %s\nA second line';
const book={name:'Lune 🦉',editions:[2,3],available:true};
const marker='public-client-701';
const instruction='Check the order was accepted';

test('Locust exports request data separately from Python and omits absent headers and bodies',()=>{
  const base={url:'https://example.test/books',status:200,assertions:[]};
  const steps=[
    {...base,id:'read',method:'GET'},
    {...base,id:'create',method:'POST',headers:{'X-Client':marker},body:text,
      assertions:[{id:'review',instruction}]},
    {...base,id:'delete',method:'DELETE',body:''},
  ];
  const plan={scenario:'catalog',users:1,iterations:1,steps};
  const plain=locustApiExport({...plan,steps:[steps[0]]},1000);
  assert.doesNotMatch(plain['locustfile.py'],/step\.get\("headers"\)|step\["body"\]/);
  const files=locustApiExport(plan,1000);
  assert.deepEqual(locustApiExport(plan,1000),files);
  const [read,create,remove]=JSON.parse(files['requests.json']).steps;
  assert.ok(!('headers' in read)&&!('body' in read));
  assert.deepEqual(create.headers,{'x-client':marker,'content-type':'text/plain;charset=UTF-8'});
  assert.deepEqual(steps[1].headers,{'X-Client':marker});
  assert.equal(create.body,text);
  assert.equal(remove.body,'');
  assert.deepEqual(remove.headers,{'content-type':'text/plain;charset=UTF-8'});
  for(const [name,source] of Object.entries(files)){
    assert.ok(!source.includes(instruction));
    if(name.endsWith('.py'))assert.ok(!source.includes(marker)&&!source.includes('Crème'));
  }
});

test('direct Locust plans reject private or interpolated payloads before writing files',()=>{
  const base={id:'write',method:'POST',url:'https://example.test/books',status:200,assertions:[]};
  for(const payload of [
    {headers:{Authorization:'Bearer private-value'}},
    {headers:{'X-Book':'prefix\r\nX-Private: private-value'}},
    {headers:{'X-Book':'${env.FOO}'}},
    {body:'${secret.BOOK}'},{body:'#{book}'},{method:'GET',body:text},
  ])assert.throws(()=>locustApiExport({scenario:'books',users:1,iterations:1,steps:[{...base,...payload}]},1000),
    error=>!error.message.includes('private-value'));
});

async function fixture(t){
  const traffic=[];
  const server=createServer(async (req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const body=Buffer.concat(chunks);
    const {pathname,searchParams}=new URL(req.url,'http://127.0.0.1');
    traffic.push({method:req.method,pathname,body,headers:req.headers,order:searchParams.get('order')});
    res.writeHead(200,{'Content-Type':'application/json','Set-Cookie':'account=private-cookie; Path=/'});
    if(pathname==='/echo')return res.end('{"result":"private-cookie"}');
    res.end(pathname==='/orders'?'{"accepted":true,"id":"A+B 🦉"}':'{}');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const run=(steps,options={})=>runNativeApi(JSON.stringify({
    version:1,
    execution:[{scenario:'books',executor:'http'}],
    scenarios:{books:{headers:{'X-Client':marker},steps}},
  }),'locust',{signal:t.signal,timeoutMs:20000,allowGenerated:true,...options});
  return {run,base,traffic};
}

test('Locust sends exact UTF-8 bytes and resolved headers for each method without leaking overrides',native,async t=>{
  const {run,base,traffic}=await fixture(t);
  const result=await run([
    {request:{url:base+'/create',method:'POST',status:200,json:book}},
    {request:{url:base+'/edit',method:'PUT',status:200,headers:{'x-client':'override'},body:text}},
    {request:{url:base+'/remove',method:'DELETE',status:200,headers:{'Content-Type':'text/markdown'},body:text}},
    {request:{url:base+'/find',status:200}},
  ]);
  assert.equal(result.ok,true);
  assert.deepEqual(result.observed,{requests:4,failed:0});
  assert.deepEqual(traffic.map(r=>[r.method,r.pathname,r.headers['x-client'],r.headers['content-type']]),[
    ['POST','/create',marker,'application/json'],
    ['PUT','/edit','override','text/plain;charset=UTF-8'],
    ['DELETE','/remove',marker,'text/markdown'],
    ['GET','/find',marker,undefined],
  ]);
  assert.deepEqual(traffic.map(r=>r.body),[Buffer.from(JSON.stringify(book)),Buffer.from(text),Buffer.from(text),Buffer.alloc(0)]);
  for(const {body,headers} of traffic.slice(0,3))assert.equal(Number(headers['content-length']),body.length);
});

test('payload works alongside extraction and runtime evaluation with only response evidence',native,async t=>{
  const {run,base,traffic}=await fixture(t);
  const decisions=[];
  const result=await run([
    {request:{url:base+'/orders',method:'POST',json:book,status:200,extract:{order:'$.id'}}},
    {ai:{mode:'runtime',action:'assert',instruction}},
    {request:{url:base+'/receipt',method:'PUT',body:text,status:200,query:{order:'${order}'}}},
  ],{runtime:{allowRuntime:true,maxCalls:1,provider:{async decideApi(prompt,evidence){
    decisions.push({prompt,evidence});
    return {schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:'pass'};
  }}}});
  assert.equal(result.ok,true);
  assert.deepEqual(result.runtime,{passed:1,failed:0,errors:0});
  assert.deepEqual(result.observed,{requests:2,failed:0});
  assert.equal(traffic[1].order,'A+B 🦉');
  assert.equal(traffic[1].headers.cookie,'account=private-cookie');
  assert.deepEqual(traffic.map(r=>r.body),[Buffer.from(JSON.stringify(book)),Buffer.from(text)]);
  assert.equal(decisions.length,1);
  assert.equal(decisions[0].prompt,instruction);
  assert.deepEqual(JSON.parse(decisions[0].evidence.response.body),{accepted:true,id:'A+B 🦉'});
  assert.doesNotMatch(JSON.stringify({decisions,result}),/public-client-701|private-cookie|Crème|Lune|X-Client/i);
});

test('a credential echoed by the target fails before any provider sees its value',native,async t=>{
  const {run,base,traffic}=await fixture(t);
  const decisions=[];
  const result=await run([
    {request:{url:base+'/echo',method:'POST',body:text,status:200}},
    {ai:{mode:'runtime',action:'assert',instruction}},
    {request:{url:base+'/never',status:200}},
  ],{runtime:{allowRuntime:true,maxCalls:1,provider:{async decideApi(prompt,evidence){
    decisions.push({prompt,evidence});
    return {schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:'pass'};
  }}}});
  assert.equal(result.ok,false);
  assert.deepEqual(result.observed,{requests:1,failed:1});
  assert.deepEqual(decisions,[]);
  assert.deepEqual(traffic.map(r=>r.pathname),['/echo']);
  assert.doesNotMatch(JSON.stringify(result),/private-cookie|Crème|public-client-701/);
});
