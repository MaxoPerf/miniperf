// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {stringify} from 'yaml';
import {runNativeApi,startApiRuntimeBridge} from '@maxoperf/miniperf';

const reply=(observationId,extra={})=>({kind:'assertion',schemaVersion:2,observationId,outcome:'pass',...extra});
// Each fault answers one decision. None of them may ever count as a pass.
const faults={
  'provider rate limit':{reason:'RUNTIME_AI_PROVIDER_UNAVAILABLE',
    decide:()=>{throw Object.assign(Error('429 Too Many Requests'),{code:'rate_limited'});}},
  'malformed response':{reason:'RUNTIME_AI_PROVIDER_UNAVAILABLE',decide:()=>'{"outcome":"pass"'},
  'stale reply':{reason:'RUNTIME_AI_TARGET_CHANGED',decide:()=>reply('00000000-0000-4000-8000-000000000000')},
  'disconnected runtime':{reason:'RUNTIME_AI_PROVIDER_UNAVAILABLE',
    decide:()=>Promise.reject(Object.assign(Error('socket hang up'),{code:'ECONNRESET'}))},
  'slow provider':{reason:'RUNTIME_AI_TIMEOUT',decide:()=>new Promise(()=>{}),timeoutMs:500},
};

test('a token from an earlier bridge is refused without a model call',async t=>{
  let calls=0;
  const start=async()=>{
    const bridge=await startApiRuntimeBridge({allowRuntime:true,signal:new AbortController().signal,
      parallelism:1,maxCalls:1,maxCallsPerUser:1,steps:[{scenario:'default',stepId:'ok',instruction:'Accepted?'}],
      provider:{decideApi(_,evidence){calls++;return reply(evidence.observationId);}}});
    t.after(()=>bridge.close());
    return bridge;
  };
  const stale=(await start()).environment.MINIPERF_RUNTIME_TOKEN;
  const {environment}=await start();
  const response=await fetch('http://127.0.0.1:'+environment.MINIPERF_RUNTIME_PORT+'/evaluate',{method:'POST',
    headers:{authorization:'Bearer '+stale,'content-type':'application/json'},
    body:JSON.stringify({scenario:'default',stepId:'ok',vu:1,iteration:0,status:200,body:'yes'})});
  assert.equal(response.status,403);
  assert.equal(calls,0);
});

for(const [engine,binary] of Object.entries({k6:'K6_PATH',jmeter:'JMETER_PATH',gatling:'GATLING_PROJECT',locust:'LOCUST_PATH'})){
  for(const [name,fault] of Object.entries(faults)){
    test(engine+' never passes on a '+name,{skip:!process.env['MINIPERF_'+binary]&&!(engine==='gatling'&&process.env.MINIPERF_GATLING_PATH),timeout:120000},async t=>{
      const paths=[];
      const server=createServer((req,res)=>{paths.push(req.url);res.end('scheduled');});
      server.listen(0,'127.0.0.1');await once(server,'listening');
      t.after(()=>{server.closeAllConnections();server.close();});
      const url='http://127.0.0.1:'+server.address().port;
      const yaml=stringify({version:1,execution:[{executor:'http',scenario:'books',concurrency:1,iterations:1}],
        scenarios:{books:{steps:[{request:{url:url+'/first',status:200}},
          {id:'checked',ai:{mode:'runtime',action:'assert',instruction:'Scheduled?'}},
          {request:{url:url+'/dependent',status:200}}]}}});
      const receipts=[];
      const outcome=await runNativeApi(yaml,engine,{allowGenerated:true,signal:t.signal,timeoutMs:80000,
        runtime:{allowRuntime:true,maxCalls:1,timeoutMs:fault.timeoutMs,onReceipt:r=>receipts.push(r),
          provider:{decideApi:fault.decide}}}).then(result=>result,error=>({error}));
      assert.notEqual(outcome.ok,true,JSON.stringify(outcome));
      assert.deepEqual(receipts.map(r=>[r.outcome,r.reasonCode]),[['operational_failure',fault.reason]]);
      assert.deepEqual(paths,['/first']);
    });
  }
}
