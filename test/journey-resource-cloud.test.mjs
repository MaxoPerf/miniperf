import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {managedJourneys} from '../dist/index.js';
import {cloudCommand} from '../dist/journey/cloud.js';

const resourceSha256='c'.repeat(64);
const input={
  revision:'a'.repeat(64),region:'us-east-1',workers:1,seconds:90,key:'register-cart',
  tunnelRefs:{APP:{id:'tun-0000000001',origin:'https://app.example.test'}},resourceSha256
};
const registered={
  testId:'tst-0123456789',name:'checkout',revision:input.revision,proof:'b'.repeat(64),
  users:1,count:1,estimatedVuHours:0.025,browsers:['chrome'],
  placement:{region:input.region,count:1,runnerSize:'s',maxDurationMs:90000},
  tunnelRefs:input.tunnelRefs,resourceSha256
};
const key='launch-cart';

async function fixture(t){
  const tokenEnv='MP_TEST_CLOUD_RESOURCE',previous=process.env[tokenEnv];
  process.env[tokenEnv]='test-token';
  t.after(()=>{if(previous===undefined)delete process.env[tokenEnv];else process.env[tokenEnv]=previous;});
  const state={requests:[],saved:registered};
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const action=req.url.split('/').at(-1);
    state.requests.push({action,body:body&&JSON.parse(body)});
    const result=action==='receipts'?{found:false}:action==='runs'?{runId:'run-0123456789',status:'queued'}:state.saved;
    res.writeHead(action==='runs'?201:200,{'content-type':'application/json'}).end(JSON.stringify(result));
  });
  t.after(()=>{server.closeAllConnections();server.close();});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const destination={origin:'http://127.0.0.1:'+server.address().port,account:'account-1',project:'prj-0123456789',name:registered.name};
  const flags=Object.entries({...destination,'token-env':tokenEnv}).flatMap(([k,v])=>['--'+k,v]);
  return {state,flags,sdk:managedJourneys({...destination,tokenEnv}),review:{schemaVersion:'1.0.0',destination,test:registered}};
}

test('resource digest binds registration, recovered review, approval, receipt lookup and launch',async t=>{
  const {state,sdk,review}=await fixture(t);
  assert.deepEqual(await sdk.register(input),review);
  assert.deepEqual(await sdk.review(registered.testId),review);
  const {confirm}=sdk.preview(review,key);
  const approval={key,confirm,authorizeLoad:true};
  for(const digest of [undefined,'d'.repeat(64)]){
    const changed={...review,test:{...registered,resourceSha256:digest}};
    assert.notEqual(sdk.preview(changed,key).confirm,confirm);
    await assert.rejects(sdk.launch(changed,approval),/confirm/);
  }
  assert.equal((await sdk.status(review,key)).found,false);
  assert.equal((await sdk.launch(review,approval)).startsTest,true);
  assert.deepEqual(state.requests.map(r=>r.action),['tests','review','receipts','runs']);
  for(const sent of [state.requests[0].body,state.requests[2].body,state.requests[3].body.miniPerf]){
    assert.equal(sent.resourceSha256,resourceSha256);
    assert.deepEqual(sent.tunnelRefs,input.tunnelRefs);
  }
});

test('registration rejects dropped, altered, malformed or unsolicited resource digests',async t=>{
  const {state,sdk}=await fixture(t);
  for(const digest of [undefined,'d'.repeat(64),resourceSha256.toUpperCase()]){
    state.saved={...registered,resourceSha256:digest};
    await assert.rejects(sdk.register(input),/receipt mismatch/);
  }
  state.saved=registered;
  await assert.rejects(sdk.register({...input,resourceSha256:undefined}),/receipt mismatch/);
});

test('resource digests require a single worker, tunnel references and no runtime AI or secrets',async t=>{
  const {state,sdk,review}=await fixture(t);
  const runtime={origins:['https://app.example.test'],modes:['assert'],maxDecisions:2,shareEvidence:true};
  const invalid=[{runtime},{secretRefs:{KEY:'sec-0000000001'}},{tunnelRefs:undefined},{workers:2},
    ...['',null,'g'.repeat(64),'A'.repeat(64),'a'.repeat(63),'a'.repeat(65)].map(resourceSha256=>({resourceSha256}))];
  for(const change of invalid){
    await assert.rejects(sdk.register({...input,...change}),/Invalid MiniPerf registration/);
    const bad=change.workers?{...registered,users:2,count:2,estimatedVuHours:0.05,
      placement:{...registered.placement,count:2,syncStartSeconds:30}}:{...registered,...change};
    assert.throws(()=>sdk.preview({...review,test:bad},key),/Invalid MiniPerf review/);
    state.saved=bad;
    await assert.rejects(sdk.review(registered.testId),/Invalid MiniPerf review/);
  }
  assert.ok(state.requests.every(r=>r.action==='review'));
});

test('cloud register and run show the exact resource digest and reject CLI overrides',async t=>{
  const {state,flags}=await fixture(t);
  const root=await mkdtemp(resolve('.cloud-resource-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const refs=resolve(root,'tunnels.json'),output=resolve(root,'review.json');
  await writeFile(refs,JSON.stringify(input.tunnelRefs));
  const args=['register',...flags,'--revision',input.revision,'--region',input.region,'--workers','1',
    '--seconds','90','--key',input.key,'--output',output];
  const digest=['--resource-sha256',resourceSha256];
  const register=[...args,'--tunnel-refs',refs,...digest];
  const run=['run',output,...flags,'--key',key];
  const lines=[];
  t.mock.method(console,'log',line=>lines.push(line));
  await assert.rejects(cloudCommand([...args,...digest]),/--resource-sha256/);
  await assert.rejects(cloudCommand([...register.slice(0,-1),'']),/--resource-sha256/);
  await assert.rejects(cloudCommand([...register,...digest]),/duplicate/);
  await assert.rejects(cloudCommand([...run,...digest]),/--resource-sha256/);
  for(const command of [register,[...register,'--apply'],run]){
    assert.equal(await cloudCommand(command),0);
    assert.ok(lines.pop().includes(resourceSha256));
  }
  assert.deepEqual(state.requests.map(r=>r.action),['tests']);
  assert.equal(state.requests[0].body.resourceSha256,resourceSha256);
});
