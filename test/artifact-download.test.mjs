// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {cachedPackageFile,DownloadHttpError,downloadRetryDelay,installTool} from '../dist/tools.js';
import {stageJmeterPlugins} from '../dist/executors/load/jmeter-plugins.js';

const bytes=Buffer.from('pinned dependency fixture\n');
const sha256=createHash('sha256').update(bytes).digest('hex');
async function fixture(t,respond) {
  const root=await mkdtemp(join(tmpdir(),'artifact-get-'));
  const calls=[];
  const server=createServer((req,res)=>{
    calls.push({path:req.url,method:req.method,time:performance.now()});
    respond(req,res,calls.length);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  });
  return {root,calls,file:join(root,'artifact'),base:'http://127.0.0.1:'+server.address().port};
}

test('concurrent plugin staging repairs a corrupt cache through a rate-limited mirror and interrupted body',async t=>{
  const {root,base,calls}=await fixture(t,(_req,res,n)=>{
    if(n===1){res.writeHead(429,{'Retry-After':'1'}).end();return;}
    if(n===2){res.writeHead(200,{'Content-Length':bytes.length});res.write(bytes.subarray(0,4));setTimeout(()=>res.destroy(),40);return;}
    res.end(bytes);
  });
  const plugin={file:'dependency.jar',sha256,url:base+'/canonical/dependency.jar'};
  const settings={mirror:base+'/mirror','cache-dir':root};
  const source=join(root,'jmeter-plugins',sha256,plugin.file);
  const stage=(name,opts)=>stageJmeterPlugins([plugin],join(root,name),undefined,opts,{},new AbortController().signal);
  await assert.rejects(stage('cold-offline',{...settings,'downloads-disabled':true}),/offline/);
  await assert.rejects(stat(dirname(source)),{code:'ENOENT'});
  await mkdir(dirname(source),{recursive:true});
  await writeFile(source,'corrupt');
  await assert.rejects(stage('corrupt-offline',{...settings,'downloads-disabled':true}),/offline/);
  assert.equal(calls.length,0);
  await Promise.all(['one','two'].map(name=>stage(name,settings)));
  assert.deepEqual(calls.map(c=>[c.method,c.path]),Array(3).fill(['GET','/mirror/dependency.jar']));
  assert.ok(calls[1].time-calls[0].time>=950);
  for(const name of ['one','two'])assert.deepEqual(await readFile(join(root,name,plugin.file)),bytes);
  assert.deepEqual(await readFile(source),bytes);
  assert.deepEqual(await readdir(dirname(source)),[plugin.file]);
  if(process.platform!=='win32')assert.equal((await stat(source)).mode & 0o077,0);
  await stage('warm-offline',{...settings,'downloads-disabled':true});
  assert.equal(calls.length,3);
});

test('exhausted transient retries fall through to the next URL; permanent HTTP and digest failures get one GET per URL',async t=>{
  const {file,base,calls}=await fixture(t,(req,res)=>{
    if(req.url==='/busy')return res.writeHead(503,{'Retry-After':'0'}).end();
    if(req.url==='/forbidden')return res.writeHead(403).end();
    if(req.url==='/unsupported')return res.writeHead(501).end();
    res.end(req.url==='/bad-digest'?'wrong bytes':bytes);
  });
  const paths=['/busy','/forbidden','/unsupported','/bad-digest','/good'];
  await cachedPackageFile(file,{sha256,urls:paths.map(path=>base+path)});
  assert.deepEqual(calls.map(c=>c.path),[...Array(6).fill('/busy'),...paths.slice(1)]);
  assert.deepEqual(await readFile(file),bytes);
});

test('abort interrupts Retry-After, clears the lock and keeps the repairable previous file',async t=>{
  const controller=new AbortController();
  const arrived=Promise.withResolvers();
  const {root,file,base,calls}=await fixture(t,(_req,res,n)=>{
    if(n===1){res.writeHead(429,{'Retry-After':'86400'}).end();arrived.resolve();}else res.end(bytes);
  });
  await writeFile(file,'previous data');
  const acquisition=cachedPackageFile(file,{sha256,urls:[base+'/first',base+'/second'],signal:controller.signal});
  await arrived.promise;
  await delay(80);
  const start=performance.now();controller.abort();
  await assert.rejects(acquisition,/abort/i);
  assert.ok(performance.now()-start<2000);
  assert.deepEqual(calls.map(c=>c.path),['/first']);
  assert.deepEqual(await readdir(root),['artifact']);
  assert.equal(await readFile(file,'utf8'),'previous data');
  assert.equal(await cachedPackageFile(file,{sha256,urls:[base+'/first']}),file);
  assert.deepEqual(await readFile(file),bytes);
});

test('an HTTP-date Retry-After is waited out, and explicit zero retries still takes one attempt', {timeout:14000},async t=>{
  const {root,file,base,calls}=await fixture(t,(_req,res,n)=>{
    if(n===2)return res.end(bytes);
    res.writeHead(503,{'Retry-After':new Date(Date.now()+6000).toUTCString()}).end();
  });
  await cachedPackageFile(file,{sha256,urls:[base+'/first']});
  assert.ok(calls[1].time-calls[0].time>=4500);
  const tool={name:'fixture',version:'1',sha256,urls:[base+'/tool'],cacheDir:root,versionArgs:['--version'],expectedVersion:'1',retries:0};
  await assert.rejects(installTool(tool),/HTTP 503/);
  assert.deepEqual(calls.map(c=>c.path),['/first','/first','/tool']);
});

test('without Retry-After HTTP 429/503 back off 2 s doubling to a 30 s cap; Retry-After stays bounded; permanent statuses never retry',()=>{
  assert.deepEqual([0,1,2,3,4,5].map(n=>downloadRetryDelay(new DownloadHttpError(429,null),n)),[2000,4000,8000,16000,30000,30000]);
  assert.equal(downloadRetryDelay(new DownloadHttpError(503,'1'),0),1000);
  assert.equal(downloadRetryDelay(new DownloadHttpError(429,'20'),0),20000);
  assert.equal(downloadRetryDelay(new DownloadHttpError(429,'3600'),0),30000);
  assert.equal(downloadRetryDelay(new DownloadHttpError(503,new Date(Date.now()+3600000).toUTCString()),0),30000);
  assert.equal(downloadRetryDelay(new DownloadHttpError(404,null),0),undefined);
  assert.equal(downloadRetryDelay(new Error('plain'),0),undefined);
});

test('a download that is cut off is repeated, whether or not the server named its length',async t=>{
  for(const [name,head] of [['length',{'Content-Length':String(bytes.length),Connection:'close'}],['chunks',{Connection:'close'}]]){
    const {file,base,calls}=await fixture(t,(_req,res,n)=>{
      if(n>1){res.end(bytes);return;}
      res.writeHead(200,head);res.write(bytes.subarray(0,4),()=>res.socket.end());
    });
    assert.equal(await cachedPackageFile(file,{sha256,urls:[base+'/file']}),file,name);
    assert.deepEqual(await readFile(file),bytes);assert.equal(calls.length,2,name);
  }
});
