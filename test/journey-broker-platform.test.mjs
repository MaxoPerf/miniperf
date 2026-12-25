// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {brokerStep} from '../dist/journey/broker.js';

const linux={skip:process.platform!=='linux'};
const origin='https://shop.example';
const identity={stepId:'saved-step_1',path:'steps[0]'};
const hello2=(mode,patch={})=>({schemaVersion:2,runId:'run',runnerId:'worker',node:{
  id:identity.stepId,mode,op:mode==='act'?'click':mode,refs:[],origins:['*'],
  ...(mode==='type'&&{input:'Ada ${name}'}),...(mode==='read'&&{variable:'total'}),...patch}});
const hello1=(mode,patch={})=>({schemaVersion:1,runId:'run',runnerId:'worker',node:{id:identity.stepId,mode,origins:[origin],...patch}});

async function fixture(t){
  const root=await mkdtemp('.broker-platform-');
  const path=join(root,'socket');
  const broker={path,handshake:'a'.repeat(64)};
  const frames=[],records=[];
  const state={hello:hello2('act'),ack:{accepted:true}};
  const server=createServer(socket=>{
    socket.on('error',()=>socket.destroy());
    createInterface({input:socket}).on('line',line=>{
      const frame=JSON.parse(line);
      frames.push(frame);
      const reply=frame.operation==='evaluate'?state.decide(frame):frame.operation==='complete'?state.ack:state.hello;
      socket.write(JSON.stringify(reply)+'\n');
    });
  });
  server.listen(path);
  await once(server,'listening');
  t.after(async()=>{server.close();await rm(root,{recursive:true,force:true})});
  const page={url:()=>origin+'/private'};
  const run=(mode,fn,platform)=>brokerStep(broker,'run','worker',{...identity,mode},page,new AbortController().signal,r=>records.push(r),fn,undefined,platform);
  return {state,run,frames,records};
}
const observation={schemaVersion:2,observationId:'obs-1',viewport:{width:10,height:10},pngBase64:'AA==',
  elements:[{ref:'e-1',role:'textbox',name:'Name',bounds:[0,0,5,5],clickable:true,editable:true},
    {ref:'e-2',role:'button',bounds:[0,0,5,5],clickable:true,editable:false}]};
const decide=(mode='act')=>async(provider,options)=>{
  const reply=await provider.decide('ignored',{mode,...observation});
  options.onReceipt({invocationId:options.invocationId,outcome:'passed',reasonCode:'clicked',decisions:1,aiMs:1,actionMs:1});
  return reply;
};

test('a platform run accepts the any-site grant, real input and variable, and sends the values of its refs',linux,async t=>{
  const {state,run,frames}=await fixture(t);
  for(const mode of ['act','assert','type','read']){
    frames.length=0;
    state.hello=hello2(mode,{refs:['name','total2']});
    state.decide=frame=>({decision:{schemaVersion:2,observationId:frame.body.observation.observationId,kind:'wait',ms:1}});
    await run(mode,decide(mode),{values:names=>Object.fromEntries(names.map(n=>[n,'v-'+n]))});
    const evaluate=frames.find(f=>f.operation==='evaluate');
    assert.deepEqual(evaluate.body.values,{name:'v-name',total2:'v-total2'});
    assert.equal(evaluate.body.observation.schemaVersion,2);
    assert.equal(evaluate.origin,origin);
    assert.equal(frames.at(-1).operation,'complete');
  }
});

test('a platform grant of version 1 gets a version 1 observation, no values, and its decision is read as version 2',linux,async t=>{
  const {state,run,frames}=await fixture(t);
  state.hello=hello1('act');
  state.decide=frame=>({decision:{schemaVersion:1,observationId:frame.body.observation.observationId,kind:'action',op:'click',targetRef:'e-2'}});
  const reply=await run('act',decide(),{values:()=>assert.fail('no refs in version 1')});
  assert.deepEqual(reply,{schemaVersion:2,observationId:'obs-1',kind:'action',op:'click',targetRef:'e-2'});
  const body=frames.find(f=>f.operation==='evaluate').body;
  assert.equal('values' in body,false);
  assert.equal(body.observation.schemaVersion,1);
  assert.deepEqual(body.observation.elements.map(e=>[e.ref,e.role,Object.keys(e).sort().join()]),
    [['e-1','generic','bounds,clickable,ref,role,name'.split(',').sort().join()],['e-2','button','bounds,clickable,ref,role']]);
});

test('a value that cannot be sent stops the step before any evaluate, as capture_failed',linux,async t=>{
  const {state,run,frames,records}=await fixture(t);
  state.hello=hello2('act',{refs:['token']});
  state.decide=()=>assert.fail('evaluate must not be sent');
  await assert.rejects(run('act',async(provider,options)=>{
    try{await provider.decide('p',{mode:'act',...observation})}
    finally{options.onReceipt({invocationId:options.invocationId,outcome:'operational_failure',reasonCode:'RUNTIME_AI_EVIDENCE_UNAVAILABLE',decisions:1,aiMs:0,actionMs:0})}
  },{values:()=>{throw Object.assign(Error('RUNTIME_AI_EVIDENCE_UNAVAILABLE'))}}),/EVIDENCE_UNAVAILABLE/);
  assert.equal(frames.some(f=>f.operation==='evaluate'),false);
  assert.equal(frames.at(-1).body.reasonCode,'capture_failed');
  assert.equal(records.length,1);
});

test('a platform grant that does not match the step is refused before any observation',linux,async t=>{
  const {state,run,frames}=await fixture(t);
  const bad=[hello2('act',{id:'other'}),{...hello2('act'),runId:'x'},{...hello2('act'),schemaVersion:3},
    hello2('act',{mode:'type'}),hello2('act',{op:'assert'}),hello2('act',{refs:'name'}),hello2('act',{refs:['not a name']}),
    hello2('act',{origins:['https://other.example']}),hello2('act',{origins:['*',origin]}),hello2('act',{origins:[]}),
    hello2('act',{input:'x'}),hello2('act',{variable:'x'}),hello1('act',{refs:[]}),hello1('act',{op:'click'}),hello1('type')];
  for(const hello of bad){
    state.hello=hello;
    await assert.rejects(run(hello.node?.mode==='type'?'type':'act',assert.fail,{values:()=>({})}),/NOT_AUTHORIZED/);
  }
  state.hello=hello2('type',{input:undefined});
  await assert.rejects(run('type',assert.fail,{values:()=>({})}),/NOT_AUTHORIZED/);
  state.hello=hello2('read',{variable:'1bad'});
  await assert.rejects(run('read',assert.fail,{values:()=>({})}),/NOT_AUTHORIZED/);
  assert.ok(frames.every(f=>!f.operation));
});

test('a reviewed managed run keeps its strict rules: the same any-site grant is refused without a platform',linux,async t=>{
  const {state,run}=await fixture(t);
  state.hello=hello2('act');
  await assert.rejects(run('act',assert.fail,undefined),/NOT_AUTHORIZED/);
  state.hello=hello1('act');
  await assert.rejects(run('act',assert.fail,undefined),/NOT_AUTHORIZED/);
});
