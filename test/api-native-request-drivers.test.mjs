// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {project,serve} from './api-intent-fixture.mjs';
import {runNativeApi} from '../dist/journey/api-native-run.js';

const intent="      - ai: {mode: runtime, action: request, instruction: 'GET BASE/orders and expect 200'}\n";
const selected=process.env.MINIPERF_TEST_HTTP_DRIVERS?.split(',');
for(const engine of ['k6','locust','jmeter','gatling']){
  if(selected&&!selected.includes(engine))continue;
  const real={timeout:60000,skip:!selected&&!process.env['MINIPERF_'+engine.toUpperCase()+'_PATH']};
  const run=(t,yaml,provider,maxCalls,sample)=>runNativeApi(yaml,engine,{signal:t.signal,allowGenerated:true,
    sample,runtime:{provider,allowRuntime:true,maxCalls}});

  test(engine+' authorizes each runtime request before sending, without counting control traffic',real,async t=>{
    const events=[],ids=new Set(),samples=[];
    const {base,log}=await serve(t,(req,res)=>{
      events.push([req.method,req.url,req.headers.authorization,req.headers['x-miniperf-attempt']]);
      res.writeHead(200).end('confirmed');
    });
    const yaml=project(intent,base).replace('iterations: 1','iterations: 2');
    const result=await run(t,yaml,{async decideRequest(instruction,{observationId,request,mode}){
      events.push([mode,instruction,request]);
      ids.add(observationId);
      return {schemaVersion:2,observationId,kind:'request',...request};
    }},2,sample=>samples.push(sample));
    assert.equal(result.ok,true);
    const grant=['request','GET '+base+'/orders and expect 200',{method:'GET',url:base+'/orders',status:200,followRedirects:false}];
    const hit=['GET','/orders',undefined,undefined];
    assert.deepEqual(events,[grant,hit,grant,hit]);
    assert.equal(ids.size,2);
    assert.deepEqual(log,[['GET','/orders',200],['GET','/orders',200]]);
    assert.equal(result.summary.runtimeCalls,2);
    assert.deepEqual(result.observed,{requests:2,failed:0});
    assert.deepEqual(result.runtime,{passed:2,failed:0,errors:0});
    assert.deepEqual(samples.map(row=>row.passed),[true,true]);
    if(engine!=='gatling')assert.deepEqual(samples.map(row=>row.responseCode),['200','200']);
  });

  test(engine+' refuses a changed URL before any target traffic',real,async t=>{
    const {base,log}=await serve(t,(_,res)=>res.writeHead(200).end('ok'));
    let calls=0;
    const ok=await run(t,project(intent,base),{async decideRequest(_,{observationId,request}){
      calls++;
      return {schemaVersion:2,observationId,kind:'request',...request,url:base+'/other'};
    }},1).then(result=>result.ok,()=>false);
    assert.equal(ok,false);
    assert.equal(calls,1);
    assert.deepEqual(log,[]);
  });

  test(engine+' evaluates an assertion only after its authorized request succeeds',real,async t=>{
    const events=[];
    const {base,log}=await serve(t,(_,res)=>{
      events.push('send');
      res.writeHead(200).end('confirmed');
    });
    const yaml=project(intent+"      - ai: {mode: runtime, action: assert, instruction: 'Is the order confirmed?'}\n",base);
    const result=await run(t,yaml,{
      async decideRequest(_,{observationId,request}){
        events.push('grant');
        return {schemaVersion:2,observationId,kind:'request',...request};
      },
      async decideApi(_,{observationId,response}){
        events.push(response.body);
        return {schemaVersion:2,observationId,kind:'assertion',outcome:'pass'};
      },
    },2);
    assert.equal(result.ok,true);
    assert.deepEqual(events,['grant','send','confirmed']);
    assert.deepEqual(log,[['GET','/orders',200]]);
    assert.equal(result.summary.runtimeCalls,2);
  });

  test(engine+' does not follow a redirect or accept it in place of the approved status',real,async t=>{
    const {base,log}=await serve(t,(_,res)=>res.writeHead(302,{Location:'/other'}).end());
    let calls=0;
    const result=await run(t,project(intent,base),{async decideRequest(_,{observationId,request}){
      calls++;
      return {schemaVersion:2,observationId,kind:'request',...request};
    }},1);
    assert.equal(result.ok,false);
    assert.equal(calls,1);
    assert.deepEqual(log,[['GET','/orders',302]]);
    assert.deepEqual(result.observed,{requests:1,failed:1});
  });
}
