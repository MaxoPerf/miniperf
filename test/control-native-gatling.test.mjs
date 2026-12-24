// tier: integration
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {parseGatlingBinary} from '../dist/executors/classic/gatling-log.js';
import {gatlingApiExport} from '../dist/executors/load/gatling-api-export.js';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {gatlingRepo,serve,skipGatling} from './api-intent-fixture.mjs';
import {startControlHost} from './fixtures/control-host.mjs';

const request=(base,id)=>({id,request:{url:base+'/'+id,status:202}});
const branch=base=>[request(base,'order'),{if:{ai:'Has it shipped?'},then:[request(base,'receipt')],else:[request(base,'review')]}];
const exportSteps=(steps,load={})=>gatlingApiExport(apiNativePlan(stringify({
  version:1,execution:[{executor:'http',scenario:'shop',...load}],scenarios:{shop:{steps}},
})),5000);

test('Gatling exports the reviewed condition and leaves instructions on the host',()=>{
  const files=exportSteps(branch('https://shop.invalid'));
  assert.ok(files['MiniPerfRuntime.java']?.includes('/v3/control'));
  assert.ok(!JSON.stringify(files).includes('Has it shipped?'));
  assert.match(files['MiniPerfSimulation.java'],/doIf/);
});

async function compile(t,files){
  const cwd=await mkdtemp(join(tmpdir(),'gatling-control-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  for(const [name,text] of Object.entries(files))await writeFile(join(cwd,name),text);
  const jars=(await readdir(gatlingRepo,{recursive:true})).filter(name=>name.endsWith('.jar')).map(name=>join(gatlingRepo,name)).join(delimiter);
  const javaHome=process.env.MINIPERF_GATLING_JAVA_HOME||process.env.JAVA_HOME;
  const run=(command,args,env={})=>promisify(execFile)(javaHome?join(javaHome,'bin',command):command,args,
    {cwd,env:{PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd,...env},signal:t.signal,timeout:30000});
  await run('javac',['--release','11','-encoding','UTF-8','-proc:none','-cp',jars,...Object.keys(files).filter(name=>name.endsWith('.java'))]);
  return async(values,reply,protocol='3')=>{
    const token=randomBytes(32).toString('hex');
    const stop=()=>writeFileSync(join(cwd,'miniperf.stop'),'');
    const host=await startControlHost(values,{token,reply:reply&&((frame,result)=>reply(frame,result,stop))});
    try{
      const out=await mkdtemp(join(cwd,'results-'));
      const result=await run('java',['-Djava.io.tmpdir='+cwd,'-Dgatling.data.enableAnalytics=false','-Dlogback.configurationFile=logback.xml',
        '-XX:ActiveProcessorCount=2','--add-opens=java.base/java.lang=ALL-UNNAMED','-cp',cwd+delimiter+jars,
        'io.gatling.app.Gatling','-s','MiniPerfSimulation','-nr','-rf',out],
        {MINIPERF_RUNTIME_PORT:new URL(host.origin).port,MINIPERF_RUNTIME_TOKEN:token,MINIPERF_RUNTIME_PROTOCOL:protocol})
        .then(output=>({...output,code:0}),error=>error);
      assert.equal(typeof result.code,'number');
      assert.ok(!(result.stdout+result.stderr+JSON.stringify(files)).includes(token));
      return {code:result.code,frames:host.requests,samples:async()=>parseGatlingBinary(await readFile(join(out,(await readdir(out))[0],'simulation.log')))};
    }finally{await host.close();}
  };
}

test('Gatling sends only the acknowledged arm and excludes control calls from its log',
  {skip:skipGatling,timeout:120000},async t=>{
  const headers=[];
  const {base,log}=await serve(t,(req,res)=>{
    headers.push(req.headers.authorization);
    res.writeHead(202,{'Content-Type':'application/json'}).end('{"shipping":"pending","password":"private"}');
  });
  const run=await compile(t,exportSteps(branch(base)));
  const {code,frames,samples}=await run([false]);
  assert.deepEqual(log,[['GET','/order',202],['GET','/review',202]]);
  assert.equal(code,0);
  assert.deepEqual(headers,[undefined,undefined]);
  assert.deepEqual((await samples()).map(s=>s.label),['order','review']);
  assert.deepEqual(frames.map(f=>f.kind),['handshake','visit-start','observation','acknowledgement','terminal']);
  assert.deepEqual(frames[2].evidence,{status:202,body:'{"shipping":"pending"}'});
  assert.deepEqual(frames[4].skippedSlots,['then']);
  assert.equal(frames[4].bodyCount,0);
  assert.equal(frames[4].outcome,'passed');
});

test('Gatling preserves typed decisions, nested loop coordinates and measured refreshes',
  {skip:skipGatling,timeout:120000},async t=>{
  const {base,log}=await serve(t,(req,res)=>{
    res.writeHead(202,{'Content-Type':'application/json'}).end(JSON.stringify({seen:req.url}));
  });
  const req=id=>request(base,id);
  const poll={maxAttempts:2,timeout:'10s',interval:'10ms',refresh:{url:base+'/fresh'}};
  const run=await compile(t,exportSteps([
    req('order'),{decide:{ai:'Ready?'},save:'ready'},
    {if:'${ready}',then:[req('wrong')],else:[req('state'),{
      switch:{ai:'Which state?'},cases:{ready:[req('sent')],pending:[
        {repeat:2,until:{ai:'Done?'},timeout:'10s',interval:'10ms',refresh:{url:base+'/done'},do:[
          {waitFor:{ai:'Ready?',...poll}},req('page'),
        ]},
      ]},
    }]},
    {if:'${ready}',then:[req('never')]},
    {while:{ai:'More?'},...poll,steps:[req('extra')]},
  ]));
  const {code,frames,samples}=await run([false,'pending',false,true,false,true,true,false]);
  assert.equal(code,0);
  assert.deepEqual(log.map(r=>r[1]),['/order','/state','/fresh','/fresh','/page','/done','/fresh','/page','/done','/fresh']);
  assert.deepEqual(frames.filter(f=>f.kind==='visit-start').map(f=>f.loop),[[],[],[],[1],[2],[]]);
  assert.deepEqual(frames.filter(f=>f.kind==='terminal').map(f=>[f.bodyCount,f.skippedSlots]),[
    [0,[]],[0,[]],[0,[]],[2,[]],[0,['cases.ready']],[0,['steps']],
  ]);
  assert.deepEqual(frames.filter(f=>f.kind==='observation').map(f=>[f.attempt,JSON.parse(f.evidence.body).seen]),[
    [1,'/order'],[1,'/state'],[1,'/fresh'],[2,'/fresh'],[1,'/done'],[1,'/fresh'],[2,'/done'],[1,'/fresh'],
  ]);
  assert.equal((await samples()).length,log.length);
});

test('Gatling generates native loops with a measured refresh even without request leaves',()=>{
  const files=exportSteps([{waitFor:{ai:'Ready?',maxAttempts:2,timeout:'20s',refresh:{url:'https://shop.invalid/status'}}}]);
  assert.match(files['MiniPerfSimulation.java'],/MiniPerfRuntime.refresh/);
  assert.match(files['MiniPerfSimulation.java'],/asLongAs/);
});

test('MiniPerf reconciles repeated Gatling refresh labels, saved choices and a selected legacy assertion',
  {skip:skipGatling,timeout:120000},async t=>{
  const {runNativeApi}=await import('../dist/journey/api-native-run.js');
  const headers=[];
  const {base,log}=await serve(t,(req,res)=>{
    headers.push(req.headers['x-fixture']);
    res.writeHead(202,{'Content-Type':'text/plain'}).end('pending');
  });
  const steps=[
    {waitFor:{ai:'Ready?',maxAttempts:2,timeout:'20s',interval:'10ms',refresh:{url:base+'/status'}}},
    request(base,'order'),{decide:{ai:'State?',choices:['ready','pending']},save:'state'},
    {if:{actual:'${state}',equals:'pending'},then:[
      request(base,'review'),{id:'reviewed',mode:'runtime',ai:'Review pending?'},
    ],else:[request(base,'wrong')]},
    {if:'${state} == "ready"',then:[request(base,'never')]},
  ];
  const yaml=stringify({version:1,execution:[{executor:'http',scenario:'shop'}],headers:{'X-Fixture':'public'},
    scenarios:{shop:{steps}}});
  const samples=[],calls=[],values=[false,true,'pending'];
  const result=await runNativeApi(yaml,'gatling',{signal:t.signal,allowGenerated:true,sample:row=>samples.push(row),
    runtime:{allowRuntime:true,maxCalls:4,provider:{
      async decideControl(question,{observationId}){
        calls.push(question);
        return {schemaVersion:3,kind:'decision',observationId,value:values.shift()};
      },
      async decideApi(question,{observationId}){
        calls.push(question);
        return {schemaVersion:2,kind:'assertion',observationId,outcome:'pass'};
      },
    }},
  });
  assert.equal(result.ok,true);
  assert.deepEqual(result.observed,{requests:4,failed:0});
  assert.deepEqual(calls,['Ready?','Ready?','State?','Review pending?']);
  assert.deepEqual(log.map(r=>r[1]),['/status','/status','/order','/review']);
  assert.deepEqual(headers,Array(4).fill('public'));
  assert.deepEqual(samples.map(row=>row.label),['steps[0]','steps[0]','order','review']);
});

test('Gatling stops before traffic on negotiation failure and before the next effect on invalid replies',
  {skip:skipGatling,timeout:120000},async t=>{
  const {base,log}=await serve(t,(_,res)=>res.writeHead(202).end('pending'));
  const run=await compile(t,exportSteps([...branch(base),request(base,'later')]));
  for(const [kind,corrupt,expected] of [
    ['protocol',undefined,[]],
    ['handshake',result=>({...result,surplus:true}),[]],
    ['observation',result=>({...result,value:'false'}),['/order']],
    ['observation',result=>({...result,observationId:'stale'}),['/order']],
    ['acknowledgement',()=>({}),['/order']],
    ['terminal',()=>({}),['/order','/receipt']],
  ]){
    log.length=0;
    const {code}=await run([true],(frame,result)=>frame.kind===kind?corrupt(result):result,kind==='protocol'?'2':'3');
    assert.notEqual(code,0,kind);
    assert.deepEqual(log.map(r=>r[1]),expected,kind);
  }
  log.length=0;
  const drained=await run([true],(frame,result,stop)=>{
    if(frame.kind==='acknowledgement')stop();
    return result;
  });
  assert.deepEqual(log.map(r=>r[1]),['/order']);
  assert.ok(!drained.frames.some(f=>f.outcome==='passed'));
});

test('Gatling isolates each decision by global user and iteration',
  {skip:skipGatling,timeout:120000},async t=>{
  const {base,log}=await serve(t,(_,res)=>res.writeHead(202).end('pending'));
  const plan=apiNativePlan(stringify({version:1,execution:[{executor:'http',scenario:'shop',concurrency:2,iterations:2}],
    scenarios:{shop:{steps:branch(base)}}}));
  const run=await compile(t,gatlingApiExport({...plan,shard:{index:1,count:3}},5000));
  const {code,frames}=await run([false,true,false,true]);
  assert.equal(code,0);
  const visits=frames.filter(f=>f.kind==='visit-start');
  assert.deepEqual(visits.map(f=>[f.user,f.iteration]).sort(),[[2,1],[2,2],[5,1],[5,2]]);
  assert.equal(new Set(visits.map(f=>f.visitId)).size,4);
  assert.deepEqual(log.map(r=>r[1]).sort(),['/order','/order','/order','/order','/receipt','/receipt','/review','/review']);
});

test('Gatling allows the last true while body before reporting exhaustion and sends no later mutation',
  {skip:skipGatling,timeout:120000},async t=>{
  let failLastBody=false, bodies=0;
  const {base,log}=await serve(t,(req,res)=>{
    const failed=req.url==='/once' && ++bodies===2 && failLastBody;
    res.writeHead(failed?503:202).end('pending');
  });
  const run=await compile(t,exportSteps([
    {while:{ai:'Next?'},maxAttempts:2,timeout:'10s',interval:'10ms',refresh:{url:base+'/status'},
      steps:[{request:{method:'POST',url:base+'/once',status:202}}]},
    request(base,'later'),
  ]));
  for (const fail of [true,false]) {
    failLastBody=fail;
    bodies=0;
    log.length=0;
    const {code,frames}=await run([true,true]);
    assert.notEqual(code,0);
    assert.deepEqual(log.map(r=>r[1]),['/status','/once','/status','/once']);
    const terminal=frames.at(-1);
    assert.equal(terminal.outcome,'operational_failure');
    assert.equal(terminal.bodyCount,2);
    assert.equal(terminal.exhausted,fail?undefined:true);
  }
});

test('Gatling bounds an interval by the visit deadline and never repeats the initiating POST',
  {skip:skipGatling,timeout:120000},async t=>{
  const {base,log}=await serve(t,(_,res)=>res.writeHead(202).end('pending'));
  const run=await compile(t,exportSteps([
    {request:{method:'POST',url:base+'/start',status:202}},
    {waitFor:{ai:'Next?',maxAttempts:2,timeout:'1s',interval:'10s',refresh:{method:'HEAD',url:base+'/state'}}},
    request(base,'later'),
  ]));
  const {code,frames}=await run([false,true]);
  assert.notEqual(code,0);
  assert.deepEqual(log,[['POST','/start',202],['HEAD','/state',202]]);
  assert.equal(frames.at(-1).outcome,'operational_failure');
  assert.equal(frames.filter(frame=>frame.kind==='observation').length,1);
});

test('Gatling reports the unselected slot when a selected branch fails',
  {skip:skipGatling,timeout:240000},async t=>{
  for (const [value,failed,skipped] of [[true,'receipt','else'],[false,'review','then']]) {
    const fixture=await serve(t,(req,res)=>res.writeHead(req.url==='/'+failed?500:202,{'Content-Type':'application/json'}).end('{}'));
    const run=await compile(t,exportSteps(branch(fixture.base)));
    const {frames}=await run([value]);
    const terminal=frames.find(f=>f.kind==='terminal');
    assert.equal(terminal.outcome,'operational_failure');
    assert.deepEqual(terminal.skippedSlots,[skipped]);
  }
  for (const [value,skipped] of [['ready','cases.pending'],['pending','cases.ready']]) {
    const fixture=await serve(t,(req,res)=>res.writeHead(req.url==='/order'?202:500,{'Content-Type':'application/json'}).end('{}'));
    const run=await compile(t,exportSteps([request(fixture.base,'order'),{switch:{ai:'State?'},cases:{ready:[request(fixture.base,'a')],pending:[request(fixture.base,'b')]}}]));
    const {frames}=await run([value]);
    const terminal=frames.find(f=>f.kind==='terminal');
    assert.equal(terminal.outcome,'operational_failure');
    assert.deepEqual(terminal.skippedSlots,[skipped]);
  }
});

test('Gatling refuses credential header echoes and numeric echoes of private fields',
  {skip:skipGatling,timeout:240000},async t=>{
  for(const [headers,body] of [
    [{'X-Auth':'sensitive-auth-value'},'{"receipt":"sensitive-auth-value"}'],
    [{'X-CSRF':'sensitive-csrf-value'},'{"receipt":"sensitive-csrf-value"}'],
    [{},'{"password":"84726391","receipt":84726391}'],
    [{},'{"password":84726391,"receipt":"84726391"}'],
  ]){
    const {base}=await serve(t,(_req,res)=>res.writeHead(202,{'Content-Type':'application/json',...headers}).end(body));
    const run=await compile(t,exportSteps(branch(base)));
    const {frames}=await run([true]);
    assert.equal(frames.some(f=>f.kind==='observation'),false);
  }
});

for (const stalled of ['refresh','body']) {
  test('Gatling cancels a stalled '+stalled+' at the enclosing visit deadline',
    {skip:skipGatling,timeout:60000},async t=>{
    const paths=[];
    let closedAfter;
    const {base}=await serve(t,(req,res)=>{
      paths.push(req.url);
      if(req.url!=='/stall')return res.writeHead(202).end('pending');
      const start=performance.now();
      const timer=setTimeout(()=>res.writeHead(202).end('late'),5000);
      res.once('close',()=>{clearTimeout(timer);closedAfter=performance.now()-start;});
    });
    const nested=stalled==='refresh'
      ? {waitFor:{ai:'Ready?',maxAttempts:2,timeout:'20s',refresh:{url:base+'/stall'}}}
      : {repeat:2,until:{ai:'Done?'},timeout:'20s',refresh:{url:base+'/inner'},do:[request(base,'stall')]};
    const run=await compile(t,exportSteps([
      {repeat:2,until:{ai:'Finished?'},timeout:'1s',refresh:{url:base+'/outer'},do:[nested]},
      request(base,'later'),
    ]));
    const {code,frames,samples}=await run([]);
    assert.notEqual(code,0);
    assert.deepEqual(paths,['/stall']);
    assert.ok(closedAfter<2500,'stalled connection lasted '+closedAfter+' ms');
    const rows=await samples();
    assert.equal(rows.length,1);
    assert.equal(rows[0].passed,false);
    assert.ok(rows[0].elapsedMs<2500);
    assert.deepEqual(frames.filter(f=>f.kind==='terminal').map(f=>f.outcome),
      ['operational_failure','operational_failure']);
  });
}

test('MiniPerf classifies a real Gatling wait that exhausts its observations',
  {skip:skipGatling,timeout:120000},async t=>{
  const {runNativeApi}=await import('../dist/journey/api-native-run.js');
  const {base,log}=await serve(t,(_,res)=>res.writeHead(202).end('pending'));
  const yaml=stringify({version:1,execution:[{executor:'http',scenario:'shop'}],scenarios:{shop:{steps:[
    {waitFor:{ai:'Ready?',maxAttempts:1,timeout:'10s',refresh:{url:base+'/status'}}},
    request(base,'later'),
  ]}}});
  const terminals=[];
  const ok=await runNativeApi(yaml,'gatling',{
    signal:t.signal,allowGenerated:true,
    onControlReceipt:row=>{if(row.event==='terminal')terminals.push(row.reasonCode);},
    runtime:{allowRuntime:true,maxCalls:1,provider:{
      async decideControl(_question,{observationId}){return {schemaVersion:3,kind:'decision',observationId,value:false};},
    }},
  }).then(result=>result.ok,()=>false);
  assert.equal(ok,false);
  assert.deepEqual(log,[['GET','/status',202]]);
  assert.deepEqual(terminals,['RUNTIME_AI_ATTEMPTS_EXHAUSTED']);
});
