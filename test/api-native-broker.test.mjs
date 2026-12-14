import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer as http} from 'node:http';
import {createServer as unix} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {stringify} from 'yaml';
import {runBrokeredNativeApi} from '../dist/journey/api-native-run.js';
import {runtimeNode} from '../dist/journey/runtime-step.js';

const engines={
  k6:process.env.MINIPERF_K6_PATH,
  jmeter:process.env.MINIPERF_JMETER_PATH,
  locust:process.env.MINIPERF_LOCUST_PATH,
  gatling:process.env.MINIPERF_GATLING_PROJECT||
    (process.env.MINIPERF_GATLING_PATH&&process.env.MINIPERF_GATLING_MAVEN_REPOSITORY)
};
const native=engine=>({skip:process.platform!=='linux'||!engines[engine],timeout:90000});
const instruction='Is this edition available?';
const ids=[1,3].map(i=>runtimeNode('books','steps['+i+']','assert','http').stepId);

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'mp-b-'));
  const broker={path:join(root,'s'),handshake:randomBytes(32).toString('hex')};
  const samples=[],traffic=[],frames=[],receipts=[],origins=[];
  for(const edition of ['first','second']){
    const app=http((req,res)=>{
      traffic.push({edition,path:req.url,method:req.method,headers:req.headers});
      res.writeHead(200,{'content-type':'application/json','x-internal':'hidden-header'});
      res.end(JSON.stringify({edition,token:'hidden-value',echo:'hidden-value'}));
    });
    app.listen(0,'127.0.0.1');
    await once(app,'listening');
    t.after(()=>{app.closeAllConnections();app.close();});
    origins.push('http://127.0.0.1:'+app.address().port);
  }
  const state={verdict:'pass'};
  const sockets=new Set();
  const server=unix(socket=>{
    sockets.add(socket);
    socket.once('close',()=>sockets.delete(socket));
    socket.on('error',()=>socket.destroy());
    const lines=createInterface({input:socket});
    lines.on('error',error=>{if(!['ECONNRESET','EPIPE'].includes(error.code))throw error;});
    lines.on('line',line=>{
      const frame=JSON.parse(line);
      frames.push(frame);
      const send=value=>socket.write(JSON.stringify(value)+'\n');
      if(frame.operation==='complete')return send({accepted:true});
      if(frame.operation==='evaluate'){
        if(state.verdict==='deny')return send({code:'RUNTIME_AI_NOT_AUTHORIZED'});
        return send({decision:{schemaVersion:2,kind:'assertion',outcome:state.verdict,
          observationId:frame.body.observation.observationId}});
      }
      const index=ids.indexOf(frame.stepId);
      if(index<0||frame.handshake!==broker.handshake)return send({});
      send({schemaVersion:2,runId:'run',runnerId:'worker',node:{
        id:frame.stepId,mode:'assert',op:'assert',refs:[],origins:[origins[index]]
      }});
    });
  });
  t.after(async()=>{
    for(const socket of sockets)socket.destroy();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  });
  server.listen(broker.path);
  await once(server,'listening');
  // Matching prompts and paths make the reviewed step position essential.
  const steps=origins.flatMap((origin,i)=>[
    {id:'lookup'+i,request:{url:origin+'/test',status:200}},
    {id:'check'+i,ai:{mode:'runtime',action:'assert',instruction}}
  ]);
  const yaml=stringify({version:1,execution:[{scenario:'books',executor:'http',concurrency:1,iterations:1}],
    scenarios:{books:{steps}}});
  const run=(engine,maxCalls=2)=>runBrokeredNativeApi(yaml,engine,{
    signal:t.signal,runId:'run',runnerId:'worker',broker,maxCalls,sample:row=>samples.push(row),onReceipt:r=>receipts.push(r)
  });
  return {run,samples,traffic,frames,origins,receipts,broker,state};
}

test('brokered API execution requires the exact reviewed budget before dispatch',
  {skip:process.platform!=='linux'},async t=>{
    const {run,traffic,frames,receipts}=await fixture(t);
    for(const budget of [1,3])await assert.rejects(run('k6',budget),/Invalid managed native API grant/);
    assert.deepEqual({traffic,frames,receipts},{traffic:[],frames:[],receipts:[]});
  });

for(const engine of Object.keys(engines)){
  test(engine+' routes equal API prompts to distinct supervisor grants and reports only target traffic',native(engine),async t=>{
    const {run,samples,traffic,frames,origins,receipts,broker}=await fixture(t);
    const before=Date.now();
    const result=await run(engine);
    assert.equal(result.ok,true);
    assert.deepEqual(samples.map(s=>s.label).sort(),['lookup0','lookup1']);
    for(const s of samples){
      assert.ok(s.timestampMs>=before&&s.timestampMs<=Date.now());
      assert.ok(s.elapsedMs>=0&&s.elapsedMs<=Date.now()-before);
      assert.equal(s.passed,true);
      if(s.responseCode!==undefined)assert.equal(s.responseCode,'200');
    }
    assert.deepEqual(result.observed,{requests:2,failed:0});
    assert.deepEqual(result.runtime,{passed:2,failed:0,errors:0});
    assert.deepEqual(traffic.map(r=>[r.edition,r.method,r.path]),[['first','GET','/test'],['second','GET','/test']]);
    assert.doesNotMatch(JSON.stringify(traffic),/authorization|x-miniperf-attempt/i);
    assert.deepEqual(receipts.map(r=>r.stepId),ids);
    assert.equal(new Set(receipts.map(r=>r.invocationId)).size,2);
    assert.deepEqual(frames.map(f=>f.operation),[undefined,'evaluate','complete',undefined,'evaluate','complete']);
    for(const [index,receipt] of receipts.entries()){
      const [hello,evaluate,complete]=frames.slice(index*3,index*3+3);
      assert.equal(hello.handshake,broker.handshake);
      assert.equal(hello.schemaVersion,1);
      assert.equal(hello.stepId,ids[index]);
      assert.equal(receipt.scenario,'books');
      assert.equal(receipt.browser,'http');
      assert.equal(receipt.path,'steps['+(2*index+1)+']');
      assert.equal(receipt.userId,1);
      assert.equal(receipt.iteration,1);
      assert.equal(receipt.outcome,'passed');
      assert.equal(receipt.decisions,1);
      assert.match(receipt.invocationId,/^[a-f0-9-]{36}$/);
      for(const frame of [evaluate,complete]){
        assert.equal(frame.origin,origins[index]);
        assert.equal(frame.body.stepId,ids[index]);
        assert.equal(frame.body.runId,'run');
        assert.equal(frame.body.runnerId,'worker');
        assert.equal(frame.body.invocationId,receipt.invocationId);
        assert.equal(frame.body.browserId,hello.browserId);
      }
      assert.equal(evaluate.body.decisionIndex,0);
      assert.deepEqual(evaluate.body.values,{});
      const {observation}=evaluate.body;
      const edition=traffic[index].edition;
      assert.deepEqual(observation,{schemaVersion:2,mode:'assert',observationId:observation.observationId,redacted:true,
        response:{status:200,body:JSON.stringify({echo:'[REDACTED]',edition})}});
      assert.equal(complete.body.reasonCode,'assertion_passed');
      assert.equal(complete.body.outcome,receipt.outcome);
    }
    const disclosed=JSON.stringify([frames.filter(f=>f.operation),receipts,result]);
    assert.doesNotMatch(disclosed,/hidden-|handshake|pngBase64|authorization|token/i);
    assert.ok(!disclosed.includes(broker.handshake));
    assert.ok(!JSON.stringify(frames).includes(instruction));
  });
}

test('k6 stops after a broker assertion failure and retains the failed runtime check',native('k6'),async t=>{
  const {run,state,receipts,frames,traffic}=await fixture(t);
  state.verdict='fail';
  const result=await run('k6');
  assert.equal(result.ok,false);
  assert.deepEqual(result.runtime,{passed:0,failed:1,errors:0});
  assert.deepEqual(result.observed,{requests:1,failed:0});
  assert.deepEqual(traffic.map(r=>r.edition),['first']);
  assert.deepEqual(receipts.map(r=>r.outcome),['assertion_failed']);
  assert.equal(frames.at(-1).body.reasonCode,'RUNTIME_AI_ASSERTION_FALSE');
});

test('k6 aborts on broker refusal without retrying or contacting another evaluator',native('k6'),async t=>{
  const {run,state,frames,traffic,receipts}=await fixture(t);
  state.verdict='deny';
  const fallback=t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected evaluator');});
  await assert.rejects(run('k6'),/k6 exited 108|RUNTIME_AI_NOT_AUTHORIZED/);
  assert.equal(fallback.mock.callCount(),0);
  assert.deepEqual(traffic.map(r=>r.edition),['first']);
  assert.deepEqual(frames.map(f=>f.operation),[undefined,'evaluate','complete']);
  assert.equal(frames[2].body.reasonCode,'RUNTIME_AI_NOT_AUTHORIZED');
  assert.deepEqual(receipts.map(r=>r.outcome),['operational_failure']);
});
