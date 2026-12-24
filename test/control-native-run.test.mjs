// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {runNativeApi} from '../dist/journey/api-native-run.js';

for(const engine of ['k6','locust','jmeter','gatling']){
  const enabled=process.env['MINIPERF_'+engine.toUpperCase()+'_PATH'];
  test(engine+' executes a reviewed false decision through the local MiniPerf host',
    {skip:!enabled&&'Requires native '+engine,timeout:120000},async t=>{
    const paths=[],receipts=[],samples=[],questions=[];
    const shop=createServer((req,res)=>{
      paths.push([req.method,req.url,req.headers.authorization]);
      res.writeHead(202,{'Content-Type':'text/plain'}).end('Awaiting warehouse confirmation');
    });
    shop.listen(0,'127.0.0.1');
    await once(shop,'listening');
    t.after(()=>{shop.closeAllConnections();shop.close();});
    const request=(id,method='GET')=>({id,request:{method,url:'http://127.0.0.1:'+shop.address().port+'/'+id,status:202}});
    const yaml=JSON.stringify({version:1,execution:[{executor:'http',scenario:'shop'}],scenarios:{shop:{
      steps:[request('order','POST'),{id:'gate',if:{ai:'Has the warehouse confirmed?'},then:[request('receipt')],else:[request('pending')]}]}}});
    const options={allowGenerated:true,signal:t.signal,onControlReceipt:r=>receipts.push(r),sample:s=>samples.push(s),
      runtime:{allowRuntime:true,maxCalls:1,provider:{async decideControl(question,evidence){
        questions.push(question);
        assert.equal(evidence.response.status,202);
        return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false};
      }}}};
    await assert.rejects(runNativeApi(yaml,engine,{...options,runtime:{...options.runtime,dedupe:true}}),/deduplicated/);
    await assert.rejects(runNativeApi(yaml,engine,{...options,runtime:{...options.runtime,timeoutMs:0}}),/timeout/i);
    assert.deepEqual(paths,[]);
    const result=await runNativeApi(yaml,engine,options);
    assert.equal(result.ok,true);
    assert.equal(result.completedIterations,1);
    assert.equal(result.runtime.passed,1);
    assert.deepEqual(questions,['Has the warehouse confirmed?']);
    assert.deepEqual(paths,[['POST','/order',undefined],['GET','/pending',undefined]]);
    assert.deepEqual(receipts.map(r=>r.event),['decision','terminal']);
    assert.equal(receipts[0].runId,receipts[1].runId);
    assert.ok(receipts[0].visitId);
    assert.equal(receipts[0].visitId,receipts[1].visitId);
    assert.deepEqual(receipts[1].skippedSlots,['then']);
    assert.equal(receipts[1].decisions,0);
    assert.equal(receipts[0].value,false);
    assert.deepEqual(samples.map(s=>s.label).sort(),['order','pending']);
  });
}

test('k6 HTTP reuses a saved false in both explicit comparisons with a single observation',
  {skip:!process.env.MINIPERF_K6_PATH,timeout:30000},async t=>{
  const paths=[],receipts=[];
  const shop=createServer((req,res)=>{
    paths.push(req.url);
    res.writeHead(200,{'Content-Type':'text/plain'}).end('Awaiting warehouse confirmation');
  }).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const request=id=>({id,request:{url:'http://127.0.0.1:'+shop.address().port+'/'+id,status:200}});
  const steps=[request('check'),{decide:{ai:'Has the warehouse confirmed?'},save:'ready'},
    {if:'${ready} == false',then:[request('hold')],else:[request('ship')]},
    {if:'${ready} === true',then:[request('buy')],else:[request('notify')]}];
  const yaml=JSON.stringify({version:1,execution:[{executor:'http',scenario:'shop'}],scenarios:{shop:{steps}}});
  const result=await runNativeApi(yaml,'k6',{allowGenerated:true,signal:t.signal,onControlReceipt:r=>receipts.push(r),
    runtime:{allowRuntime:true,maxCalls:1,provider:{async decideControl(_question,evidence){
      return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false};
    }}}});
  assert.equal(result.ok,true);
  assert.deepEqual(paths,['/check','/hold','/notify']);
  assert.deepEqual(receipts.map(r=>r.event),['decision','terminal']);
  assert.equal(receipts[0].value,false);
});

test('k6 runs an AI group alongside a deterministic group with one grant',
  {skip:!process.env.MINIPERF_K6_PATH,timeout:30000},async t=>{
  const {runNativeApiGroups}=await import('../dist/journey/api-native-groups.js');
  const paths=[];
  const shop=createServer((req,res)=>{paths.push(req.url);res.end('available');}).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const request=id=>({id,request:{url:'http://127.0.0.1:'+shop.address().port+'/'+id,status:200}});
  const scenarios={order:{steps:[request('order'),{if:{ai:'Ready?'},then:[request('ship')]}]},
    browse:{steps:[request('browse')]}};
  const yaml=JSON.stringify({version:1,execution:Object.keys(scenarios).map(scenario=>({scenario,executor:'http'})),scenarios});
  const result=await runNativeApiGroups(yaml,'k6',{signal:t.signal,allowGenerated:true,runtime:{
    allowRuntime:true,maxCalls:1,provider:{async decideControl(_,e){
      return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:true};
    }}
  }});
  assert.equal(result.ok,true);
  assert.deepEqual(result.groups.map(g=>g.runtime.passed),[1,0]);
  assert.deepEqual(paths.sort(),['/browse','/order','/ship']);
});

test('compiled native HTTP branches use fresh status without provider calls',
  {skip:!process.env.MINIPERF_K6_PATH,timeout:60000},async t=>{
  const {createServer}=await import('node:http');
  const {runLocalNativeJourney}=await import('../dist/journey/api-native-run.js');
  const seen=[]; let status=200;
  const server=createServer((req,res)=>{seen.push(req.url);res.writeHead(req.url==='/status'?status:200,{'content-type':'application/json'});res.end('{}');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const predicate={version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]};
  for(const [code,branch] of [[200,'/yes'],[201,'/no']]){
    status=code; seen.length=0;
    const yaml=JSON.stringify({version:1,execution:[{executor:'http',scenario:'shop'}],scenarios:{shop:{steps:[
      {request:{url:origin+'/status',status:code}},{if:{ai:'OK?'},then:[{request:{url:origin+'/yes',status:200}}],else:[{request:{url:origin+'/no',status:200}}]}
    ]}}});
    const receipts=[];
    const result=await runLocalNativeJourney(yaml,'k6',{allowGenerated:true,signal:t.signal,onControlReceipt:r=>receipts.push(r)},undefined,undefined,new Map([['steps[1]',predicate]]));
    assert.equal(result.ok,true);
    assert.equal(result.summary.runtimeCalls,0);
    assert.deepEqual(seen,['/status',branch]);
    assert.ok(receipts.some(r=>r.event==='decision'&&r.decisions===0));
  }
});

for(const engine of ['k6','locust','jmeter','gatling']){
  test(engine+' managed shard executes compiled HTTP control without a broker and rejects live control before traffic',
    {skip:!process.env['MINIPERF_'+engine.toUpperCase()+'_PATH']&&'Requires native '+engine,timeout:120000},async t=>{
    const {runBrokeredNativeApi}=await import('../dist/journey/api-native-run.js');
    const seen=[];
    const server=createServer((req,res)=>{seen.push(req.url);res.writeHead(200,{'content-type':'application/json'}).end('{}');}).listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const origin=`http://127.0.0.1:${server.address().port}`;
    const request=path=>({request:{url:origin+path,status:200}});
    const yaml=JSON.stringify({version:1,execution:[{executor:'http',scenario:'shop',concurrency:2,iterations:1}],scenarios:{shop:{steps:[
      request('/status'),{if:{ai:'OK?'},then:[request('/yes')],else:[request('/no')]}
    ]}}});
    const predicate={version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]};
    const options={signal:t.signal,runId:'run',runnerId:'worker',partition:{index:0,count:2},releasedAtUnixMs:Date.now(),maxCalls:0};
    await assert.rejects(runBrokeredNativeApi(yaml,engine,{...options,maxCalls:1}),/broker|grant/i);
    assert.deepEqual(seen,[]);
    const receipts=[];
    const result=await runBrokeredNativeApi(yaml,engine,{...options,onReceipt:r=>receipts.push(r)},new Map([['steps[1]',predicate]]));
    assert.equal(result.ok,true);
    assert.equal(result.summary.runtimeCalls,0);
    assert.deepEqual(seen,['/status','/yes']);
    assert.ok(receipts.some(r=>r.event==='decision'&&r.decisions===0&&r.chargeStatus==='unbilled'));
  });
}
