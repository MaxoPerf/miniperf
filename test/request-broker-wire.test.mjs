// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {brokerRequestStep} from '../dist/journey/broker.js';
import {runtimeNode} from '../dist/journey/runtime-step.js';
import {confirmRuntimeRequest} from '../dist/journey/api-request-intent.js';
for(const variant of ['success','bad digest','missing ack']) test(variant,async()=>{
 const dir=await mkdtemp(join(tmpdir(),'broker-wire-')),path=join(dir,'s');
 const request={method:'GET',url:'https://example.org/items',status:200,followRedirects:false};
 const grant={path:'steps[0]',instruction:'GET https://example.org/items and expect 200',request};
 const visit={scenario:'default',user:1,iteration:1},node=runtimeNode(visit.scenario,grant.path,'request','http','request',request),frames=[],receipts=[];
 const server=createServer(socket=>{let buffer='';socket.on('data',chunk=>{buffer+=chunk;let end;while((end=buffer.indexOf('\n'))>=0){
 const frame=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);frames.push(frame);
 if(frames.length===1)socket.write(JSON.stringify({schemaVersion:5,capability:'httpRequestV1',runId:'run',runnerId:'runner',...visit,browserId:frame.browserId,node:{id:node.stepId,mode:'request',op:'request',argumentsSha256:variant==='bad digest'?'bad':frame.argumentsSha256,origins:['https://example.org'],refs:[]}})+'\n');
 else if(frame.operation==='evaluate')socket.write(JSON.stringify({decision:{schemaVersion:2,observationId:frame.body.observation.observationId,kind:'request',...request}})+'\n');
 else if(variant==='missing ack')socket.end();else socket.write('{"accepted":true}\n');
 }});});
 await new Promise(resolve=>server.listen(path,resolve));
 try{const run=()=>brokerRequestStep({path,handshake:'a'.repeat(64)},'run','runner',node,grant,visit,new AbortController().signal,r=>receipts.push(r),provider=>confirmRuntimeRequest(grant,provider,new AbortController().signal,5000,{remaining:1},{remaining:1},[]));
 if(variant==='success'){const result=await run();assert.equal(result.reasonCode,'request_authorized');assert.equal(receipts[0].outcome,'passed');assert.equal(frames[2].body.reasonCode,'request_authorized');}
 else {await assert.rejects(run());if(variant==='bad digest')assert.equal(frames.length,1);else assert.equal(receipts[0].reasonCode,'RUNTIME_AI_RECEIPT_UNCONFIRMED');}
 }finally{await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});}
});
