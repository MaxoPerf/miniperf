// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startScopedApiRuntimeBridge} from '../dist/journey/api-runtime-bridge.js';
import {startNativeControlBridge} from '../dist/journey/api-native-control.js';
const request={method:'POST',url:'http://example.test/items',status:201,followRedirects:false};
const grant={path:'steps.0',instruction:'send request',request};
for(const control of [false,true])for(const mode of ['unmarked','pass','unsettled','denied'])test(`${control?'control':'direct'} managed request ${mode}`,async t=>{
 let calls=0;
 const scope=async(identity,signal,execute)=>{assert.deepEqual(identity,{stepId:'one',scenario:'shop',vu:1,iteration:0});const receipt=await execute({async decideApi(){throw Error('wrong operation');},async decideRequest(_i,e){calls++;return {schemaVersion:2,observationId:e.observationId,kind:'request',...e.request,...(mode==='denied'?{method:'GET'}:{})};}});return mode==='unsettled'?{...receipt}:receipt;};
 if(mode!=='unmarked')scope.httpRequestV1=true;
 const grants=new Map([['one',grant]]);
 const options={signal:t.signal,scenario:'shop',allowRuntime:true,provider:{},maxCalls:1};
 const start=()=>control?startNativeControlBridge({...options,scope,control:[{kind:'request',stepId:'one'}],requestGrants:grants,users:1,iterations:1}):startScopedApiRuntimeBridge({...options,protocol:2,schedule:{users:1,iterations:1},parallelism:1,maxCallsPerUser:1,steps:[{scenario:'shop',stepId:'one',instruction:grant.instruction}]},scope,new Map(),grants);
 if(mode==='unmarked'){await assert.rejects(start(),/request grant/i);return;}
 const bridge=await start();t.after(()=>bridge.close());
 const base=`http://127.0.0.1:${bridge.environment.MINIPERF_RUNTIME_PORT}`;
 const headers={authorization:`Bearer ${bridge.environment.MINIPERF_RUNTIME_TOKEN}`,'content-type':'application/json'};
 const post=(path,body,extra={})=>fetch(base+path,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
 if(control)assert.equal((await post('/v3/control',{schemaVersion:3,kind:'handshake',capability:'aiControlV1'})).status,200);
 const response=await post('/v2/authorize',{stepId:'one',scenario:'shop',vu:1,iteration:0,...request},{'x-miniperf-attempt':'a'.repeat(32)});
 assert.equal(response.status===200,mode==='pass');assert.equal(calls,1);
});
