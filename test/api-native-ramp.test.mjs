// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {stringify} from 'yaml';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {compileNativeApi,compileNativeShard,compilePortableApi} from '../dist/journey/api-native-export.js';
import {runNativeApi} from '@maxoperf/miniperf';

const project=(execution={},url='http://127.0.0.1:1/')=>stringify({version:1,
  execution:[{executor:'http',scenario:'books',concurrency:2,iterations:1,...execution}],
  scenarios:{books:{steps:[{id:'lookup',request:{url,status:200}}]}}});

// feature: executionKeys/rampUp
test('ramp-up is part of the reviewed schedule in either spelling',()=>{
  for(const key of ['rampUp','ramp-up']){
    assert.equal(apiNativePlan(project({[key]:'4s'})).rampUpMs,4000);
    assert.match(compileNativeApi(project({[key]:'4s'}),'k6').files['main.js'],/sleep\(4 \* /);
  }
  assert.equal(apiNativePlan(project({rampUp:0})).rampUpMs,undefined);
});

// feature: executionKeys/rampWorkers
test('schedules an engine cannot keep are rejected, never approximated',async()=>{
  for(const [execution,error] of [
    [{rampUp:'soon'},/rampUp/],[{rampUp:'2h'},/one hour/],[{duration:'30s'},/duration/],
    [{arrivalRate:5},/arrivalRate/],[{rampUp:'2s',rampWorkers:2},/rampWorkers/],
  ])assert.throws(()=>apiNativePlan(project(execution)),error);
  assert.throws(()=>compileNativeApi(project({rampUp:'1500ms'}),'jmeter'),/whole seconds/);
  assert.throws(()=>compileNativeShard(project({rampUp:'4s'}),'k6',10000,{index:0,count:2}),/rampUp/);
  for(const engine of ['k6','jmeter','locust','gatling'])
    await assert.rejects(compilePortableApi(project({rampUp:'4s'}),engine),/rampUp/,engine);
});

for(const [engine,binary] of Object.entries({k6:'K6_PATH',jmeter:'JMETER_PATH',gatling:'GATLING_PROJECT',locust:'LOCUST_PATH'})){
  test(engine+' staggers user starts across the ramp',{skip:!process.env['MINIPERF_'+binary],timeout:120000},async t=>{
    const seen=[];
    const server=createServer((req,res)=>{seen.push(performance.now());res.end('ok');});
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const url='http://127.0.0.1:'+server.address().port+'/';
    async function gap(execution){
      seen.length=0;
      const result=await runNativeApi(project(execution,url),engine,{allowGenerated:true,signal:t.signal,timeoutMs:50000});
      assert.equal(result.ok,true);
      assert.equal(seen.length,2);
      return seen[1]-seen[0];
    }
    // Two users over 6 s start 3 s apart. Without a ramp they start together.
    const ramped=await gap({rampUp:'6s'});
    assert.ok(ramped>1800&&ramped<4500,'ramped gap '+ramped);
    const together=await gap({});
    assert.ok(together<1500,'unramped gap '+together);
  });
}
