// tier: e2e
import {libraryRequest} from '../examples/api/journey/server.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {admitFreeRuntime,freeOrigin} from '../dist/journey/free-runtime.js';

const project={plans:[{steps:[{if:'ready',then:[{repeat:2,steps:[
  {ai:{action:'type',instruction:'Enter email',input:'private-input',directives:['Use the form']}}
]}],else:[{ai:{action:'assert',instruction:'Verify'}}]}]}]};
const sha=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const allowance={remaining:30,freeRemaining:9,resetAt:'2027-01-02T00:00:00.000Z'};
const token='a'.repeat(43);
async function setup(t,respond){
  const calls=[];
  const server=createServer(async(req,res)=>{
    let data='';
    for await(const part of req)data+=part;
    const body=JSON.parse(data);
    calls.push({url:req.url,headers:req.headers,body});
    const result=respond?.(body,res,calls.length);
    if(res.writableEnded)return;
    const value=result??(req.url.endsWith('/admit')?
      {code:'admitted',token,execution:sha(body),expiresAt:'2027-01-01T10:00:00.000Z',...allowance}:
      {code:'cancelled'});
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify(value));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const usage=[];
  return {calls,usage,origin,open:(p=project)=>admitFreeRuntime(p,{origin,onUsage:u=>usage.push(u)},t.signal)};
}

test('free runtime binds nested instructions without sending local input or login credentials',async t=>{
  const {calls,usage,open}=await setup(t,(_,res,n)=>n===2?{
    ...allowance,remaining:29,freeRemaining:8,code:'ok',
    decision:{schemaVersion:2,observationId:'frame',kind:'assertion',outcome:'pass'}
  }:undefined);
  const session=await open();
  assert.equal(calls[0].headers.authorization,undefined);
  assert.deepEqual(calls[0].body.steps,[sha(['type','Use the form\nEnter email']),sha(['assert','Verify'])]);
  await assert.rejects(session.decide('Different',{mode:'assert'}),/Unapproved/);
  const verdict=await session.decide('Verify',{mode:'assert',observationId:'frame'});
  assert.equal(verdict.outcome,'pass');
  await session.close();
  assert.deepEqual(calls.map(c=>c.url),['admit','evaluate','cancel'].map(name=>'/v1/miniperf/runtime/'+name));
  assert.equal(calls[1].headers.authorization,'Runtime '+sha(calls[0].body)+'.'+token);
  assert.deepEqual(calls[1].body.observation,{observationId:'frame'});
  assert.equal(calls[2].headers.authorization,calls[1].headers.authorization);
  assert.doesNotMatch(JSON.stringify(calls),/private-input|x-account-id|cookie/);
  assert.doesNotMatch(JSON.stringify(usage),new RegExp(token));
  assert.deepEqual(usage.map(r=>r.freeRemaining),[9,8]);
});

test('rejects unsafe origins, tool grants and mismatched admission before sharing evidence',async t=>{
  assert.equal(freeOrigin(),'https://app.maxoperf.com/v1/miniperf/runtime/');
  for(const origin of ['http://example.org','https://user:pass@example.org','https://example.org/api','https://example.org?x','https://example.org#key'])
    assert.throws(()=>freeOrigin(origin),/HTTPS/);
  const {calls,open}=await setup(t,()=>({...allowance,code:'admitted',execution:'f'.repeat(64),token,expiresAt:allowance.resetAt}));
  assert.equal(await open({plans:[{steps:[{go:'https://example.org'}]}]}),undefined);
  await assert.rejects(open({plans:[{steps:[{ai:{action:'read',instruction:'Check',tools:['shop.get']}}]}]}),/tool-capable/);
  assert.equal(calls.length,0);
  await assert.rejects(open(),/unavailable/);
  assert.equal(calls.length,1);
});

test('never retries or follows redirects when free capacity is exhausted or unreachable',async t=>{
  for(const respond of [
    ()=>({code:'exhausted',resetAt:allowance.resetAt}),
    (_,res)=>{res.writeHead(307,{location:'/other'}).end();},
    ()=>({code:'error',detail:'private-detail'.repeat(2000)})
  ]){
    const {calls,open}=await setup(t,respond);
    await assert.rejects(open(),e=>/unavailable|exhausted.*2027-01-02/.test(e.message)&&!e.message.includes('private-detail'));
    assert.equal(calls.length,1);
  }
});

test('the managed reservation example also runs locally against an accountless evaluator', {
  skip: !process.env.MINIPERF_TEST_CHROME || process.platform !== 'linux',
  timeout: 60000,
}, async t=>{
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {resolve,join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const {copyFile,mkdtemp,rm}=await import('node:fs/promises');
  const root=await mkdtemp(join(tmpdir(),'reservation-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file='managed-reservation.yaml';
  await copyFile(resolve('examples/api/journey',file),join(root,file));
  const requests=[];
  const library=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    requests.push([req.url,req.headers['x-reader']]);
    libraryRequest(req,res);
  });
  library.listen(0,'127.0.0.1');
  await once(library,'listening');
  t.after(()=>library.close());
  const {calls,origin}=await setup(t,body=>body.observation?{
    ...allowance,remaining:29,freeRemaining:8,code:'ok',
    decision:{schemaVersion:2,observationId:body.observation.observationId,kind:'assertion',outcome:'pass'}
  }:undefined);
  const cli=resolve('dist/cli.js');
  const run=promisify(execFile);
  await run(process.execPath,[cli,'compile',file],{cwd:root});
  const env={...process.env,SITE:'http://127.0.0.1:'+library.address().port,READER:'local-reader-label'};
  const {stdout}=await run(process.execPath,[cli,'run',file,'--frozen','--env','SITE','--env','READER',
    '--runtime-provider','maxoperf','--runtime-endpoint',origin,'--json'],{cwd:root,env,timeout:25000});
  assert.equal(JSON.parse(stdout).completed,1);
  assert.deepEqual(requests,[['/api/books',env.READER],['/record',undefined]]);
  assert.deepEqual(calls.map(c=>c.url.split('/').pop()),['admit','evaluate','cancel']);
  assert.doesNotMatch(JSON.stringify(calls)+stdout,/local-reader-label/);
});
