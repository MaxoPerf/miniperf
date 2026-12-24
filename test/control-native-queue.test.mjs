// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {startNativeControlBridge} from '../dist/journey/api-native-control.js';

for(const mode of ['queued','overflow','cancelled']){
  const queueLimit=mode==='overflow'?0:1;
  test('a decision and a nested assertion share provider concurrency when '+mode,{timeout:5000},async t=>{
    const checks=[],calls=[];
    const block=Promise.withResolvers(),entered=Promise.withResolvers();
    const bridge=await startNativeControlBridge({users:2,iterations:1,scenario:'shop',allowRuntime:true,
      maxCalls:4,signal:t.signal,concurrency:1,queueLimit,control:[{id:'gate',kind:'if',question:'OK?',path:'gate',
        children:{then:[{kind:'request',stepId:'purchase'}]}}],steps:[{id:'purchase',assertions:[{id:'check',instruction:'OK?'}]}],
      provider:{async decideControl(_,e){
        calls.push('decision');
        if(calls.length===2){entered.resolve();await block.promise;}
        return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:true};
      },async decideApi(_,e){
        calls.push('assertion');
        return {schemaVersion:2,kind:'assertion',observationId:e.observationId,outcome:'pass'};
      }},onAssertion:r=>checks.push(r)});
    t.after(()=>{block.resolve();return bridge.close();});
    const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
    async function post(url,input,headers={}){
      const res=await fetch('http://127.0.0.1:'+port+url,{method:'POST',
        headers:{authorization:'Bearer '+token,'content-type':'application/json',...headers},body:JSON.stringify(input)});
      await res.text();
      return res.status;
    }
    const send=(kind,fields)=>post('/v3/control',{schemaVersion:3,kind,...fields});
    const observe=user=>send('observation',{visitId:'v'+user,observationId:'o'+user,attempt:1,evidence:{status:200,body:'ok'}});
    for(const user of [1,2]){
      assert.equal(await send('handshake',{capability:'aiControlV1'}),200);
      assert.equal(await send('visit-start',{visitId:'v'+user,nodeId:'gate',path:'gate',user,iteration:1,loop:[]}),200);
    }
    assert.equal(await observe(1),200);
    assert.equal(await send('acknowledgement',{visitId:'v1',observationId:'o1'}),200);
    const second=observe(2).catch(()=>0);
    await entered.promise;
    const assertion=post('/v2/evaluate',{scenario:'shop',stepId:'check',vu:1,iteration:0,status:200,body:'ok'},
      {'x-miniperf-attempt':'a'.repeat(32)}).catch(()=>0);
    if(mode==='cancelled'){
      await delay(50);
      await bridge.close();
      block.resolve();
      const statuses=await Promise.all([assertion,second]);
      assert.ok(statuses.every(status=>status!==200));
      assert.deepEqual(calls,['decision','decision']);
      assert.deepEqual(checks.map(r=>[r.reasonCode,r.decisions]),[['RUNTIME_AI_CANCELLED',0]]);
    }else if(queueLimit){
      await delay(50);
      assert.deepEqual(calls,['decision','decision']);
      block.resolve();
      assert.deepEqual(await Promise.all([assertion,second]),[200,200]);
      assert.equal(checks[0].outcome,'passed');
      assert.ok(checks[0].queueMs>0);
    }else{
      assert.equal(await assertion,409);
      block.resolve();
      assert.equal(await second,409);
      assert.deepEqual(calls,['decision','decision']);
      assert.equal(checks[0].reasonCode,'RUNTIME_AI_OVERLOADED');
      assert.equal(checks[0].decisions,0);
    }
  });
}

test('invalid provider queue settings fail admission',async t=>{
  for(const settings of [{queueLimit:1},{concurrency:0},{concurrency:1.5},{concurrency:1,queueLimit:-1},{concurrency:1,queueLimit:2}]){
    await assert.rejects(startNativeControlBridge({users:1,iterations:1,allowRuntime:true,maxCalls:1,
      signal:t.signal,control:[],provider:{decideControl(){}},...settings}),/provider queue/);
  }
});
