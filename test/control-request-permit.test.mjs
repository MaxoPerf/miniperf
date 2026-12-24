// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startNativeControlBridge} from '../dist/journey/api-native-control.js';

const request={method:'POST',url:'http://example.test/items',status:201,followRedirects:false};
const grant={path:'steps.0',instruction:'POST http://example.test/items and expect 201',request};
test('control traversal requires a fresh exact permit before each request',async t=>{
  let calls=0;
  const bridge=await startNativeControlBridge({control:[{kind:'request',stepId:'one'},{kind:'request',stepId:'two'}],requestGrants:new Map([['one',grant],['two',grant]]),scenario:'shop',users:1,iterations:1,maxCalls:2,allowRuntime:true,signal:t.signal,provider:{async decideRequest(_instruction,evidence){calls++;return {schemaVersion:2,observationId:evidence.observationId,kind:'request',...evidence.request};}}});
  t.after(()=>bridge.close());
  const base=`http://127.0.0.1:${bridge.environment.MINIPERF_RUNTIME_PORT}`;
  const headers={authorization:`Bearer ${bridge.environment.MINIPERF_RUNTIME_TOKEN}`,'content-type':'application/json'};
  const post=(path,body,extra={})=>fetch(base+path,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
  assert.equal((await post('/v3/control',{schemaVersion:3,kind:'handshake',capability:'aiControlV1'})).status,200);
  const payload={stepId:'one',scenario:'shop',vu:1,iteration:0,...request};
  const res=await post('/v2/authorize',payload,{'x-miniperf-attempt':'a'.repeat(32)});
  assert.equal(res.status,200);assert.deepEqual(await res.json(),{outcome:'authorized'});
  assert.equal(res.headers.get('x-miniperf-attempt'),'a'.repeat(32));
  assert.equal(bridge.requests().get('one'),1);
  assert.notEqual((await post('/v2/authorize',payload,{'x-miniperf-attempt':'b'.repeat(32)})).status,200);
  assert.equal(calls,1);assert.equal(bridge.requests().get('two'),undefined);
});

for(const variant of ['sibling','method','user','iteration','denied','replayed-nonce']) test(`rejects ${variant} before any unintended request`,async t=>{
  let calls=0;
  const bridge=await startNativeControlBridge({control:[{kind:'request',stepId:'one'},{kind:'request',stepId:'two'}],requestGrants:new Map([['one',grant],['two',grant]]),scenario:'shop',users:1,iterations:1,maxCalls:3,allowRuntime:true,signal:t.signal,provider:{async decideRequest(_instruction,evidence){calls++;return {schemaVersion:2,observationId:evidence.observationId,kind:'request',...evidence.request,...(variant==='denied'?{method:'GET'}:{})};}}});
  t.after(()=>bridge.close());
  const base=`http://127.0.0.1:${bridge.environment.MINIPERF_RUNTIME_PORT}`;
  const headers={authorization:`Bearer ${bridge.environment.MINIPERF_RUNTIME_TOKEN}`,'content-type':'application/json'};
  const post=(path,body,extra={})=>fetch(base+path,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
  assert.equal((await post('/v3/control',{schemaVersion:3,kind:'handshake',capability:'aiControlV1'})).status,200);
  const payload={stepId:'one',scenario:'shop',vu:1,iteration:0,...request};
  const nonce={'x-miniperf-attempt':'a'.repeat(32)};
  if(variant==='replayed-nonce')assert.equal((await post('/v2/authorize',payload,nonce)).status,200);
  const bad={...payload,...(variant==='sibling'||variant==='replayed-nonce'?{stepId:'two'}:{}),...(variant==='method'?{method:'GET'}:{}),...(variant==='user'?{vu:2}:{}),...(variant==='iteration'?{iteration:1}:{})};
  assert.notEqual((await post('/v2/authorize',bad,nonce)).status,200);
  assert.equal(calls,variant==='denied'||variant==='replayed-nonce'?1:0);
  assert.equal(bridge.requests().get('two'),undefined);
  assert.throws(()=>bridge.finish(),/incomplete/i);
});

test('enclosing deadline prevents a late request permit',async t=>{
  const node={kind:'if',id:'ready',path:'steps[0]',question:'Ready?',timeoutMs:100,children:{then:[{kind:'request',stepId:'one'}],else:[]}};
  const bridge=await startNativeControlBridge({control:[node],requestGrants:new Map([['one',grant]]),scenario:'shop',users:1,iterations:1,maxCalls:3,allowRuntime:true,signal:t.signal,provider:{async decideControl(_q,e){return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:true};},async decideRequest(_q,e){await new Promise(r=>setTimeout(r,150));return {schemaVersion:2,observationId:e.observationId,kind:'request',...e.request};}}});
  t.after(()=>bridge.close());
  const base=`http://127.0.0.1:${bridge.environment.MINIPERF_RUNTIME_PORT}`;
  const headers={authorization:`Bearer ${bridge.environment.MINIPERF_RUNTIME_TOKEN}`,'content-type':'application/json'};
  const post=(path,body,extra={})=>fetch(base+path,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
  for(const frame of [{kind:'handshake',capability:'aiControlV1'},{kind:'visit-start',visitId:'a',nodeId:'ready',path:'steps[0]',user:1,iteration:1,loop:[]},{kind:'observation',visitId:'a',observationId:'o',attempt:1,evidence:{status:200,body:''}},{kind:'acknowledgement',visitId:'a',observationId:'o'}])assert.equal((await post('/v3/control',{schemaVersion:3,...frame})).status,200);
  assert.notEqual((await post('/v2/authorize',{stepId:'one',scenario:'shop',vu:1,iteration:0,...request},{'x-miniperf-attempt':'c'.repeat(32)})).status,200);
  assert.equal(bridge.requests().get('one'),undefined);
});
