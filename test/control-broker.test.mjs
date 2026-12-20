import {test} from 'node:test';
import assert from 'node:assert/strict';
import {admitFreeRuntime} from '../dist/journey/free-runtime.js';

test('anonymous admission rejects decisions before network traffic, including nested controls', async () => {
  const controls=[
    {decide:{ai:'Ready?'},save:'ready'},
    {if:{ai:'Ready?'},then:[]},
    {switch:{ai:'Status?'},cases:{ready:[],pending:[]}},
    {waitFor:{ai:'Ready?',maxAttempts:2,timeout:'1s'}},
    {while:{ai:'Ready?'},maxAttempts:2,timeout:'1s',steps:[]},
    {repeat:2,until:{ai:'Ready?'},timeout:'1s',steps:[]},
  ];
  for(const control of controls){
    const project={plans:[{steps:[{if:'condition',then:[control]}]}]};
    await assert.rejects(admitFreeRuntime(project,{origin:'http://127.0.0.1:1'},new AbortController().signal),/Free runtime does not authorize AI controls/);
  }
});

test('managed visit confirms each decision and terminal before returning', async t => {
  const {createServer}=await import('node:net');
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {once}=await import('node:events');
  const {openControlVisit}=await import('../dist/journey/broker.js');
  const dir=await mkdtemp(join(process.env.TMPDIR,'broker-test-'));
  const path=join(dir,'s');
  const node={controlVersion:1,id:'a',path:'steps[0]',kind:'if',question:'Ready?',evidence:'page',children:['then','else']};
  const events=[];
  let denyStart=false;
  const server=createServer(socket=>{
    let buffer='';
    socket.on('data',chunk=>{
      buffer+=chunk;
      let i;
      while((i=buffer.indexOf('\n'))!==-1){
        const frame=JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);events.push(frame.kind??'hello');
        let reply;
        if(!frame.kind)reply={schemaVersion:3,capability:'aiControlV1',runId:'run',runnerId:'runner',revision:'a'.repeat(64),node,grant:{modes:['decide'],origins:['https://example.com'],maxDecisions:4,shareEvidence:true}};
        else if(frame.kind==='observation')reply={schemaVersion:3,kind:'decision',observationId:frame.observationId,value:false};
        else reply={schemaVersion:3,kind:'acknowledgement',visitId:frame.visitId,observationId:frame.kind==='complete'?frame.observationId:null,accepted:true,...(frame.kind==='visit-start'?{fresh:!denyStart}:{})};
        socket.write(JSON.stringify(reply)+'\n');
      }
    });
  });
  server.listen(path);await once(server,'listening');
  t.after(async()=>{server.close();await rm(dir,{recursive:true,force:true});});
  const visit=await openControlVisit({path,handshake:'b'.repeat(64)},'run','runner','a'.repeat(64),node,
    {nodeId:'a',path:'steps[0]',user:0,iteration:0,loop:[],attempt:1},'https://example.com',t.signal);
  t.after(()=>visit.close());
  assert.deepEqual(events,['hello','visit-start']);
  const answer=await visit.decideControl('Ready?',{schemaVersion:2,mode:'decide',observationId:'00000000-0000-4000-8000-000000000001'},t.signal);
  assert.equal(answer.value,false);
  assert.deepEqual(events,['hello','visit-start','hello','observation']);
  await visit.confirm(answer.observationId,answer.value,t.signal);
  assert.deepEqual(events,['hello','visit-start','hello','observation','complete']);
  await assert.rejects(visit.decideControl('Ready?',{schemaVersion:2,mode:'decide',observationId:answer.observationId},t.signal));
  assert.deepEqual(events,['hello','visit-start','hello','observation','complete']);
  await visit.finish('passed',0,['then']);
  assert.equal(events.at(-1),'terminal');
  denyStart=true;
  await assert.rejects(openControlVisit({path,handshake:'b'.repeat(64)},'run','runner','a'.repeat(64),node,
    {nodeId:'a',path:'steps[0]',user:0,iteration:1,loop:[],attempt:1},'https://example.com',t.signal),/RECEIPT_UNCONFIRMED/);
  assert.equal(events.at(-1),'visit-start');
});

test('managed preflight must reject an insufficient grant before opening any visit',async t=>{
  const {createServer}=await import('node:net');
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {once}=await import('node:events');
  const {checkControlGrant}=await import('../dist/journey/broker.js');
  const dir=await mkdtemp(join(process.env.TMPDIR,'preflight-'));
  const path=join(dir,'s');
  const node={controlVersion:1,id:'a',path:'steps[0]',kind:'if',question:'Ready?',evidence:'page',children:['then']};
  const revision='a'.repeat(64),broker={path,handshake:'b'.repeat(64),revision};
  const events=[];
  let grant={modes:['decide'],origins:['https://example.com'],maxDecisions:1,shareEvidence:true};
  const server=createServer(socket=>{
    socket.on('data',data=>{
      events.push(JSON.parse(data.toString()));
      socket.write(JSON.stringify({schemaVersion:3,capability:'aiControlV1',runId:'run',runnerId:'runner',revision,node,grant})+'\n');
    });
  });
  server.listen(path);await once(server,'listening');
  t.after(async()=>{server.close();await rm(dir,{recursive:true,force:true});});
  const check=()=>checkControlGrant(broker,'run','runner','shop',node,2,t.signal);
  await assert.rejects(check(),/NOT_AUTHORIZED/);
  grant={...grant,maxDecisions:2,modes:['assert']};
  await assert.rejects(check(),/NOT_AUTHORIZED/);
  grant={...grant,modes:['decide']};
  await check();
  assert.equal(events.length,3);
  assert.ok(events.every(e=>e.capability==='aiControlV1'&&e.scenario==='shop'&&!e.kind));
});
