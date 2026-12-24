// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { HostedClient } from '../dist/services/provider.js';

async function fixture(t) {
  const calls=[]; let version=1, rejectStart=false;
  const server=createServer(async (req,res)=>{
    let body=''; for await (const chunk of req) body+=chunk;
    calls.push({method:req.method,url:req.url,headers:req.headers,body:body && JSON.parse(body)});
    res.setHeader('content-type','application/json');
    if(req.url==='/v1/tests/tst-0000000001') res.end(JSON.stringify({name:'fixture',projectId:'prj-0000000001',workspaceId:'ws-0000000001',version}));
    else if(req.method==='POST' && req.url==='/v1/runs') {res.statusCode=rejectStart?403:201;res.end(JSON.stringify(rejectStart?{message:'denied'}:{runId:'run-0000000001',status:'queued'}));}
    else if(req.method==='GET' && req.url==='/v1/runs/run-0000000001') res.end(JSON.stringify({status:'running'}));
    else if(req.method==='GET' && req.url==='/v1/runs/run-0000000001/artifacts') res.end(JSON.stringify({artifacts:[]}));
    else if(req.method==='POST' && req.url==='/v1/runs/run-0000000001/cancel') {res.statusCode=202;res.end('{}');}
    else {res.statusCode=404;res.end('{}');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {calls, setVersion:v=>version=v, deny:()=>rejectStart=true, client:new HostedClient({apiOrigin:`http://127.0.0.1:${server.address().port}`,apiKey:'private-token',accountId:'acn-0000000001'})};
}
test('reviewed existing-test run uses actual public API auth, idempotency, status and cancellation',async t=>{
  const {client,calls}=await fixture(t);
  const preview=await client.preview('tst-0000000001');
  assert.equal(preview.cost,'unavailable'); assert.equal(preview.files,'unavailable'); assert.equal(preview.entitlement,'not-verified');
  assert.equal(JSON.stringify(preview).includes('private-token'),false);
  await assert.rejects(client.submit(preview,{approved:false,digest:preview.digest,idempotencyKey:'request-1'}),/confirmation/);
  assert.equal(calls.filter(c=>c.method==='POST').length,0);
  const run=await client.submit(preview,{approved:true,digest:preview.digest,idempotencyKey:'request-1'});
  assert.equal(run.runId,'run-0000000001');
  assert.equal((await client.status(run.runId)).status,'running');
  assert.deepEqual(await client.artifacts(run.runId),{artifacts:[]});
  await Promise.all([client.cancel(run.runId),client.cancel(run.runId)]);
  const start=calls.find(c=>c.url==='/v1/runs');
  assert.equal(start.headers.authorization,'Bearer private-token'); assert.equal(start.headers['x-account-id'],'acn-0000000001');
  assert.equal(start.headers['idempotency-key'],'request-1'); assert.deepEqual(start.body,{testId:'tst-0000000001'});
  assert.equal(calls.filter(c=>c.url.endsWith('/cancel')).length,1);
});
test('stale preview and access denial never issue an unreviewed run',async t=>{
  const {client,calls,setVersion,deny}=await fixture(t);
  const first=await client.preview('tst-0000000001'); setVersion(2);
  await assert.rejects(client.submit(first,{approved:true,digest:first.digest,idempotencyKey:'key'}),/changed/);
  assert.equal(calls.filter(c=>c.method==='POST').length,0);
  const next=await client.preview('tst-0000000001'); deny();
  await assert.rejects(client.submit(next,{approved:true,digest:next.digest,idempotencyKey:'key'}),e=>e.status===403 && !e.message.includes('private-token'));
});

test('provisioner runs read-only preflight and requires explicit confirmation',async t=>{
  const {createBuiltinProvisioner}=await import('../dist/services/provider.js');
  const {client,calls}=await fixture(t); let presented;
  assert.throws(()=>createBuiltinProvisioner('maxoperf',{testId:'tst-0000000001',localExecutions:1},{client,confirm:async()=>({approved:true,digest:'',idempotencyKey:'x'})}),/cannot be mapped/);
  const module=createBuiltinProvisioner('maxoperf',{testId:'tst-0000000001',localExecutions:0},{client,confirm:async preview=>{presented=preview;return {approved:false,digest:preview.digest,idempotencyKey:'x'};}});
  await module.prepare(); await assert.rejects(module.startup(),/confirmation/);
  assert.equal(presented.testId,'tst-0000000001'); assert.equal(calls.filter(c=>c.method==='POST').length,0);
});
