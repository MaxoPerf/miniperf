// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateRuntimeAssertion } from '../dist/assistant/runtime-assertion.js';

const obs={schemaVersion:1,observationId:'obs-1',pngBase64:'iVBORw0KGgo=',viewport:{width:1,height:1},elements:[]};
// feature: stepActions/assert
test('requires a scoped assert decision and emits the canonical completion receipt',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'assert-ipc-')); const path=join(dir,'s'); const frames=[];
 const server=createServer(socket=>{ let data='';socket.on('data',chunk=>{data+=chunk; let i; while((i=data.indexOf('\n'))>=0){const value=JSON.parse(data.slice(0,i));data=data.slice(i+1);frames.push(value);
  if(frames.length===1) socket.write(JSON.stringify({schemaVersion:1,runId:'run-1',runnerId:'runner-1',node:{id:'step-1',mode:'assert',origins:['http://127.0.0.1:8080']}})+'\n');
  else if(value.operation==='evaluate') socket.write(JSON.stringify({decision:{schemaVersion:1,observationId:'obs-1',kind:'assertion',outcome:'fail'}})+'\n');
  else socket.end(JSON.stringify({accepted:true})+'\n');
 }});}); await new Promise(resolve=>server.listen(path,resolve));
 try {
  const receipt=await evaluateRuntimeAssertion({socketPath:path,handshake:'a'.repeat(64),runId:'run-1',runnerId:'runner-1',browserId:'browser-1',stepId:'step-1',invocationId:'invocation-1',attemptId:'attempt-1',origin:'http://127.0.0.1:8080',allowedOrigins:['http://127.0.0.1:8080'],observation:obs,authorize:()=>true});
  assert.equal(receipt.outcome,'assertion_failed'); assert.equal(receipt.reasonCode,'RUNTIME_AI_ASSERTION_FALSE');
  assert.equal(frames[1].body.decisionIndex,0); assert.equal(frames[2].body.actionMs,0); assert.equal(frames[2].body.invocationId,'invocation-1');
 } finally {await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});}
});
test('rejects unauthorized origin and invalid input before opening a socket',async()=>{
 await assert.rejects(evaluateRuntimeAssertion({socketPath:'/unused',handshake:'a'.repeat(64),runId:'run-1',runnerId:'runner-1',browserId:'browser-1',stepId:'step-1',invocationId:'invocation-1',attemptId:'attempt-1',origin:'http://evil.test',allowedOrigins:['http://safe.test'],observation:obs,authorize:()=>true}),/NOT_AUTHORIZED/);
});

test('never reports a pass when completion is denied or a verdict is malformed',async()=>{
 for(const malformed of [false,true]) {
  const dir=await mkdtemp(join(tmpdir(),'assert-ipc-')); const path=join(dir,'s'); let n=0;
  const server=createServer(socket=>{let data='';socket.on('data',chunk=>{data+=chunk; let i;while((i=data.indexOf('\n'))>=0){const value=JSON.parse(data.slice(0,i));data=data.slice(i+1);n++;
   if(n===1) socket.write(JSON.stringify({schemaVersion:1,runId:'run-1',runnerId:'runner-1',node:{id:'step-1',mode:'assert',origins:['http://safe.test']}})+'\n');
   else if(value.operation==='evaluate') socket.write(JSON.stringify({decision:{schemaVersion:1,observationId:malformed?'wrong':'obs-1',kind:'assertion',outcome:'pass'}})+'\n');
   else socket.end(JSON.stringify(malformed?{accepted:true}:{code:'RUNTIME_AI_PROVIDER_UNAVAILABLE'})+'\n');
  }});}); await new Promise(resolve=>server.listen(path,resolve));
  try {const options={socketPath:path,handshake:'a'.repeat(64),runId:'run-1',runnerId:'runner-1',browserId:'browser-1',stepId:'step-1',invocationId:'invocation-1',attemptId:'attempt-1',origin:'http://safe.test',allowedOrigins:['http://safe.test'],observation:obs,authorize:()=>true};
   if(malformed) {const result=await evaluateRuntimeAssertion(options);assert.equal(result.outcome,'operational_failure');assert.equal(result.reasonCode,'RUNTIME_AI_PROVIDER_UNAVAILABLE');}
   else await assert.rejects(evaluateRuntimeAssertion(options),/PROVIDER_UNAVAILABLE/);
  } finally {await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});}
 }
});

test('pins the authorized evidence against mutation before transport',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'assert-ipc-')); const path=join(dir,'s'); let captured; let n=0;
 const server=createServer(socket=>{let data='';socket.on('data',chunk=>{data+=chunk;let i;while((i=data.indexOf('\n'))>=0){const value=JSON.parse(data.slice(0,i));data=data.slice(i+1);n++;
  if(n===1) socket.write(JSON.stringify({schemaVersion:1,runId:'run-1',runnerId:'runner-1',node:{id:'step-1',mode:'assert',origins:['http://safe.test']}})+'\n');
  else if(value.operation==='evaluate'){captured=value.body.observation;socket.write(JSON.stringify({decision:{schemaVersion:1,observationId:'obs-1',kind:'assertion',outcome:'pass'}})+'\n');}
  else socket.end('{"accepted":true}\n');
 }});}); await new Promise(resolve=>server.listen(path,resolve));
 try { const evidence=structuredClone(obs); const pending=evaluateRuntimeAssertion({socketPath:path,handshake:'a'.repeat(64),runId:'run-1',runnerId:'runner-1',browserId:'browser-1',stepId:'step-1',invocationId:'invocation-1',attemptId:'attempt-1',origin:'http://safe.test',allowedOrigins:['http://safe.test'],observation:evidence,authorize:()=>true});
  evidence.pngBase64='c2VjcmV0'; await pending; assert.equal(captured.pngBase64,obs.pngBase64);
 } finally {await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});}
});

test('an unavailable socket fails closed without an uncaught socket error',async()=>{
 await assert.rejects(evaluateRuntimeAssertion({socketPath:'/tmp/nonexistent-runtime-assertion',handshake:'a'.repeat(64),runId:'run-1',runnerId:'runner-1',browserId:'browser-1',stepId:'step-1',invocationId:'invocation-1',attemptId:'attempt-1',origin:'http://safe.test',allowedOrigins:['http://safe.test'],observation:obs,authorize:()=>true}),/PROVIDER_UNAVAILABLE/);
});
