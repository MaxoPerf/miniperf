// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startNativeControlBridge} from '../dist/journey/api-native-control.js';

const item={kind:'if',id:'ready',path:'steps[1]',question:'Is it ready?',children:{
  then:[{kind:'request',stepId:'buy'}],else:[{kind:'request',stepId:'later'}]}};
const start={kind:'visit-start',visitId:'a',nodeId:'ready',path:'steps[1]',user:1,iteration:1,loop:[]};
const observation={kind:'observation',visitId:'a',attempt:1,observationId:'o1',evidence:{status:202,body:'pending'}};
const ack={kind:'acknowledgement',visitId:'a',observationId:'o1'};
const terminal={...ack,kind:'terminal',outcome:'passed',skippedSlots:['then'],bodyCount:0};
async function setup(t,control=[{kind:'request',stepId:'shop'},item],options={}){
  const calls=[];
  const bridge=await startNativeControlBridge({control,users:1,iterations:1,maxCalls:3,signal:t.signal,allowRuntime:true,...options,
    provider:{async decideControl(question,evidence){
      calls.push({question,evidence});
      return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false};
    }}});
  t.after(()=>bridge.close());
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
  async function send(frame,expected=200,bearer=token){
    const res=await fetch('http://127.0.0.1:'+port+'/v3/control',{method:'POST',
      headers:{authorization:'Bearer '+bearer},body:JSON.stringify({schemaVersion:3,...frame})});
    assert.equal(res.status,expected);
    if(expected===200)return res.json();
  }
  await send({kind:'handshake',capability:'aiControlV1'},403,'other');
  await send({kind:'handshake',capability:'aiControlV1'});
  return {bridge,send,calls};
}
test('native host binds false to one branch and reconciles measured application traffic',async t=>{
  const {bridge,send,calls}=await setup(t);
  await send(start);
  assert.deepEqual(await send(observation),{schemaVersion:3,kind:'decision',observationId:'o1',value:false});
  await send(ack);
  await send(terminal);
  assert.deepEqual(bridge.finish().map(row=>row.skippedSlots),[['then']]);
  assert.deepEqual(bridge.requests(),new Map([['shop',1],['later',1]]));
  assert.equal(calls.length,1);
  assert.equal(calls[0].question,item.question);
});
test('native host rejects a duplicate observation without recharging',async t=>{
  const {bridge,send,calls}=await setup(t);
  await send(start);await send(observation);await send(observation,409);
  assert.equal(calls.length,1);
  assert.throws(()=>bridge.finish(),/incomplete/i);
});
test('native host rejects forged skips and missing terminal receipts',async t=>{
  const {bridge,send}=await setup(t);
  await send(start);await send(observation);await send(ack);
  assert.throws(()=>bridge.finish(),/incomplete/i);
  await send({...terminal,skippedSlots:['else']},409);
});
test('native host rejects wrong scope before evidence',async t=>{
  const {send,calls}=await setup(t);
  await send({...start,user:2},409);
  assert.equal(calls.length,0);
});
for(const masked of [false,true])test('a selected legacy assertion shares the occurrence and budget, native masking '+masked,async t=>{
  const marker=masked?{'X-MiniPerf-Redacted':'1'}:{};
  const calls=[];
  const bridge=await startNativeControlBridge({users:1,iterations:1,scenario:'shop',maxCalls:2,
    control:[{kind:'request',stepId:'shop'},item],steps:[{id:'later',assertions:[{id:'check',instruction:'Pending?'}]}],
    signal:t.signal,allowRuntime:true,provider:{
      async decideControl(q,e){calls.push([q,e.redacted,e.response.body]);return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:false};},
      async decideApi(q,e){calls.push([q,e.redacted,e.response.body]);return {schemaVersion:2,kind:'assertion',observationId:e.observationId,outcome:'pass'};}
    }});
  t.after(()=>bridge.close());
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
  const post=async(path,data,headers={})=>fetch('http://127.0.0.1:'+port+path,{method:'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json',...headers},body:JSON.stringify(data)});
  for(const f of [{kind:'handshake',capability:'aiControlV1'},start,observation,ack])
    assert.equal((await post('/v3/control',{schemaVersion:3,...f},f===observation?marker:{})).status,200);
  const nonce='1'.repeat(32);
  const result=await post('/v2/evaluate',{scenario:'shop',vu:1,iteration:0,stepId:'check',status:202,body:'pending'},
    {...marker,'x-miniperf-attempt':nonce});
  assert.equal(result.status,200);
  assert.equal(result.headers.get('x-miniperf-attempt'),nonce);
  assert.deepEqual(await result.json(),{outcome:'pass'});
  assert.equal((await post('/v3/control',{schemaVersion:3,...terminal})).status,200);
  assert.equal(bridge.finish().length,1);
  assert.deepEqual(calls,[[item.question,masked,'pending'],['Pending?',masked,'pending']]);
});

test('browser host binds masked pixels to the accepted observation and rejects HTTP evidence',async t=>{
  const {PNG}=await import('pngjs');
  const pngBase64=PNG.sync.write(new PNG({width:8,height:8})).toString('base64');
  for(const sample of ['valid','masked','bad-mask','wrong-id','wrong-kind','wrong-size','wrong-labels','extra-field']){
    const calls=[];
    const bridge=await startNativeControlBridge({control:[item],users:1,iterations:1,maxCalls:1,
      evidence:'page',allowRuntime:true,signal:t.signal,provider:{async decideControl(question,evidence){
        calls.push(evidence);
        return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false};
      }}});
    t.after(()=>bridge.close());
    const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
    const send=(fields)=>fetch('http://127.0.0.1:'+port+'/v3/control',{method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({schemaVersion:3,...fields})});
    assert.equal((await send({kind:'handshake',capability:'aiControlV1'})).status,200);
    assert.equal((await send(start)).status,200);
    const evidence={schemaVersion:2,observationId:'o1',mode:'decide',pngBase64,viewport:{width:8,height:8},elements:[]};
    if(sample==='masked')evidence.maskBounds=[[3.5,3.5,1,1]];
    if(sample==='bad-mask')evidence.maskBounds=[[3,3,-1,1]];
    if(sample==='wrong-id')evidence.observationId='older';
    if(sample==='wrong-size')evidence.viewport.width=7;
    if(sample==='wrong-labels')evidence.labels=['yes','no'];
    if(sample==='extra-field')evidence.tools=[];
    const reply=await send(sample==='wrong-kind'?observation:{...observation,evidence});
    if(sample==='valid'||sample==='masked'){
      assert.equal(reply.status,200);
      assert.equal((await reply.json()).value,false);
      if(sample==='masked'){
        assert.equal(calls.length,1);
        assert.equal(Object.hasOwn(calls[0],'maskBounds'),false);
        const image=PNG.sync.read(Buffer.from(calls[0].pngBase64,'base64'));
        assert.equal(image.data[4*(2*8+2)+3],255,'black out the fringe outside the supplied rectangle');
        assert.equal(image.data[3],0,'leave unrelated pixels alone');
      }else assert.deepEqual(calls,[evidence]);
      assert.equal((await send(ack)).status,200);
      assert.equal((await send(terminal)).status,200);
      assert.equal(bridge.finish().length,1);
    }else{
      assert.equal(reply.status,409);
      assert.equal(calls.length,0);
    }
    await bridge.close();
  }
});

test('a graceful drain counts complete user iterations only and rejects unfinished control visits',async t=>{
  const {bridge,send}=await setup(t, [item], {users:2,iterations:3,maxCalls:6});
  await send(start);
  await send(observation);
  await send(ack);
  assert.throws(()=>bridge.completed(true),/incomplete/i);
  await send(terminal);
  assert.throws(()=>bridge.completed(false),/incomplete/i);
  assert.equal(bridge.completed(true),1);
  await send({...start,user:2,visitId:'other'});
  assert.throws(()=>bridge.completed(true),/incomplete/i);
});

test('browser host replays a saved false and a deterministic loop using actual iteration coordinates',async t=>{
  const decide={kind:'decide',id:'ready',path:start.path,question:item.question,children:{},destination:'ready'};
  const repeated={kind:'repeat',count:2,steps:[{...item,id:'inside',path:'steps[2].else[0].steps[0]'}]};
  const predicate={kind:'predicate',expression:'${ready}',then:[],else:[repeated]};
  const {bridge,send,calls}=await setup(t,[decide,predicate],{evidence:'page'});
  const {PNG}=await import('pngjs');
  const pngBase64=PNG.sync.write(new PNG({width:8,height:8})).toString('base64');
  for(const i of [0,1,2]){
    const visitId='visit'+i,observationId='image'+i;
    await send({...start,visitId,...(i?{nodeId:'inside',path:repeated.steps[0].path,loop:[i]}:{})});
    const evidence={schemaVersion:2,observationId,mode:'decide',pngBase64,viewport:{width:8,height:8},elements:[]};
    await send({...observation,visitId,observationId,evidence});
    await send({...ack,visitId,observationId});
    await send({...terminal,visitId,observationId,skippedSlots:i?['then']:[]});
  }
  assert.equal(calls.length,3);
  assert.deepEqual(bridge.finish().map(row=>row.loop),[[],[1],[2]]);
});

test('trusted browser capture binds the user and checks the live page on both sides of confirmation',async t=>{
  const {PNG}=await import('pngjs');
  const pngBase64=PNG.sync.write(new PNG({width:8,height:8})).toString('base64');
  for(const fault of ['none','substitution','changed']){
    const events=[];
    const verifier={
      async capture(observationId,labels,signal){
        signal.throwIfAborted();
        assert.equal(labels,undefined);
        events.push('capture');
        return {schemaVersion:2,observationId,mode:'decide',pngBase64,viewport:{width:8,height:8},elements:[]};
      },
      async confirm(id,signal){
        signal.throwIfAborted();
        assert.equal(id,'o1');
        events.push('verify');
        if(fault==='changed'&&events.includes('ack'))throw Error('changed page');
      }
    };
    const {bridge,send}=await setup(t,[item],{evidence:'page',pageVerifier:({user,iteration})=>{
      assert.deepEqual([user,iteration],[1,1]);
      return verifier;
    },openVisit:async()=>({visitId:'managed',async decideControl(question,evidence){
      events.push('model');
      return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false};
    },async confirm(){events.push('ack');},async finish(){},close(){}})});
    await send(start);
    if(fault==='substitution'){
      await send({...observation,evidence:await verifier.capture('o1',undefined,t.signal)},409);
      assert.deepEqual(events,['capture']);
      continue;
    }
    await send({...observation,evidence:{kind:'capture'}});
    await send(ack,fault==='changed'?409:200);
    assert.deepEqual(events,['capture','model','verify','ack','verify']);
    if(fault==='none'){
      await send(terminal);
      assert.equal(bridge.finish().length,1);
    }else assert.throws(()=>bridge.finish(),/incomplete/i);
  }
});

test('a browser iteration may skip every decision only when its reviewed predicate selects no visit',async t=>{
  const predicate={kind:'predicate',expression:'iteration.id == 2',then:[item],else:[]};
  const {bridge,calls}=await setup(t,[predicate],{evidence:'page',iterations:2});
  assert.equal(bridge.completed(true),0);
  bridge.beginBrowserIteration(1,1);
  assert.equal(bridge.completed(true),1);
  assert.throws(()=>bridge.completed(false),/incomplete/i);
  bridge.beginBrowserIteration(1,2);
  assert.throws(()=>bridge.completed(true),/incomplete/i);
  assert.throws(()=>bridge.beginBrowserIteration(1,2),/sequence/);
  assert.equal(calls.length,0);
});

test('only the current browser observation can fail the visit for a changed target',async t=>{
  const {PNG}=await import('pngjs');
  const pngBase64=PNG.sync.write(new PNG({width:8,height:8})).toString('base64');
  const observationId='00000000-0000-4000-8000-000000000001';
  const evidence={schemaVersion:2,observationId,mode:'decide',pngBase64,viewport:{width:8,height:8},elements:[]};
  for(const fault of ['before','after','mismatch','passed','api','verifier']){
    const finished=[],receipts=[],terminals=[];
    const api=fault==='api',verified=fault==='verifier';
    const {bridge,send}=await setup(t,[item],{evidence:api?'api':'page',
      pageVerifier:verified?()=>({async capture(){return evidence;},async confirm(){
        const {RuntimeFailure}=await import('../dist/journey/runtime.js');
        throw new RuntimeFailure('TARGET_CHANGED');
      }}):undefined,
      openVisit:async()=>({visitId:'managed',async decideControl(_,e){return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:false};},
        async confirm(){},async finish(...args){finished.push(args);},close(){}}),
      onReceipt:(_,attempt,receipt)=>receipts.push(receipt),
      onTerminal:(row,attempt,receipt)=>terminals.push(receipt)});
    await send(start);
    await send({...observation,observationId,evidence:api?observation.evidence:verified?{kind:'capture'}:evidence});
    if(['after','passed','verifier'].includes(fault))await send({...ack,observationId},verified?409:200);
    const invalid=['mismatch','passed','api'].includes(fault);
    if(!verified)await send({...terminal,observationId,staleObservationId:fault==='mismatch'?observationId.slice(0,-1)+'2':observationId,
      outcome:fault==='passed'?'passed':'operational_failure',skippedSlots:fault==='passed'?['then']:['then','else']},invalid?409:200);
    await bridge.close();
    assert.equal(finished.length,1);
    assert.equal(finished[0][4],invalid?undefined:observationId);
    if(invalid)continue;
    assert.equal(receipts.length,1);
    assert.equal(receipts[0].value,fault==='after'?false:undefined);
    assert.equal(terminals[0].reasonCode,'RUNTIME_AI_TARGET_CHANGED');
    assert.equal(terminals[0].value,undefined);
    assert.deepEqual(finished[0].slice(0,3),['operational_failure',0,['then','else']]);
  }
});

test('compiled control uses fresh evidence without a provider or grant and still requires acknowledgement',async t=>{
  const receipts=[];
  const predicate={version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]};
  const {bridge,send,calls}=await setup(t,undefined,{maxCalls:0,allowRuntime:false,
    compiledPredicates:new Map([[item.path,predicate]]),openVisit:async()=>{throw Error('unexpected grant');},
    onReceipt:(_start,_attempt,receipt)=>receipts.push(receipt)});
  await send(start);
  assert.equal((await send(observation)).value,false);
  assert.throws(()=>bridge.finish(),/incomplete/i);
  await send(ack);await send(terminal);
  bridge.finish();
  assert.equal(calls.length,0);
  assert.equal(receipts.length,1);
  assert.equal(receipts[0].decisions,0);
});
test('compiled control refuses incomplete evidence before a branch',async t=>{
  const predicate={version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:'confirmed'},value:true}]};
  const {bridge,send,calls}=await setup(t,undefined,{maxCalls:0,allowRuntime:false,compiledPredicates:new Map([[item.path,predicate]])});
  await send(start);await send(observation,409);
  assert.equal(calls.length,0);
  assert.throws(()=>bridge.finish(),/incomplete/i);
});

test('mixed control visits charge only the live decision',async t=>{
  const live={...item,id:'live',path:'steps[2]'};
  const receipts=[];
  const predicate={version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]};
  const {bridge,send,calls}=await setup(t,[item,live],{maxCalls:1,compiledPredicates:new Map([[item.path,predicate]]),
    onReceipt:(_start,_attempt,receipt)=>receipts.push(receipt)});
  await send(start);await send(observation);await send(ack);await send(terminal);
  await send({...start,visitId:'b',nodeId:'live',path:'steps[2]'});
  await send({...observation,visitId:'b',observationId:'o2'});
  await send({...ack,visitId:'b',observationId:'o2'});
  await send({...terminal,visitId:'b',observationId:'o2'});
  bridge.finish();
  assert.equal(calls.length,1);
  assert.deepEqual(receipts.map(row=>row.decisions),[0,1]);
});

test('compiled host without provider credentials rejects replay and unacknowledged decisions',async t=>{
  const predicate={version:1,domain:'http',cases:[{test:{kind:'status',equals:202},value:true}]};
  const bridge=await startNativeControlBridge({control:[item],users:1,iterations:1,maxCalls:0,allowRuntime:false,
    signal:t.signal,provider:{},compiledPredicates:new Map([[item.path,predicate]])});
  t.after(()=>bridge.close());
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
  const send=frame=>fetch('http://127.0.0.1:'+port+'/v3/control',{method:'POST',
    headers:{authorization:'Bearer '+token},body:JSON.stringify({schemaVersion:3,...frame})});
  assert.equal((await send({kind:'handshake',capability:'aiControlV1'})).status,200);
  assert.equal((await send(start)).status,200);
  const decision=await send(observation);
  assert.equal(decision.status,200);
  assert.equal((await decision.json()).value,true);
  assert.equal((await send(observation)).status,409);
  assert.equal((await send({...ack,observationId:'stale'})).status,409);
  assert.throws(()=>bridge.finish(),/incomplete/i);
});
