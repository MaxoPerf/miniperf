import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer as http} from 'node:http';
import {createServer as unix} from 'node:net';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runBrokeredNativeApi} from '../dist/journey/api-native-run.js';

for (const variant of ['approved','denied','wrong digest','no ack']) {
  test(`real k6 managed request: ${variant}`,{timeout:60000},async t=>{
    assert.ok(process.env.MINIPERF_K6_PATH,'real k6 binary required');
    const dir=await mkdtemp(join(tmpdir(),'managed-run-'));
    let effects=0;
    const app=http((req,res)=>{effects++;res.writeHead(200);res.end('ok');});
    app.listen(0,'127.0.0.1');await once(app,'listening');
    const origin=`http://127.0.0.1:${app.address().port}`;
    const request={method:'POST',url:origin+'/effect',status:200,followRedirects:false};
    const frames=[],sockets=new Set();
    const server=unix(socket=>{
      sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>{});
      createInterface({input:socket}).on('line',line=>{
        const f=JSON.parse(line);frames.push(f);
        const send=v=>socket.write(JSON.stringify(v)+'\n');
        if(f.operation==='evaluate')return send(variant==='denied'?{code:'RUNTIME_AI_NOT_AUTHORIZED'}:{decision:{schemaVersion:2,observationId:f.body.observation.observationId,kind:'request',...request}});
        if(f.operation==='complete')return send(variant==='no ack'?{accepted:false}:{accepted:true});
        send({schemaVersion:5,capability:'httpRequestV1',runId:'run',runnerId:'worker',scenario:f.scenario,user:f.user,iteration:f.iteration,browserId:f.browserId,node:{id:f.stepId,mode:'request',op:'request',argumentsSha256:variant==='wrong digest'?'wrong':f.argumentsSha256,origins:[origin],refs:[]}});
      });
    });
    const path=join(dir,'s');server.listen(path);await once(server,'listening');
    t.after(async()=>{for(const socket of sockets)socket.destroy();await new Promise(r=>server.close(r));app.closeAllConnections();await new Promise(r=>app.close(r));await rm(dir,{recursive:true,force:true});});
    const yaml=stringify({version:1,execution:[{scenario:'s',executor:'http',concurrency:1,iterations:1}],scenarios:{s:{steps:[{id:'one',ai:{mode:'runtime',action:'request',instruction:`POST ${origin}/effect and expect 200`}}]}}});
    const receipts=[];
    const run=()=>runBrokeredNativeApi(yaml,'k6',{signal:t.signal,runId:'run',runnerId:'worker',broker:{path,handshake:'a'.repeat(64)},maxCalls:1,onReceipt:r=>receipts.push(r)});
    if(variant==='approved'){
      const result=await run();assert.equal(result.ok,true);assert.equal(effects,1);assert.equal(receipts[0].outcome,'passed');
      assert.deepEqual(frames.map(f=>f.operation),['request','evaluate','complete']);
      assert.equal(frames[0].user,1);assert.equal(frames[0].iteration,1);
    }else{
      await assert.rejects(run());assert.equal(effects,0);
      if(variant==='wrong digest')assert.equal(frames.length,1);
      if(variant==='no ack')assert.equal(frames.at(-1).operation,'complete');
    }
  });
}
