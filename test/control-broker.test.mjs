// tier: integration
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
  const dir=await mkdtemp(join((await import('node:os')).tmpdir(),'broker-test-'));
  const path=join(dir,'s');
  const node={controlVersion:1,id:'a',path:'steps[0]',kind:'if',question:'Ready?',evidence:'page',children:['then','else']};
  const events=[];
  let denyStart=false,errorReply,completionFault,terminal,grantedNode=node;
  const server=createServer(socket=>{
    let buffer='';
    socket.on('data',chunk=>{
      buffer+=chunk;
      let i;
      while((i=buffer.indexOf('\n'))!==-1){
        const frame=JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);events.push(frame.kind??'hello');
        let reply;
        if(frame.kind==='terminal')terminal=frame;
        if(frame.kind==='complete'&&completionFault==='disconnect'){socket.destroy();return;}
        if(!frame.kind)reply={schemaVersion:3,capability:'aiControlV1',runId:'run',runnerId:'runner',revision:'a'.repeat(64),node:grantedNode,grant:{modes:['decide'],origins:['https://example.com'],maxDecisions:4,shareEvidence:true}};
        else if(frame.kind==='observation')reply=errorReply??{schemaVersion:3,kind:'decision',observationId:frame.observationId,value:false};
        else reply={schemaVersion:3,kind:'acknowledgement',visitId:frame.visitId,observationId:frame.kind==='complete'?frame.observationId:null,accepted:!(frame.kind==='complete'&&completionFault==='reject'),...(frame.kind==='visit-start'?{fresh:!denyStart}:{})};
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
  for(const confirmed of [false,true]){
    const stale=await openControlVisit({path,handshake:'b'.repeat(64)},'run','runner','a'.repeat(64),node,
      {nodeId:'a',path:'steps[0]',user:0,iteration:events.length,loop:[],attempt:1},'https://example.com',t.signal);
    const id=answer.observationId;
    await stale.decideControl('Ready?',{schemaVersion:2,mode:'decide',observationId:id},t.signal);
    if(confirmed)await stale.confirm(id,false,t.signal);
    await assert.rejects(stale.finish('operational_failure',0,node.children,undefined,'different'));
    await assert.rejects(stale.finish('passed',0,node.children,undefined,id));
    await stale.finish('operational_failure',0,node.children,undefined,id);
    assert.deepEqual(terminal,{schemaVersion:3,kind:'terminal',visitId:stale.visitId,observationId:confirmed?id:null,
      staleObservationId:id,outcome:'operational_failure',skippedSlots:node.children,bodyCount:0});
  }
  for(const outcome of ['cancelled','operational_failure']){
    const interrupted=await openControlVisit({path,handshake:'b'.repeat(64)},'run','runner','a'.repeat(64),node,
      {nodeId:'a',path:'steps[0]',user:0,iteration:events.length,loop:[],attempt:1},'https://example.com',t.signal);
    await interrupted.decideControl('Ready?',{schemaVersion:2,mode:'decide',observationId:answer.observationId},t.signal);
    const failure=outcome==='operational_failure'?'timedOut':undefined;
    await interrupted.finish(outcome,0,node.children,t.signal,undefined,failure);
    assert.equal(terminal.observationId,null);
    assert.equal(terminal.timedOut,failure?true:undefined);
  }
  const abandoned=await openControlVisit({path,handshake:'b'.repeat(64)},'run','runner','a'.repeat(64),node,
    {nodeId:'a',path:'steps[0]',user:0,iteration:events.length,loop:[],attempt:1},'https://example.com',t.signal);
  await abandoned.decideControl('Ready?',{schemaVersion:2,mode:'decide',observationId:answer.observationId});
  await abandoned.finish('operational_failure',0,node.children);
  assert.deepEqual(terminal,{schemaVersion:3,kind:'terminal',visitId:abandoned.visitId,observationId:answer.observationId,
    unconfirmed:true,outcome:'operational_failure',bodyCount:0,skippedSlots:node.children});
  for(const fault of ['reject','disconnect']){
    const polling={...node,kind:'waitFor',children:[],maxAttempts:2,timeoutMs:1000,intervalMs:10};
    grantedNode=polling;
    const interrupted=await openControlVisit({path,handshake:'b'.repeat(64)},'run','runner','a'.repeat(64),polling,
      {nodeId:'a',path:'steps[0]',user:0,iteration:events.length,loop:[],attempt:1},'https://example.com',t.signal);
    await interrupted.decideControl('Ready?',{schemaVersion:2,mode:'decide',observationId:answer.observationId});
    await interrupted.confirm(answer.observationId,false);
    const id='00000000-0000-4000-8000-000000000002';
    await interrupted.decideControl('Ready?',{schemaVersion:2,mode:'decide',observationId:id});
    completionFault=fault;
    await assert.rejects(interrupted.confirm(id,false),/RECEIPT_UNCONFIRMED/);
    const sent=events.length;
    await assert.rejects(interrupted.confirm(id,false));
    await assert.rejects(interrupted.finish('passed',0,[]));
    assert.equal(events.length,sent);
    await interrupted.finish('operational_failure',0,[]);
    assert.deepEqual(terminal,{schemaVersion:3,kind:'terminal',visitId:interrupted.visitId,observationId:id,
      unconfirmed:true,outcome:'operational_failure',bodyCount:0,skippedSlots:[]});
    completionFault=undefined;
  }
  grantedNode=node;
  const {decisionFailure}=await import('../dist/journey/runtime.js');
  for(const [sent,expected] of [
    [{code:'RUNTIME_AI_PROVIDER_REFUSED'},'PROVIDER_REFUSED'],
    [{code:'RUNTIME_AI_DECISION_UNCERTAIN'},'DECISION_UNCERTAIN'],
    [{code:'RUNTIME_AI_BUDGET_EXCEEDED'},'BUDGET_EXCEEDED'],
    [{code:'RUNTIME_AI_EVIDENCE_UNAVAILABLE'},'EVIDENCE_UNAVAILABLE'],
    [{code:'RUNTIME_AI_PRIVATE_TEXT'},'DECISION_INVALID'],
    [{code:'RUNTIME_AI_TIMEOUT',text:'private'},'DECISION_INVALID'],
  ]){
    errorReply=sent;
    const failure=await openControlVisit({path,handshake:'b'.repeat(64)},'run','runner','a'.repeat(64),node,
      {nodeId:'a',path:'steps[0]',user:0,iteration:events.length,loop:[],attempt:1},'https://example.com',t.signal);
    try{
      await assert.rejects(failure.decideControl('Ready?',{schemaVersion:2,mode:'decide',observationId:answer.observationId},t.signal),
        err=>decisionFailure(err).message==='RUNTIME_AI_'+expected);
    }finally{failure.close();}
  }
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
  const dir=await mkdtemp(join((await import('node:os')).tmpdir(),'preflight-'));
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

test('native observations use managed viewport role and name bounds',async()=>{
  const {pageEvidence}=await import('../dist/journey/browser-control-evidence.js');
  const element={ref:'e-1',role:'textbox',name:'A'.repeat(128),bounds:[0,0,1,1],clickable:false,editable:true};
  const parse=override=>pageEvidence.safeParse({schemaVersion:2,mode:'decide',observationId:'one',pngBase64:'AA==',
    viewport:{width:10,height:10},elements:[{...element,...override}]}).success;
  assert.equal(parse({}),true);
  assert.equal(parse({role:'custom'}),false);
  assert.equal(parse({name:'A'.repeat(129)}),false);
});
