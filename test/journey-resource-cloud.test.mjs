// tier: integration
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
const read={name:'catalog.items',tunnel:'APP',version:'1.2.3',worker:3,evidence:0};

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

test('response-only read summaries bind the approval but never travel in request bodies',async t=>{
  const {state,sdk,review}=await fixture(t);
  const resourceReads=[read,{...read,name:'catalog_v1.item-prices',version:'2.0.0.0',worker:1}];
  state.saved={...registered,resourceReads};
  await assert.rejects(sdk.register({...input,resourceReads}),/Invalid MiniPerf registration/);
  const saved=await sdk.register(input);
  assert.deepEqual(saved.test,state.saved);
  assert.deepEqual(await sdk.review(registered.testId),saved);
  const {confirm}=sdk.preview(saved,key);
  const approval={key,confirm,authorizeLoad:true};
  const changed={...saved,test:{...saved.test,resourceReads:[{...read,worker:4},resourceReads[1]]}};
  for(const altered of [review,changed]){
    assert.notEqual(sdk.preview(altered,key).confirm,confirm);
    await assert.rejects(sdk.launch(altered,approval),/confirm/);
  }
  await sdk.status(saved,key);
  await sdk.launch(saved,approval);
  assert.deepEqual(state.requests.map(r=>r.action),['tests','review','receipts','runs']);
  assert.doesNotMatch(JSON.stringify(state.requests),/resourceReads|catalog/);
});

test('read summaries require a digest, unique dotted names, reviewed tunnels and bounded metadata',async t=>{
  const {state,sdk,review}=await fixture(t);
  const overrides=[{name:'catalog'},{name:'a..b'},{name:'a.'+'x'.repeat(127)},{tunnel:'OTHER'},
    {tunnel:'toString'},{version:'1.2.3.4.5'},{version:'1.x'},{version:'1'.repeat(41)},
    {worker:0},{worker:10001},{worker:1.5},{evidence:1},{uri:'sensitive-value'}];
  const rows=Array.from({length:33},(_,i)=>({...read,name:'catalog.item'+i}));
  const invalid=[null,[],[read,read],rows,...overrides.map(change=>[{...read,...change}])];
  for(const bad of [{...registered,resourceReads:[read],resourceSha256:undefined},
    ...invalid.map(resourceReads=>({...registered,resourceReads}))]){
    assert.throws(()=>sdk.preview({...review,test:bad},key),/Invalid MiniPerf review/);
  }
  state.saved={...registered,resourceReads:[{...read,uri:'sensitive-value'}]};
  const rejected=pattern=>error=>pattern.test(error.message)&&!error.message.includes('sensitive-value');
  await assert.rejects(sdk.review(registered.testId),rejected(/Invalid MiniPerf review/));
  await assert.rejects(sdk.register(input),rejected(/receipt mismatch/));
  state.saved={...registered,resourceReads:rows.slice(0,32)};
  assert.deepEqual((await sdk.review(registered.testId)).test,state.saved);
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

// feature: cliFlags/resource-sha256 cliFlags/tunnel-refs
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
  state.saved={...registered,resourceReads:[read]};
  for(const command of [register,[...register,'--apply'],['review',...flags,'--test',registered.testId],run]){
    assert.equal(await cloudCommand(command),0);
    const text=lines.pop();
    assert.ok(text.includes(resourceSha256));
    if(command!==register)assert.match(text,/catalog\.items.*1\.2\.3.*APP.*3 static worker call sites.*0 evidence/);
  }
  assert.deepEqual(state.requests.map(r=>r.action),['tests','review']);
  assert.equal(state.requests[0].body.resourceSha256,resourceSha256);
});

test('a tunnel token secret is reviewed with its alias, shown for approval and requires a pinned resource',async t=>{
  const {state,sdk,review}=await fixture(t);
  const tunnelRefs={APP:{...input.tunnelRefs.APP,tokenSecretId:'sec-0123456789'}};
  state.saved={...registered,tunnelRefs};
  const saved=await sdk.register({...input,tunnelRefs});
  assert.deepEqual(saved.test.tunnelRefs,tunnelRefs);
  assert.deepEqual(state.requests[0].body.tunnelRefs,tunnelRefs);
  assert.notEqual(sdk.preview(saved,key).confirm,sdk.preview(review,key).confirm);
  assert.match(JSON.stringify(sdk.preview(saved,key)),/sec-0123456789/);
  const sent=state.requests.length;
  for(const bad of [
    {...input,tunnelRefs,resourceSha256:undefined},
    {...input,tunnelRefs:{APP:{...tunnelRefs.APP,tokenSecretId:'token-value'}}},
    {...input,tunnelRefs:{APP:{...tunnelRefs.APP,extra:1}}},
    {...input,tunnelRefs:{'my-app':tunnelRefs.APP}}
  ])await assert.rejects(sdk.register(bad));
  assert.equal(state.requests.length,sent);
});
