// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {startNativeControlBridge} from '../dist/journey/api-native-control.js';

// A bridge with one question. `terminals` are the visits that ended, with the reason the bridge gave.
async function setup(t){
  const terminals=[];
  const bridge=await startNativeControlBridge({users:1,iterations:1,scenario:'shop',allowRuntime:true,maxCalls:2,signal:t.signal,
    control:[{id:'gate',kind:'if',question:'OK?',path:'gate',children:{then:[]}}],steps:[],
    provider:{async decideControl(_,e){return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:true};}},
    onTerminal:(row,_attempt,_receipt,_unconfirmed,reason)=>terminals.push({outcome:row.outcome,reason})});
  t.after(()=>bridge.close());
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
  const send=async(kind,fields)=>{
    const res=await fetch('http://127.0.0.1:'+port+'/v3/control',{method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({schemaVersion:3,kind,...fields})});
    await res.text();
    return res.status;
  };
  const start=async()=>{
    assert.equal(await send('handshake',{capability:'aiControlV1'}),200);
    assert.equal(await send('visit-start',{visitId:'v1',nodeId:'gate',path:'gate',user:1,iteration:1,loop:[]}),200);
  };
  const terminal=more=>send('terminal',{visitId:'v1',observationId:null,skippedSlots:[],bodyCount:0,...more});
  return {terminals,start,terminal};
}

// feature: errorCodes/RUNTIME_AI_PAGE_SNAPSHOT_FAILED
test('a failure code in the terminal frame becomes the reason of the visit',async t=>{
  const {terminals,start,terminal}=await setup(t);
  await start();
  assert.equal(await terminal({outcome:'operational_failure',reasonCode:'RUNTIME_AI_PAGE_SNAPSHOT_FAILED'}),200);
  assert.deepEqual(terminals,[{outcome:'operational_failure',reason:'RUNTIME_AI_PAGE_SNAPSHOT_FAILED'}]);
});

test('a failure code with a passed outcome is refused',async t=>{
  const {terminals,start,terminal}=await setup(t);
  await start();
  assert.equal(await terminal({outcome:'passed',reasonCode:'RUNTIME_AI_BROWSER_FAILED'}),409);
  assert.deepEqual(terminals.filter(row=>row.reason!==undefined),[]);
});

test('a code that only the host may decide is refused',async t=>{
  const {start,terminal}=await setup(t);
  await start();
  for(const reasonCode of ['RUNTIME_AI_TIMEOUT','RUNTIME_AI_TARGET_CHANGED','nope'])
    assert.notEqual(await terminal({outcome:'operational_failure',reasonCode}),200,reasonCode);
});
