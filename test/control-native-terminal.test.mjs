import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startNativeControlBridge} from '../dist/journey/api-native-control.js';

function sender(bridge){
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
  async function send(kind,fields,status=200){
    const response=await fetch('http://127.0.0.1:'+port+'/v3/control',{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({schemaVersion:3,kind,...fields})});
    assert.equal(response.status,status);await response.text();
  }
  return send;
}

for(const [kind,value,bodyCount] of [['waitFor',false,0],['until',false,1],['while',true,1]])
test(kind+' terminal exhaustion comes from the trusted traversal',async t=>{
  const reasons=[];
  const bridge=await startNativeControlBridge({users:1,iterations:1,maxCalls:1,signal:t.signal,allowRuntime:true,
    control:[{id:'gate',path:'gate',kind,question:'Ready?',maxAttempts:1,timeoutMs:5000,children:kind==='waitFor'?{}:{steps:[]}}],
    provider:{async decideControl(_,e){return {schemaVersion:3,kind:'decision',observationId:e.observationId,value};}},
    onTerminal:(_row,_attempt,_receipt,_unconfirmed,reason)=>reasons.push(reason)});
  t.after(()=>bridge.close());
  const send=sender(bridge);
  await send('handshake',{capability:'aiControlV1'});
  await send('visit-start',{visitId:'visit',nodeId:'gate',path:'gate',user:1,iteration:1,loop:[]});
  await send('observation',{visitId:'visit',observationId:'obs',attempt:1,evidence:{status:200,body:'ok'}});
  await send('acknowledgement',{visitId:'visit',observationId:'obs'});
  await send('terminal',{visitId:'visit',observationId:'obs',outcome:'operational_failure',bodyCount,skippedSlots:[]});
  assert.deepEqual(reasons,['RUNTIME_AI_ATTEMPTS_EXHAUSTED']);
});

test('invalid timeout is refused before a control bridge starts',async t=>{
  for(const timeoutMs of [0,-1,20001,NaN])
    await assert.rejects(startNativeControlBridge({users:1,iterations:1,maxCalls:1,signal:t.signal,allowRuntime:true,control:[],provider:{decideControl(){}},timeoutMs}),/timeout/i);
});

test('terminal after a trusted deadline reports timeout',async t=>{
  const reasons=[];
  const bridge=await startNativeControlBridge({users:1,iterations:1,maxCalls:1,signal:t.signal,allowRuntime:true,
    control:[{id:'gate',path:'gate',kind:'waitFor',question:'Ready?',maxAttempts:2,timeoutMs:100,children:{}}],
    provider:{async decideControl(_,e){return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:false};}},
    onTerminal:(_row,_attempt,_receipt,_unconfirmed,reason)=>reasons.push(reason)});
  t.after(()=>bridge.close());
  const send=sender(bridge);
  await send('handshake',{capability:'aiControlV1'});
  await send('visit-start',{visitId:'visit',nodeId:'gate',path:'gate',user:1,iteration:1,loop:[]});
  await new Promise(resolve=>setTimeout(resolve,150));
  await send('terminal',{visitId:'visit',observationId:null,outcome:'operational_failure',bodyCount:0,skippedSlots:[]});
  assert.deepEqual(reasons,['RUNTIME_AI_TIMEOUT']);
});

test('nested bounded browser bodies expose their current loop and restore the enclosing deadline',async t=>{
  const {PNG}=await import('pngjs');
  const pngBase64=PNG.sync.write(new PNG({width:1,height:1})).toString('base64');
  const probe=id=>({id,path:id,kind:'if',question:'Ready?',children:{then:[]}});
  const predicate=(expression,id)=>({kind:'predicate',expression,then:[probe(id)],else:[]});
  const inner={id:'inner',path:'inner',kind:'until',question:'Done?',timeoutMs:10000,maxAttempts:1,children:{
    steps:[predicate('loop.parent.number == 1 && loop.number == 1 && loop.last','inside')]
  }};
  const outer={id:'outer',path:'outer',kind:'until',question:'Done?',timeoutMs:30000,maxAttempts:2,children:{
    steps:[inner,predicate('loop.first && !loop.last && loop.count == 2 && loop.index == 0','after')]
  }};
  const deadlines=[];
  const bridge=await startNativeControlBridge({users:1,iterations:1,allowRuntime:true,maxCalls:8,evidence:'page',signal:t.signal,
    control:[outer],onBrowserDeadline(identity,deadline){assert.deepEqual(identity,{user:1,iteration:1});deadlines.push(deadline);},
    provider:{async decideControl(_,e){return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:true};}}});
  t.after(()=>bridge.close());
  const send=sender(bridge);
  const start=(id,loop)=>send('visit-start',{visitId:id,nodeId:id,path:id,user:1,iteration:1,loop});
  async function finish(id,bodyCount){
    await send('observation',{visitId:id,observationId:id,attempt:1,evidence:{
      schemaVersion:2,mode:'decide',observationId:id,viewport:{width:1,height:1},elements:[],pngBase64
    }});
    await send('acknowledgement',{visitId:id,observationId:id});
    await send('terminal',{visitId:id,observationId:id,outcome:'passed',bodyCount,skippedSlots:[]});
  }
  await send('handshake',{capability:'aiControlV1'});
  await start('outer',[]);
  assert.equal(deadlines.length,1);
  await start('inner',[1]);
  assert.ok(deadlines[1]<deadlines[0]);
  await start('inside',[1,1]);
  await finish('inside',0);
  await finish('inner',1);
  assert.equal(deadlines[2],deadlines[0]);
  await start('after',[1]);
  await finish('after',0);
  await finish('outer',1);
  assert.deepEqual(deadlines.slice(2),[deadlines[0],Infinity]);
  assert.equal(bridge.finish().length,4);
});

test('trusted browser capture failure reports unavailable evidence before dispatch',async t=>{
  const reasons=[];
  const bridge=await startNativeControlBridge({users:1,iterations:1,allowRuntime:true,maxCalls:1,evidence:'page',signal:t.signal,
    control:[{id:'gate',path:'gate',kind:'if',question:'Ready?',children:{then:[]}}],
    provider:{decideControl(){assert.fail('provider called');}},
    pageVerifier:()=>({async capture(){throw Error('capture failed');},async confirm(){}}),
    onTerminal:(_row,_attempt,_receipt,_unconfirmed,reason)=>reasons.push(reason)});
  t.after(()=>bridge.close());
  const send=sender(bridge);
  await send('handshake',{capability:'aiControlV1'});
  await send('visit-start',{visitId:'visit',nodeId:'gate',path:'gate',user:1,iteration:1,loop:[]});
  await send('observation',{visitId:'visit',observationId:'obs',attempt:1,evidence:{kind:'capture'}},409);
  await bridge.close();
  assert.deepEqual(reasons,['RUNTIME_AI_EVIDENCE_UNAVAILABLE']);
});

for(const [kind,value,exhausted,expectedStatus,reason] of [
  ['while',true,true,200,'exhausted'],
  ['while',true,undefined,200,undefined],
  ['while',false,true,409,undefined],
  ['waitFor',false,true,200,'exhausted'],
  ['until',false,true,200,'exhausted']
])test('managed native '+kind+' '+value+' terminal with marker '+exhausted,async t=>{
  const finishes=[];
  const bodyCount=kind==='waitFor'||(kind==='while'&&!value)?0:1;
  const control={id:'gate',path:'gate',kind,question:'Ready?',maxAttempts:1,timeoutMs:5000,
    children:kind==='waitFor'?{}:{steps:[{kind:'request',stepId:'body'}]}};
  const bridge=await startNativeControlBridge({users:1,iterations:1,maxCalls:1,signal:t.signal,allowRuntime:true,
    control:[control],provider:{},async openVisit({visitId}){
      return {visitId,close(){},async confirm(){},async decideControl(_,e){
        return {schemaVersion:3,kind:'decision',observationId:e.observationId,value};
      },async finish(...args){finishes.push(args);}};
    }});
  t.after(()=>bridge.close());
  const send=sender(bridge);
  await send('handshake',{capability:'aiControlV1'});
  await send('visit-start',{visitId:'visit',nodeId:'gate',path:'gate',user:1,iteration:1,loop:[]});
  await send('observation',{visitId:'visit',observationId:'obs',attempt:1,evidence:{status:200,body:'ok'}});
  await send('acknowledgement',{visitId:'visit',observationId:'obs'});
  await send('terminal',{visitId:'visit',observationId:'obs',outcome:'operational_failure',bodyCount,
    skippedSlots:kind==='while'&&!value?['steps']:[],exhausted},expectedStatus);
  await bridge.close();
  assert.equal(finishes.length,1);
  assert.equal(finishes[0][5],reason);
});

test('native managed grant latency consumes the visit deadline before any observation',async t=>{
  const finishes=[];
  const control={id:'gate',path:'gate',kind:'waitFor',question:'Ready?',maxAttempts:1,timeoutMs:40,children:{}};
  const bridge=await startNativeControlBridge({users:1,iterations:1,maxCalls:1,signal:t.signal,allowRuntime:true,
    control:[control],provider:{},async openVisit({visitId},_node,signal){
      await new Promise(resolve=>setTimeout(resolve,80));
      assert.ok(signal.aborted);
      return {visitId,close(){},async finish(...args){finishes.push(args);}};
    }});
  t.after(()=>bridge.close());
  const send=sender(bridge);
  await send('handshake',{capability:'aiControlV1'});
  await send('visit-start',{visitId:'visit',nodeId:'gate',path:'gate',user:1,iteration:1,loop:[]},409);
  await bridge.close();
  assert.equal(finishes.length,1);
  assert.equal(finishes[0][5],'timedOut');
});
