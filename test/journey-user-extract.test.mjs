// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {request} from '../dist/journey/http.js';

const cli=new URL('../dist/cli.js',import.meta.url).pathname;
const context=()=>({headers:{},signal:new AbortController().signal,cookies:new Map()});

async function serve(t){
  const seen=[];
  const server=createServer((req,res)=>{
    seen.push(req.headers['x-cart']??null);
    res.setHeader('content-type','application/json');
    res.end('{"id":17,"token":"tok-sensitive-42"}');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {seen,url:'http://127.0.0.1:'+server.address().port};
}

test('extract writes an explicit user.* destination and rejects other dotted names',async t=>{
  const {url}=await serve(t);
  const {extracted}=await request({url,extract:{'user.cart':'$.id'},'extract-regexp':{'user.re':'"id":(\\d+)'}},context());
  assert.equal(extracted['user.cart'],17);
  assert.equal(extracted['user.re'],'17');
  for(const name of ['shared.cart','a.b','user.a.b','user.','iteration.x'])
    await assert.rejects(request({url,extract:{[name]:'$.id'}},context()),{message:/Invalid HTTP request/},name);
});

test('user.* extraction survives a variable reset and a new iteration, and a fresh user starts empty',async t=>{
  const {url,seen}=await serve(t);
  const root=await mkdtemp(join(tmpdir(),'user-extract-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'p.yaml');
  await writeFile(file,stringify({version:1,config:{origin:url},variables:{bookId:0},
    execution:[{scenario:'s',concurrency:1,iterations:2}],
    scenarios:{s:{steps:[
      {if:'${iteration.id} == 1',then:[{request:{url,extract:{'user.cart':'$.id',bookId:'$.id'}}}],
        else:[{request:{url,headers:{'x-cart':'${user.cart}'}}}]},
      {resetVariables:['bookId']},
      {if:'${iteration.id} == 1',then:[{request:{url,headers:{'x-cart':'${user.cart}'}}}],else:[]},
    ]}}}));
  const run=promisify(execFile);
  const out=await run(process.execPath,[cli,'run',file,'--json'],{timeout:60000}).catch(e=>e);
  assert.equal(out.code,undefined,String(out.stderr));
  // Iteration 1 extracts, then reads after resetVariables. Iteration 2 reads without extracting again.
  assert.deepEqual(seen,[null,'17','17']);
});

test('sensitive extraction through a user.* destination is redacted in output',async t=>{
  const {url}=await serve(t);
  const root=await mkdtemp(join(tmpdir(),'user-extract-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'p.yaml');
  await writeFile(file,stringify({version:1,config:{origin:url},execution:[{scenario:'s',concurrency:1,iterations:1}],
    scenarios:{s:{steps:[
      {request:{url,extract:{'user.tok':{jsonpath:'$.token',sensitive:true}}}},
      {request:{url,headers:{'x-cart':'${user.tok}'}}},
    ]}}}));
  const out=await promisify(execFile)(process.execPath,[cli,'run',file,'--json'],{timeout:60000}).catch(e=>e);
  assert.equal(out.code,undefined,String(out.stderr));
  assert.doesNotMatch(String(out.stdout)+String(out.stderr),/tok-sensitive-42/);
});
