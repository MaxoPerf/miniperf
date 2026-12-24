// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {stringify} from 'yaml';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expandNativeApi} from '../dist/journey/api-native-flows.js';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {compileNativeApi,compilePortableApi} from '../dist/journey/api-native-export.js';
import {previewApiIntent,runNativeApi} from '@maxoperf/miniperf';

const project=(request={},scenario={},url='http://127.0.0.1:1/',steps=1)=>stringify({version:1,
  execution:[{executor:'http',scenario:'books',concurrency:1,iterations:1}],
  scenarios:{books:{...scenario,steps:Array.from({length:steps},(_,i)=>({id:'s'+i,request:{url,status:200,...request}}))}}});
const engines=['k6','jmeter','locust','gatling'];

// feature: scenarioKeys/thinkTime
test('think time comes from the request or the scenario default',()=>{
  const read=(...args)=>apiNativePlan(project(...args)).steps[0].thinkTimeMs;
  assert.equal(read({'think-time':'2s'}),2000);
  assert.equal(read({thinkTime:'250ms'},{'think-time':'9s'}),250);
  assert.equal(read({},{thinkTime:1}),1000);
  assert.equal(read({thinkTime:0},{'think-time':'9s'}),undefined);
  assert.equal(read(),undefined);
  for(const [value,ms] of [['16.1s',16100],[16.1,16100],['2.01s',2010],['1.005s',1005]])
    assert.equal(read({thinkTime:value}),ms,String(value));
  for(const bad of ['soon','2h','1500us','${pause}',-1])
    assert.throws(()=>apiNativePlan(project({thinkTime:bad})),/think/i,String(bad));
  assert.throws(()=>apiNativePlan(project({thinkTime:'1s','think-time':'1s'})),/both/);
});

test('a scenario think time survives flow expansion',t=>{
  const root=mkdtempSync(join(tmpdir(),'think-flow-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'flows'));
  writeFileSync(join(root,'flows/one.yaml'),'steps:\n  - request: {url: "http://127.0.0.1:1/", status: 200}\n');
  for(const key of ['think-time','thinkTime']){
    const yaml=project({},{[key]:'1s'}).replace(/steps:[^]*$/,'steps:\n      - use: one\n');
    assert.equal(apiNativePlan(expandNativeApi(yaml,root).yaml).steps[0].thinkTimeMs,1000);
    assert.match(compileNativeApi(expandNativeApi(yaml,root).yaml,'k6').files['main.js'],/sleep\(/);
  }
});

test('think time follows the last runtime follow-up',()=>{
  const origin='https://shop.example';
  const yaml=stringify({version:1,execution:[{executor:'http',scenario:'a'}],scenarios:{a:{steps:[
    {id:'list',request:{url:origin+'/x',status:200,'think-time':'1500ms'}},
    {id:'open',ai:{mode:'runtime',action:'act',instruction:'Open',allow:{origins:[origin],calls:1}}},
  ]}}});
  const file=(engine,name)=>compileNativeApi(yaml,engine).files[name];
  const order=(text,first,then)=>assert.ok(text.indexOf(first)>=0&&text.indexOf(first)<text.lastIndexOf(then),then);
  order(file('k6','main.js'),'runChecks(step, response);','sleep(step.thinkTime / 1000)');
  order(file('locust','locustfile.py'),'self.follow(step["origin"]','time.sleep(step["thinkTime"] / 1000)');
  order(file('jmeter','main.jmx'),'${mp_next_url}','Think time after list');
  order(file('gatling','MiniPerfSimulation.java'),'doSwitch("#{__miniperf_next}")','flow = flow.pause(java.time.Duration.ofMillis(1500L));');
});

test('every native target pauses after the request',async()=>{
  const yaml=project({thinkTime:'1500ms'},{},undefined,2);
  const file=(engine,name)=>compileNativeApi(yaml,engine).files[name];
  assert.match(file('k6','main.js'),/sleep\(step\.thinkTime \/ 1000\)/);
  assert.match(file('k6','main.js'),/import \{ check, fail, sleep \} from 'k6'/);
  assert.match(file('k6','main.js'),/maxDuration: '723s'/);
  assert.match(file('locust','locustfile.py'),/time\.sleep\(step\["thinkTime"\] \/ 1000\)/);
  assert.match(file('locust','locustfile.py'),/^import time$/m);
  assert.equal(file('jmeter','main.jmx').match(/name="ActionProcessor\.duration">1500</g).length,2);
  assert.equal(file('gatling','MiniPerfSimulation.java').match(/\.pause\(java\.time\.Duration\.ofMillis\(1500L\)\);/g).length,2);
  for(const engine of engines){
    await assert.rejects(compilePortableApi(yaml,engine),/think time/,engine);
    assert.doesNotMatch(Object.values(compileNativeApi(project(),engine).files).join(''),
      /thinkTime|ActionProcessor|\.pause\(/,engine);
  }
});

test('HEAD and PATCH compile for every native target and from API intent',()=>{
  for(const [method,extra] of [['HEAD',{}],['PATCH',{json:{stock:1}}]]){
    const yaml=project({method,...extra});
    assert.equal(apiNativePlan(yaml).steps[0].method,method);
    for(const engine of engines)compileNativeApi(yaml,engine);
    const intent=previewApiIntent(project({},{}).replace(/steps:[^]*$/,
      'steps:\n      - ai: '+method+' https://example.org/books/1 expecting 200\n'));
    assert.equal(apiNativePlan(intent.yaml).steps[0].method,method);
  }
  assert.throws(()=>apiNativePlan(project({method:'HEAD',body:'x'})),/body/);
  assert.throws(()=>apiNativePlan(project({method:'TRACE'})),/method/);
});

for(const [engine,binary] of Object.entries({k6:'K6_PATH',jmeter:'JMETER_PATH',gatling:'GATLING_PROJECT',locust:'LOCUST_PATH'})){
  test(engine+' waits the think time and sends PATCH and HEAD',{skip:!process.env['MINIPERF_'+binary],timeout:120000},async t=>{
    const seen=[];
    const server=createServer((req,res)=>{seen.push([req.method,performance.now()]);req.resume();res.end('ok');});
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const url='http://127.0.0.1:'+server.address().port+'/';
    for(const method of ['PATCH','HEAD']){
      seen.length=0;
      const result=await runNativeApi(project({method,thinkTime:'2s'},{},url,2),engine,
        {allowGenerated:true,signal:t.signal,timeoutMs:50000});
      assert.equal(result.ok,true);
      assert.deepEqual(seen.map(row=>row[0]),[method,method]);
      assert.ok(seen[1][1]-seen[0][1]>1800,'gap '+(seen[1][1]-seen[0][1]));
    }
  });

  test(engine+' waits the think time after a runtime follow-up',{skip:!process.env['MINIPERF_'+binary],timeout:120000},async t=>{
    const seen=[];
    const server=createServer((req,res)=>{seen.push([req.url,performance.now()]);res.setHeader('content-type','application/json');res.end('{}');});
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const origin='http://127.0.0.1:'+server.address().port;
    const yaml=stringify({version:1,execution:[{executor:'http',scenario:'a'}],scenarios:{a:{steps:[
      {id:'list',request:{url:origin+'/list',status:200,'think-time':'2s'}},
      {id:'open',ai:{mode:'runtime',action:'act',instruction:'Open the item',allow:{origins:[origin],calls:1}}},
      {id:'last',request:{url:origin+'/last',status:200}},
    ]}}});
    const provider={decideApi:(_,{observationId})=>({schemaVersion:2,observationId,kind:'request',method:'GET',url:origin+'/item'})};
    const result=await runNativeApi(yaml,engine,{allowGenerated:true,signal:t.signal,timeoutMs:50000,
      runtime:{allowRuntime:true,maxCalls:1,provider}});
    assert.equal(result.ok,true);
    assert.deepEqual(seen.map(row=>row[0]),['/list','/item','/last']);
    assert.ok(seen[2][1]-seen[1][1]>1800,'gap '+(seen[2][1]-seen[1][1]));
  });
}
