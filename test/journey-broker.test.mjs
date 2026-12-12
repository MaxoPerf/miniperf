import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {mkdtemp,rm,writeFile,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {brokerStep,takeBroker} from '../dist/journey/broker.js';

const linux={skip:process.platform!=='linux'};
const node={stepId:'mp-'+'3'.repeat(64),mode:'act',path:'steps[0]'};
const origin='https://shop.example';
const grant={schemaVersion:2,runId:'run',runnerId:'worker',node:{id:node.stepId,mode:'act',op:'click',refs:[],origins:[origin]}};

async function fixture(t){
  const root=await mkdtemp('.broker-');
  const path=join(root,'socket');
  const broker={path,handshake:'a'.repeat(64)};
  const frames=[],records=[];
  const state={hello:grant,ack:{accepted:true}};
  const server=createServer(socket=>{
    socket.on('error',()=>socket.destroy());
    createInterface({input:socket}).on('error',error=>{if(error.code!=='ECONNRESET')throw error}).on('line',line=>{
      const frame=JSON.parse(line);
      frames.push(frame);
      const reply=frame.operation==='evaluate'?{decision:{kind:'wait',ms:1}}:
        frame.operation==='complete'?state.ack:state.hello;
      socket.write(JSON.stringify(reply)+'\n');
    });
  });
  server.listen(path);
  await once(server,'listening');
  t.after(async()=>{server.close();await rm(root,{recursive:true,force:true})});
  const page={url:()=>origin+'/private'};
  const run=fn=>brokerStep(broker,'run','worker',node,page,new AbortController().signal,r=>records.push(r),fn);
  return {state,run,frames,records,fence:path+'.fence'};
}

test('the handshake is consumed before any browser or user binding sees it',linux,()=>{
  process.env.MAXOPERF_RUNTIME_AI_HANDSHAKE='f'.repeat(64);
  process.env.MAXOPERF_RUNTIME_AI_SOCKET='/work/socket';
  assert.equal(takeBroker().path,'/work/socket');
  assert.equal(takeBroker(),undefined);
  process.env.MAXOPERF_RUNTIME_AI_SOCKET='/work/socket';
  assert.throws(takeBroker,/NOT_AUTHORIZED/);
  assert.equal(takeBroker(),undefined);
});

test('mismatched and oversized grants never receive an observation',linux,async t=>{
  const {state,run,frames}=await fixture(t);
  for(const change of [{runnerId:'other'},{runId:'other'},{schemaVersion:1},...[
    {mode:'type'},{id:'different'},{op:'assert'},{refs:['unexpected']},{origins:['https://other.example']}
  ].map(patch=>({node:{...grant.node,...patch}}))]){
    state.hello={...grant,...change};
    await assert.rejects(run(assert.fail),/NOT_AUTHORIZED/);
  }
  state.hello={...grant,padding:'x'.repeat(300000)};
  await assert.rejects(run(assert.fail),/PROVIDER_UNAVAILABLE/);
  assert.ok(frames.every(f=>f.handshake&&!f.operation));
});

test('bounded observations share one invocation and a lost acknowledgment never replays it',linux,async t=>{
  const {state,run,frames,records,fence}=await fixture(t);
  await writeFile(fence,'');
  state.ack={accepted:false};
  await assert.rejects(run(async(provider,options)=>{
    for(let i=0;i<2;i++)await provider.decide('private-prompt',{mode:'act',observationId:'obs-'+i});
    const release=options.acquire();
    const exclusive=()=>spawnSync('/usr/bin/flock',['--exclusive','--nonblock',fence,'true']).status;
    try{assert.equal(exclusive(),1)}finally{release()}
    assert.equal(exclusive(),0);
    await unlink(fence);
    assert.throws(options.acquire,/CANCELLED/);
    options.onReceipt({invocationId:options.invocationId,outcome:'passed',reasonCode:'clicked',decisions:2,aiMs:1,actionMs:1});
  }),/RECEIPT_UNCONFIRMED/);
  assert.equal(records[0].outcome,'operational_failure');
  assert.equal(frames.length,4);
  const [,a,b,end]=frames;
  assert.equal(a.body.invocationId,end.body.invocationId);
  assert.equal(b.body.invocationId,end.body.invocationId);
  assert.notEqual(a.body.attemptId,b.body.attemptId);
  assert.deepEqual([a.body.decisionIndex,b.body.decisionIndex],[0,1]);
  assert.doesNotMatch(JSON.stringify([a,b,end]),/private|handshake/);
});
