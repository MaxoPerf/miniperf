// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {checkContent} from '../dist/journey/bundle.js';
import {expandHeaders} from '../dist/journey/tool-external.js';
import {collectCredentials,createTools} from '../dist/journey/tools.js';

const secret='abc12345-distinct',name='TOOL_HEADER_TEST_TOKEN';
const withToken=(t,value)=>{
  const before=process.env[name];
  if(value===undefined)delete process.env[name];else process.env[name]=value;
  t.after(()=>{if(before===undefined)delete process.env[name];else process.env[name]=before;});
};
async function stock(t) {
  const seen=[];
  const server=createServer((req,res)=>{
    seen.push(req.headers.authorization);
    req.resume();
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({schemaVersion:1,result:{count:5}}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  return {seen,address:'http://127.0.0.1:'+server.address().port+'/stock'};
}

test('expandHeaders replaces references, keeps surrounding text and refuses unset names without a value',t=>{
  withToken(t,secret);
  assert.deepEqual(expandHeaders({Authorization:'Bearer ${env.'+name+'}',Other:'${env.'+name+'}-${env.'+name+'}',Plain:'x'}),
    {Authorization:'Bearer '+secret,Other:secret+'-'+secret,Plain:'x'});
  assert.equal(expandHeaders(undefined),undefined);
  process.env[name]='';
  for(const unset of [name,'TOOL_HEADER_TEST_MISSING']) {
    const text='Bearer ${env.'+unset+'}';
    assert.throws(()=>expandHeaders({Authorization:text}),e=>e.message==='Tool header Authorization refers to ${env.'+unset+'}, which is not set.');
    assert.deepEqual(expandHeaders({Authorization:text},true),{Authorization:text});
  }
});

test('collectCredentials masks the expanded value of a header and the bare token',t=>{
  withToken(t,secret);
  const secrets=new Set();
  collectCredentials(secrets,{Authorization:'Bearer ${env.'+name+'}'});
  assert.ok(secrets.has('Bearer '+secret)&&secrets.has(secret));
});

test('an HTTP tool sends the value of the variable and a missing variable sends nothing',async t=>{
  const {seen,address}=await stock(t);
  const config={http:address,headers:{Authorization:'Bearer ${env.'+name+'}'}};
  const receipts=[];
  const call=()=>{
    const registry=createTools({tools:{stock:config}},process.cwd(),new AbortController().signal,{},receipt=>{receipts.push(JSON.stringify(receipt));});
    t.after(()=>registry.close());
    return registry.call('stock.count',{sku:'1'},{});
  };
  withToken(t,secret);
  assert.deepEqual(await call(),{count:5});
  assert.deepEqual(seen,['Bearer '+secret]);
  withToken(t,undefined);
  await assert.rejects(call(),e=>e.message==='Tool stock.count Tool header Authorization refers to ${env.'+name+'}, which is not set.'&&!e.message.includes(secret));
  assert.equal(seen.length,1);
  assert.ok(receipts.every(text=>!text.includes(secret)));
});

test('a tool header written as a reference passes the pin check and a literal credential does not',()=>{
  const file=value=>'tools:\n  stock:\n    http: https://tools.example.test/stock\n    headers:\n      Authorization: '+value+'\n';
  checkContent(file('Bearer ${env.STOCK_TOKEN}'),'miniperf.yaml');
  assert.throws(()=>checkContent(file('Bearer abc12345'),'miniperf.yaml'));
});

test('a journey that calls an HTTP tool sends the value and leaves it out of every result file',{timeout:120000},async t=>{
  const {seen,address}=await stock(t);
  const cwd=await mkdtemp(join(tmpdir(),'tool-header-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await writeFile(join(cwd,'miniperf.yaml'),stringify({tools:{stock:{http:address,headers:{Authorization:'Bearer ${env.'+name+'}'}}},
    scenarios:{shop:{steps:[{call:'stock.count',with:{sku:'1'},save:'stock'},{request:{url:address.replace('/stock','/other')}}]}}}));
  const env={...process.env,HOME:cwd,[name]:secret};
  const {stdout,stderr}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run','--trust-tools','--json','--output','out'],{cwd,env,timeout:60000});
  assert.equal(seen[0],'Bearer '+secret);
  const files=await readdir(join(cwd,'out'),{recursive:true,withFileTypes:true});
  const text=[stdout,stderr,...await Promise.all(files.filter(file=>file.isFile()).map(file=>readFile(join(file.parentPath,file.name),'utf8')))].join('\n');
  assert.ok(!text.includes(secret));
});

test('the value of a variable is a secret in a header of any name',t=>{
  withToken(t,secret);
  const secrets=new Set();
  collectCredentials(secrets,{'X-Custom':'id ${env.'+name+'}',Plain:'visible'});
  assert.deepEqual([...secrets].sort(),[secret,'id '+secret].sort());
});
