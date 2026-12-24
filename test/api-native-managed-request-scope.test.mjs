// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stringify} from 'yaml';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {compileNativeShard} from '../dist/journey/api-native-export.js';
import {nativeBrokerScope} from '../dist/journey/api-native-broker.js';
import {confirmRuntimeRequest} from '../dist/journey/api-request-intent.js';
import {runtimeNode,runtimeOperationBinding} from '../dist/journey/runtime-step.js';

test('managed request scope binds partition visit and refuses an old peer',async t=>{
  const yaml=stringify({version:1,execution:[{scenario:'s',executor:'http',concurrency:3,iterations:1}],scenarios:{s:{steps:[{id:'one',ai:{mode:'runtime',action:'request',instruction:'GET https://example.org/a and expect 200'}}]}}});
  const plan=apiNativePlan(yaml), [id,grant]=[...plan.requestGrants][0];
  const shard=compileNativeShard(yaml,'k6',10000,{index:1,count:2});
  assert.equal(shard.plan.users,1);
  const dir=await mkdtemp(join(tmpdir(),'managed-request-')),path=join(dir,'s');
  const frames=[]; let old=false;
  const server=createServer(socket=>createInterface({input:socket}).on('line',line=>{
    const f=JSON.parse(line); frames.push(f);
    const send=x=>socket.write(JSON.stringify(x)+'\n');
    if(f.operation==='evaluate')return send({decision:{schemaVersion:2,observationId:f.body.observation.observationId,kind:'request',...grant.request}});
    if(f.operation==='complete')return send({accepted:true});
    const binding=runtimeOperationBinding('request',grant.request);
    send(old?{schemaVersion:2}:{schemaVersion:5,capability:'httpRequestV1',runId:'run',runnerId:'worker',scenario:'s',user:2,iteration:1,browserId:f.browserId,node:{id:f.stepId,mode:'request',op:'request',argumentsSha256:binding.argumentsSha256,origins:['https://example.org'],refs:[]}});
  }));
  server.listen(path); await once(server,'listening');
  t.after(async()=>{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
  const receipts=[];
  const scope=nativeBrokerScope(shard.plan,{signal:t.signal,runId:'run',runnerId:'worker',broker:{path,handshake:'a'.repeat(64)},maxCalls:1,partition:{index:1,count:2},onReceipt:r=>receipts.push(r)});
  assert.equal(scope.httpRequestV1,true);
  const identity={stepId:id,scenario:'s',vu:1,iteration:0};
  const execute=provider=>confirmRuntimeRequest(grant,provider,t.signal,5000,{remaining:1},{remaining:1},[]);
  const result=await scope(identity,t.signal,execute);
  assert.equal(result.outcome,'passed');
  assert.equal(frames[0].stepId,runtimeNode('s',grant.path,'request','http','request',grant.request).stepId);
  assert.equal(frames[0].user,2); assert.equal(frames[0].iteration,1);
  assert.equal(receipts[0].userId,2);
  old=true;
  await assert.rejects(scope(identity,t.signal,execute));
  assert.equal(frames.filter(f=>f.operation==='evaluate').length,1);
});
