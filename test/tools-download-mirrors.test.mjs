// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {cachedPackageFile} from '../dist/tools.js';
import * as plugins from '../dist/executors/load/jmeter-plugins.js';

const bytes=Buffer.from('pinned mirror fixture\n');
const sha256=createHash('sha256').update(bytes).digest('hex');
async function hosts(t,...handlers) {
  const root=await mkdtemp(join(tmpdir(),'tools-mirrors-'));
  const calls=handlers.map(()=>0);
  const servers=await Promise.all(handlers.map(async(handler,i)=>{
    const server=createServer((req,res)=>{calls[i]++;handler(req,res);});
    server.listen(0,'127.0.0.1');await once(server,'listening');return server;
  }));
  t.after(async()=>{
    for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    await rm(root,{recursive:true,force:true});
  });
  return {root,calls,file:join(root,'pkg.jar'),urls:servers.map(s=>`http://127.0.0.1:${s.address().port}/pkg.jar`)};
}
const good=(_req,res)=>res.end(bytes);

test('a 503 host fails over to the next host',async t=>{
  const h=await hosts(t,(_req,res)=>res.writeHead(503,{'Retry-After':'0'}).end(),good);
  await cachedPackageFile(h.file,{sha256,urls:h.urls});
  assert.deepEqual(await readFile(h.file),bytes);
  assert.equal(h.calls[1],1);
});

test('the only host is asked again with growing pauses, also when it asks for no wait',{timeout:30_000},async t=>{
  const at=[];
  const h=await hosts(t,(_req,res)=>{at.push(Date.now());if(at.length<3)res.writeHead(503,{'Retry-After':'0'}).end();else good(_req,res);},good);
  await cachedPackageFile(h.file,{sha256,urls:[h.urls[0]]});
  assert.equal(at.length,3);
  assert.ok(at[1]-at[0]>=1900&&at[2]-at[1]>=3900,`pauses ${at[1]-at[0]} and ${at[2]-at[1]} ms`);
});
test('a reset connection fails over to the next host without exhausting its retries',{timeout:20_000},async t=>{
  const h=await hosts(t,(req,_res)=>req.socket.destroy(),good);
  await cachedPackageFile(h.file,{sha256,urls:h.urls,hostBudgetMs:3000});
  assert.deepEqual(await readFile(h.file),bytes);
});

test('wrong bytes are discarded and only verified bytes are cached',async t=>{
  const h=await hosts(t,(_req,res)=>res.end('wrong bytes'),good);
  await cachedPackageFile(h.file,{sha256,urls:h.urls});
  assert.deepEqual(await readFile(h.file),bytes);
  assert.deepEqual(await readdir(h.root),['pkg.jar']);
});

test('a host that accepts and never answers is abandoned after its budget, the last host is not limited',{timeout:20_000},async t=>{
  const h=await hosts(t,()=>{},good);
  const started=performance.now();
  await cachedPackageFile(h.file,{sha256,urls:h.urls,hostBudgetMs:300});
  assert.ok(performance.now()-started<10_000);
  assert.deepEqual(await readFile(h.file),bytes);
});

test('the next file skips a host that stalled before, and still reaches it when no other host works',{timeout:20_000},async t=>{
  let silent=true;
  const h=await hosts(t,(req,res)=>{if(!silent)good(req,res);},(req,res)=>silent?good(req,res):res.writeHead(404).end());
  const options={sha256,urls:h.urls,hostBudgetMs:300};
  await cachedPackageFile(h.file,options);
  await cachedPackageFile(h.file+'2',options);
  assert.deepEqual(h.calls,[1,2]);
  silent=false;
  await cachedPackageFile(h.file+'3',options);
  assert.deepEqual(h.calls,[2,3]);
  assert.deepEqual(await readFile(h.file+'3'),bytes);
  t.mock.method(Date,'now',()=>performance.timeOrigin+performance.now()+600_000);
  await cachedPackageFile(h.file+'4',options);
  assert.deepEqual(h.calls,[3,3]);
});

test('the next file skips a host that was too busy, but not a host that lacked one file',{timeout:20_000},async t=>{
  const busy=await hosts(t,(_req,res)=>res.writeHead(429,{'Retry-After':'0'}).end(),good);
  for(const file of ['a','b'])await cachedPackageFile(busy.file+file,{sha256,urls:busy.urls});
  assert.deepEqual(busy.calls,[6,2]);
  const lacking=await hosts(t,(_req,res)=>res.writeHead(404).end(),good);
  for(const file of ['a','b'])await cachedPackageFile(lacking.file+file,{sha256,urls:lacking.urls});
  assert.deepEqual(lacking.calls,[2,2]);
});

test('the caller abort still aborts instead of failing over',async t=>{
  const h=await hosts(t,()=>{},good);
  const controller=new AbortController();
  setTimeout(()=>controller.abort(),200);
  await assert.rejects(cachedPackageFile(h.file,{sha256,urls:h.urls,signal:controller.signal}),/abort/i);
  assert.equal(h.calls[1],0);
});

test('every host down reports the last failure',async t=>{
  const h=await hosts(t,(_req,res)=>res.writeHead(403).end(),(_req,res)=>res.writeHead(404).end());
  await assert.rejects(cachedPackageFile(h.file,{sha256,urls:h.urls}),/Could not download and verify package file: HTTP 404/);
});

test('downloads-disabled makes no request',async t=>{
  const h=await hosts(t,good,good);
  await assert.rejects(cachedPackageFile(h.file,{sha256,urls:h.urls,offline:true}),/offline cache/);
  assert.deepEqual(h.calls,[0,0]);
});

test('pluginUrls lists the user mirror, the official URL and the Maven Central mirror',()=>{
  const jar={file:'a.jar',sha256,url:'https://repo.maven.apache.org/maven2/g/a/1/a-1.jar'};
  assert.deepEqual(plugins.pluginUrls(jar),[jar.url,'https://maven-central.storage-download.googleapis.com/maven2/g/a/1/a-1.jar']);
  assert.deepEqual(plugins.pluginUrls(jar,'https://m.example/x'),['https://m.example/x/a-1.jar',...plugins.pluginUrls(jar)]);
  const other={...jar,url:'https://raw.githubusercontent.com/o/r/c/a.jar'};
  assert.deepEqual(plugins.pluginUrls(other),[other.url]);
});

const drip=(_req,res)=>{
  res.writeHead(200,{'Content-Length':bytes.length});
  let sent=0;const timer=setInterval(()=>{res.write(bytes.subarray(sent,sent+4));sent+=4;if(sent>=bytes.length){clearInterval(timer);res.end();}},250);
  res.on('close',()=>clearInterval(timer));
};
test('a slow host that keeps delivering bytes is not abandoned by the stall budget',{timeout:20_000},async t=>{
  const h=await hosts(t,drip,(_req,res)=>res.end('wrong bytes'));
  await cachedPackageFile(h.file,{sha256,urls:h.urls,hostBudgetMs:600,minRate:1});
  assert.deepEqual(await readFile(h.file),bytes);
  assert.equal(h.calls[1],0);
});

// Bug: Apache's archive sent 11 KB per second, so JMeter 5.5 took two hours although another host had it.
test('a host that crawls is left for the next one, but the last host may take its time',{timeout:20_000},async t=>{
  const h=await hosts(t,drip,good);
  await cachedPackageFile(h.file,{sha256,urls:h.urls,hostBudgetMs:600});
  assert.deepEqual(h.calls,[1,1]);
  const only=await hosts(t,drip);
  await cachedPackageFile(only.file,{sha256,urls:only.urls,hostBudgetMs:600});
  assert.deepEqual(await readFile(only.file),bytes);
});

test('a host that delivers some bytes and then freezes is abandoned after its stall budget',{timeout:20_000},async t=>{
  const h=await hosts(t,(_req,res)=>{res.writeHead(200,{'Content-Length':bytes.length});res.write(bytes.subarray(0,4));},good);
  const started=performance.now();
  await cachedPackageFile(h.file,{sha256,urls:h.urls,hostBudgetMs:400});
  assert.ok(performance.now()-started<10_000);
  assert.deepEqual(await readFile(h.file),bytes);
  assert.equal(h.calls[1],1);
});

test('a sole host that freezes fails after an explicit stall budget instead of hanging',{timeout:20_000},async t=>{
  const h=await hosts(t,(_req,res)=>{res.writeHead(200,{'Content-Length':bytes.length});res.write(bytes.subarray(0,4));});
  const started=performance.now();
  await assert.rejects(cachedPackageFile(h.file,{sha256,urls:[h.urls[0]],hostBudgetMs:400}),/Could not download and verify package file/);
  assert.ok(performance.now()-started<10_000);
});
