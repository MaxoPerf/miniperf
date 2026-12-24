// tier: integration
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

async function fixture(t,concurrency=1,iterations=1,driverVersion){
  const root=await mkdtemp(join(tmpdir(),'mp-b-'));
  const broker={path:join(root,'s'),handshake:randomBytes(32).toString('hex')};
  const samples=[],traffic=[],frames=[],receipts=[],origins=[];
  for(const edition of ['first','second']){
    const app=http((req,res)=>{
      traffic.push({at:Date.now(),edition,path:req.url,method:req.method,headers:req.headers});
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
  const yaml=stringify({version:1,...(driverVersion&&{driverVersion}),execution:[{scenario:'books',executor:'http',concurrency,iterations}],
    scenarios:{books:{steps}}});
  const run=(engine,maxCalls=2,assignment={})=>runBrokeredNativeApi(yaml,engine,{
    signal:t.signal,runId:'run',runnerId:'worker',broker,maxCalls,...assignment,sample:row=>samples.push(row),onReceipt:r=>receipts.push(r)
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

// feature: errorCodes/RUNTIME_AI_ASSERTION_FALSE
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

// feature: errorCodes/RUNTIME_AI_NOT_AUTHORIZED
test('k6 aborts on broker refusal without retrying or contacting another evaluator',native('k6'),async t=>{
  const {run,state,frames,traffic,receipts}=await fixture(t);
  state.verdict='deny';
  const fallback=t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected evaluator');});
  await assert.rejects(run('k6'),/k6 exited 108|RUNTIME_AI_NOT_AUTHORIZED/);
  assert.equal(fallback.mock.callCount(),0);
  assert.deepEqual(traffic.map(r=>r.edition),['first']);
  assert.deepEqual(frames.map(f=>f.operation),[undefined,'evaluate','complete']);
  // A refusal of the first evaluate stored no decision, so MaxoPerf accepts only the early-failure reason.
  assert.equal(frames[2].body.reasonCode,'capture_failed');
  assert.deepEqual(receipts.map(r=>r.outcome),['operational_failure']);
});

test('managed native shards reject missing barriers, impossible placements and uniform budgets before traffic',
  {skip:process.platform!=='linux'},async t=>{
    const {run,traffic,frames}=await fixture(t,3,2);
    const partition={index:0,count:2};
    const releasedAtUnixMs=Date.now();
    for(const invalid of [{partition},{partition,releasedAtUnixMs:0},
      {partition:{index:0,count:4},releasedAtUnixMs},{partition:{index:2,count:2},releasedAtUnixMs}]){
      await assert.rejects(run('k6',12,invalid),/Invalid managed native API partition/);
    }
    await assert.rejects(run('k6',6,{partition,releasedAtUnixMs}),/Invalid managed native API grant/);
    assert.deepEqual({frames,traffic},{frames:[],traffic:[]});
  });

for(const engine of Object.keys(engines)){
  test(engine+' refuses a mismatched driver pin on both native shards before traffic',native(engine),async t=>{
    const workers=await Promise.all([fixture(t,3,2,'0.0.1'),fixture(t,3,2,'0.0.1')]);
    const releasedAtUnixMs=Date.now()+250;
    for(const [index,{run,traffic,frames}] of workers.entries()){
      await assert.rejects(run(engine,index?4:8,{partition:{index,count:2},releasedAtUnixMs}),
        new RegExp('Driver mismatch: the project pins '+engine+' 0\\.0\\.1'));
      assert.deepEqual({traffic,frames},{traffic:[],frames:[]});
    }
  });
}

for(const engine of Object.keys(engines)){
  test(engine+' preserves global user IDs and exact budgets across unequal native shards',native(engine),async t=>{
    const workers=await Promise.all([fixture(t,3,2),fixture(t,3,2)]);
    const releasedAtUnixMs=Date.now()+250;
    const runs=workers.map(({run},index)=>run(engine,index?4:8,{partition:{index,count:2},releasedAtUnixMs}));
    const results=await Promise.all(runs);
    for(const [index,result] of results.entries()){
      const users=index?[2]:[1,3];
      const calls=users.length*4;
      assert.equal(result.ok,true);
      assert.equal(result.summary.users,users.length);
      assert.equal(result.runtime.passed,calls);
      assert.equal(workers[index].samples.length,calls);
      assert.equal(workers[index].traffic.length,calls);
      assert.ok(workers[index].traffic.every(r=>r.at>=releasedAtUnixMs));
      const identities=workers[index].receipts.map(r=>[r.userId,r.iteration,r.stepId]);
      const expected=users.flatMap(u=>[1,2].flatMap(i=>ids.map(id=>[u,i,id])));
      assert.deepEqual(identities.sort(),expected.sort());
    }
  });
}

test('cancellation at the shared release barrier starts neither traffic nor inference',
  {skip:process.platform!=='linux'},async t=>{
    const {run,traffic,frames,receipts}=await fixture(t,3,2);
    const controller=new AbortController();
    const pending=run('k6',8,{partition:{index:0,count:2},releasedAtUnixMs:Date.now()+30000,
      signal:controller.signal});
    const timer=setTimeout(()=>controller.abort(),75);
    try{await assert.rejects(pending,{name:'AbortError'});}
    finally{clearTimeout(timer);}
    assert.deepEqual({frames,traffic,receipts},{frames:[],traffic:[],receipts:[]});
  });
