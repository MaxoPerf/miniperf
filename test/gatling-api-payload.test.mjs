// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {stringify} from 'yaml';
import {gatlingApiExport} from '../dist/executors/load/gatling-api-export.js';
import {runNativeApi} from '../dist/journey/api-native-run.js';

function exported(extra) {
  const step={id:'create',method:'POST',url:'https://example.org/books',status:201,assertions:[]};
  Object.defineProperties(step,Object.getOwnPropertyDescriptors(extra));
  return gatlingApiExport({scenario:'shop',users:1,iterations:1,steps:[step]},5000);
}

test('standalone Gatling protects payload logs and keeps a bodyless request bodyless',()=>{
  const plain=exported({});
  assert.deepEqual(Object.keys(plain),['MiniPerfSimulation.java']);
  assert.doesNotMatch(plain['MiniPerfSimulation.java'],/ByteArrayBody/);
  const files=exported({headers:{'X-Client':'shop'}});
  assert.match(files['logback.xml'],/level="OFF"/);
  assert.match(files['MiniPerfSimulation.java'],/-Dlogback.configurationFile=logback.xml/);
  assert.match(files['MiniPerfSimulation.java'],/"x-client", "shop".*null/);
  let invoked=false;
  assert.throws(()=>exported({get headers(){invoked=true;return {};}}));
  assert.equal(invoked,false);
  for(const payload of [{body:'#{iteration}'},{body:'${iteration}'},{headers:{'X-Client':'bad\r\nvalue'}}]){
    assert.throws(()=>exported(payload));
  }
});

test('native Gatling preserves literal UTF-8 bytes and scoped headers through correlation and live assertions',
  {skip:!process.env.MINIPERF_GATLING_PROJECT&&'Requires the Gatling 3.13 offline project',timeout:120000},async t=>{
  const seen=[],evidence=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const target=new URL(req.url,'http://localhost');
    seen.push([req.method,target.pathname,target.searchParams.get('book'),req.headers['x-client'],
      req.headers['content-type'],Buffer.concat(chunks).toString('utf8')]);
    res.writeHead(req.method==='POST'?201:200,{'Content-Type':'application/json'});
    res.end('{"catalog":{"title":"Books","id":"a+b&c"}}');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const create=JSON.stringify({name:'Café 📚',source:'request-marker \\u0022'});
  const update='棚\n\t"Updated"';
  const yaml=stringify({
    version:1,execution:[{executor:'http',scenario:'shop',concurrency:1,iterations:1}],
    scenarios:{shop:{headers:{'X-Client':'catalog'},steps:[
      {request:{url:base+'/create',method:'POST',status:201,headers:{'x-client':'header-marker','Content-Type':'application/json'},
        body:create,extract:{bookId:'$.catalog.id'}}},
      {id:'inspect',mode:'runtime',ai:'Does the catalog contain Books?'},
      {request:{url:base+'/edit',method:'PUT',status:200,headers:{'Content-Type':'text/plain'},body:update,query:{book:'${bookId}'}}},
      {request:{url:base+'/remove',method:'DELETE',status:200,body:'確認'}},
      {request:{url:base+'/list',status:200}},
    ]}},
  });
  const result=await runNativeApi(yaml,'gatling',{
    signal:t.signal,allowGenerated:true,timeoutMs:100000,
    runtime:{allowRuntime:true,maxCalls:1,provider:{async decideApi(instruction,observation){
      evidence.push([instruction,observation]);
      return {schemaVersion:2,kind:'assertion',observationId:observation.observationId,outcome:'pass'};
    }}},
  });
  assert.equal(result.ok,true);
  assert.deepEqual(result.observed,{requests:4,failed:0});
  assert.deepEqual(seen,[
    ['POST','/create',null,'header-marker','application/json',create],
    ['PUT','/edit','a+b&c','catalog','text/plain',update],
    ['DELETE','/remove',null,'catalog','text/plain;charset=UTF-8','確認'],
    ['GET','/list',null,'catalog',undefined,''],
  ]);
  assert.equal(evidence.length,1);
  assert.equal(evidence[0][1].response.status,201);
  assert.doesNotMatch(JSON.stringify(evidence),/header-marker|request-marker/);
});

test('payload-only Gatling launch needs no runtime or correlation grant',
  {skip:!process.env.MINIPERF_GATLING_PROJECT&&'Requires the Gatling 3.13 offline project',timeout:120000},async t=>{
  let bytes;
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    bytes=Buffer.concat(chunks);
    res.writeHead(201).end();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const body='a'.repeat(7999)+'📚'+'b'.repeat(9000);
  const yaml=stringify({
    version:1,execution:[{executor:'http',scenario:'shop',concurrency:1,iterations:1}],
    scenarios:{shop:{steps:[{request:{
      url:'http://127.0.0.1:'+server.address().port+'/create',method:'POST',status:201,body,
    }}]}},
  });
  const result=await runNativeApi(yaml,'gatling',{signal:t.signal,allowGenerated:true,timeoutMs:100000});
  assert.equal(result.ok,true);
  assert.deepEqual(result.observed,{requests:1,failed:0});
  assert.deepEqual(result.summary.files,['MiniPerfSimulation.java','logback.xml']);
  assert.ok(bytes?.equals(Buffer.from(body)));
});
