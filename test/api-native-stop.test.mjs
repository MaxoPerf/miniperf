// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createServer as unix} from 'node:net';
import {createInterface} from 'node:readline';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {runNativeApi} from '@maxoperf/miniperf';
import {executeNativeJourney} from '../dist/journey/native-journey.js';
import {gatlingBinaryReader} from '../dist/executors/classic/gatling-log.js';
import {runtimeNode} from '../dist/journey/runtime-step.js';

const project=(execution={},step={})=>stringify({version:1,
  execution:[{executor:'http',scenario:'books',concurrency:1,iterations:2,...execution}],
  scenarios:{books:{steps:[{id:'lookup',request:{url:'http://127.0.0.1:1/',status:200},...step}]}}});

// Stand-ins for the engines: report one request, then run until they are told to stop.
const k6Point=`const fs=require('fs');
const out=process.argv.join(' ').match(/json=(\\S+)/)[1];
const point=(metric,value,tags)=>JSON.stringify({type:'Point',metric,data:{time:new Date().toISOString(),value,tags}})+'\\n';
fs.appendFileSync(out,point('http_req_duration',5,{name:'lookup',status:'200',expected_response:'true'})+
  point('checks',1,{check:'lookup HTTP 200'}));`;
const engines={
  k6:['MINIPERF_K6_PATH',k6Point+`
process.on('SIGTERM',()=>{fs.appendFileSync(out,'{"type":"Po');process.exit(105);});`],
  jmeter:['MINIPERF_JMETER_PATH',`const fs=require('fs');
fs.appendFileSync('results.jtl','<testResults version="1.2">\\n<httpSample t="5" ts="'+Date.now()+'" s="true" lb="lookup" rc="200"/>\\n<httpSample t="5"');
process.on('SIGTERM',()=>process.exit(143));`],
  locust:['MINIPERF_LOCUST_PATH',`const fs=require('fs');
const row=Buffer.alloc(21);
row.writeBigUInt64BE(BigInt(Date.now()));row.writeDoubleBE(5,8);row.writeUInt16BE(200,18);row[20]=1;
fs.appendFileSync(process.env.MINIPERF_LOCUST_SAMPLES,Buffer.concat([row,row.subarray(0,7)]));
process.on('SIGTERM',()=>process.exit(1));`],
};

async function engine(t,variable,source){
  const cwd=await mkdtemp(join(tmpdir(),'native-stop-'));
  const path=join(cwd,'engine');
  await writeFile(path,'#!'+process.execPath+'\n'+source+'\nsetInterval(()=>{},1000);\n',{mode:0o700});
  const before=process.env[variable];
  process.env[variable]=path;
  t.after(async()=>{
    if(before===undefined)delete process.env[variable];else process.env[variable]=before;
    await rm(cwd,{recursive:true,force:true});
  });
}

const posix={skip:process.platform==='win32',timeout:45000};

// JMeter's users finish their request when asked to shut down. A SIGTERM would
// close the results file under them.
test('jmeter is asked to shut down and keeps the request finished after that',{...posix},async t=>{
  await engine(t,'MINIPERF_JMETER_PATH',`const fs=require('fs');
const port=+process.argv.join(' ').match(/nongui\\.port=(\\d+)/)[1];
const sample='<httpSample t="5" ts="'+Date.now()+'" s="true" lb="lookup" rc="200"/>\\n';
const socket=require('dgram').createSocket('udp4').on('message',message=>{
  if(String(message)!=='Shutdown')return;
  fs.appendFileSync('results.jtl',sample+'</testResults>\\n');process.exit(0);
});
socket.bind(port,'127.0.0.1',()=>fs.appendFileSync('results.jtl','<testResults version="1.2">\\n'+sample));
process.on('SIGTERM',()=>process.exit(143));`);
  const drain=new AbortController(),rows=[];
  const result=await runNativeApi(project(),'jmeter',{allowGenerated:true,signal:t.signal,drainSignal:drain.signal,
    sample:row=>{rows.push(row);drain.abort();}});
  assert.deepEqual([result.drained,result.observed,rows.length],[true,{requests:2,failed:0},2]);
});

// Gatling buffers its log: the second request reaches disk only when the engine
// stops itself. SIGTERM ends this stand-in, like Gatling, without writing it.
async function gatlingEngine(t,{obeys=true}={}){
  const home=await mkdtemp(join(tmpdir(),'native-stop-'));
  await mkdir(join(home,'bin'));
  const program=(path,source)=>writeFile(join(home,path),'#!'+process.execPath+'\n'+source,{mode:0o700});
  await program('mvn',`const out=process.argv.find(a=>a.startsWith('-Dmdep.outputFile=')).split('=')[1];
require('fs').writeFileSync(out,require('path').resolve('fixture.jar'));`);
  await program('bin/javac','');
  await program('bin/java',`const fs=require('fs');
const int=n=>{const b=Buffer.alloc(4);b.writeInt32BE(n);return b;};
const text=s=>s?Buffer.concat([int(s.length),Buffer.from(s),Buffer.from([0])]):int(0);
const start=Buffer.alloc(8);start.writeBigInt64BE(BigInt(Date.now()));
const row=(index,label)=>Buffer.concat([Buffer.from([1]),int(0),int(index),label?text(label):Buffer.alloc(0),
  int(1),int(2),Buffer.from([1]),int(index<0?-2:2),index<0?Buffer.alloc(0):int(0)]);
fs.mkdirSync('results/run');
const log='results/run/simulation.log';
fs.writeFileSync(log,Buffer.concat([Buffer.from([0]),text('3.13.5'),text('a'),start,text(''),int(0),int(0),row(1,'lookup')]));
setInterval(()=>{if(${obeys}&&fs.existsSync('miniperf.stop')){fs.appendFileSync(log,row(-1));process.exit(2);}},50);`);
  const set={MINIPERF_GATLING_PATH:join(home,'mvn'),MINIPERF_GATLING_MAVEN_REPOSITORY:home,MINIPERF_GATLING_JAVA_HOME:home};
  const before=Object.fromEntries(Object.keys(set).map(name=>[name,process.env[name]]));
  Object.assign(process.env,set);
  t.after(async()=>{
    for(const [name,value] of Object.entries(before))
      if(value===undefined)delete process.env[name];else process.env[name]=value;
    await rm(home,{recursive:true,force:true});
  });
}

test('gatling writes its buffered results on a graceful stop',posix,async t=>{
  await gatlingEngine(t);
  const drain=new AbortController(),rows=[];
  const result=await runNativeApi(project(),'gatling',{allowGenerated:true,signal:t.signal,drainSignal:drain.signal,
    sample:row=>{rows.push(row);drain.abort();}});
  assert.deepEqual([result.drained,result.ok,result.observed],[true,true,{requests:2,failed:0}]);
  assert.equal(rows.length,2);
});

test('gatling writes its buffered results at the run deadline and fails the run',posix,async t=>{
  await gatlingEngine(t);
  const rows=[];
  await assert.rejects(runNativeApi(project(),'gatling',{allowGenerated:true,signal:t.signal,timeoutMs:3000,
    sample:row=>rows.push(row)}),/run deadline/);
  assert.equal(rows.length,2);
});

test('gatling fails a stop that lost its buffered results',posix,async t=>{
  await gatlingEngine(t,{obeys:false});
  const drain=new AbortController();
  await assert.rejects(runNativeApi(project(),'gatling',{allowGenerated:true,signal:t.signal,drainSignal:drain.signal,
    sample:()=>drain.abort()}),/did not stop in time.*lost/);
});

// A k6 stand-in that asks the bridge for decisions and is stopped while waiting.
const bridgeEngine=k6Point+`
process.on('SIGTERM',()=>process.exit(105));
const ask=(vu,iteration)=>fetch('http://127.0.0.1:'+process.env.MINIPERF_RUNTIME_PORT+'/v2/evaluate',{method:'POST',
  headers:{'content-type':'application/json',authorization:'Bearer '+process.env.MINIPERF_RUNTIME_TOKEN,
    'x-miniperf-attempt':require('crypto').randomBytes(16).toString('hex')},
  body:JSON.stringify({stepId:'checked',scenario:'books',vu,iteration,status:200,body:'{}'})});
`;
const checked=(users=1)=>project({concurrency:users,iterations:2})+
  '      - id: checked\n        ai: {mode: runtime, action: assert, instruction: Was it found?}\n';
const journey=(users=1)=>({steps:parse(checked(users)).scenarios.books.steps,driver:'k6',name:'books',concurrency:users,pacing:{iterations:2},
  runtimeNodes:new Map([['checked',{stepId:'checked'}]])});
const writer={async add(){},async flushBefore(){}};
const verdict=(evidence,outcome='pass')=>({schemaVersion:2,kind:'assertion',outcome,observationId:evidence.observationId});

async function drainedJourney(t,{users=1,source,assignment,provider,drain}){
  await engine(t,'MINIPERF_K6_PATH',bridgeEngine+source);
  const receipts=[];
  const report=await executeNativeJourney(journey(users),checked(users),assignment,
    {signal:t.signal,drainSignal:drain.signal,provider,directory:'unused'},writer,receipts);
  return {report,reasons:receipts.map(row=>JSON.parse(row).reasonCode).sort()};
}

test('a drain with a local decision in flight does not fail the journey',posix,async t=>{
  const drain=new AbortController();
  let calls=0;
  const {report,reasons}=await drainedJourney(t,{drain,source:'ask(1,0).then(()=>ask(1,1));',
    provider:{decideApi(_,evidence){
      if(!calls++)return Promise.resolve(verdict(evidence));
      drain.abort();
      return new Promise(()=>{});
    }}});
  assert.equal(report.drained,true);
  assert.deepEqual(reasons,['RUNTIME_AI_CANCELLED','assertion_passed']);
});

test('a real provider failure still fails a drained journey',posix,async t=>{
  const drain=new AbortController();
  await assert.rejects(drainedJourney(t,{drain,source:'ask(1,0);',provider:{async decideApi(){
    setTimeout(()=>drain.abort(),200);
    throw Error('provider is down');
  }}}),/journey failed/);
});

test('a drain with a brokered decision in flight does not fail the journey',
  {skip:process.platform!=='linux',timeout:45000},async t=>{
  const drain=new AbortController(),node=runtimeNode('books','steps[1]','assert','http');
  const root=await mkdtemp(join(tmpdir(),'mp-s-'));
  const broker={path:join(root,'s'),handshake:randomBytes(32).toString('hex')};
  const sockets=new Set();
  let calls=0;
  const server=unix(socket=>{
    sockets.add(socket);
    socket.on('error',()=>socket.destroy());
    createInterface({input:socket}).on('error',()=>{}).on('line',line=>{
      const frame=JSON.parse(line),send=value=>socket.write(JSON.stringify(value)+'\n');
      if(frame.operation==='complete')return send({accepted:true});
      if(frame.operation!=='evaluate')return send({schemaVersion:2,runId:'run',runnerId:'worker',
        node:{id:node.stepId,mode:'assert',op:'assert',refs:[],origins:['http://127.0.0.1:1']}});
      if(calls++)return drain.abort();
      send({decision:verdict(frame.body.observation)});
    });
  });
  server.listen(broker.path);await once(server,'listening');
  t.after(async()=>{
    for(const socket of sockets)socket.destroy();
    server.close();
    await rm(root,{recursive:true,force:true});
  });
  const {report,reasons}=await drainedJourney(t,{drain,source:'ask(1,0).then(()=>ask(1,1));',
    assignment:{runId:'run',runnerId:'worker',broker,nativeApiEngine:'k6'}});
  assert.equal(report.drained,true);
  assert.deepEqual(reasons,['RUNTIME_AI_CANCELLED','assertion_passed']);
});

test('a drain cancels queued decisions without failing the run',posix,async t=>{
  await engine(t,'MINIPERF_K6_PATH',bridgeEngine+'ask(1,0);ask(2,0);');
  const drain=new AbortController(),reasons=[];
  const result=await runNativeApi(checked(2),'k6',{allowGenerated:true,signal:t.signal,drainSignal:drain.signal,
    runtime:{allowRuntime:true,maxCalls:4,concurrency:1,provider:{decideApi(){
      // Leave time for the second request to join the queue.
      setTimeout(()=>drain.abort(),500);
      return new Promise(()=>{});
    }},onReceipt:r=>reasons.push(r.reasonCode)}});
  assert.deepEqual([result.drained,result.ok,result.runtime.errors],[true,true,0]);
  assert.deepEqual(reasons,['RUNTIME_AI_CANCELLED','RUNTIME_AI_CANCELLED']);
});

for(const [name,[variable,source]] of Object.entries(engines)){
  test(name+' reports samples while running and keeps them after a graceful stop',posix,async t=>{
    await engine(t,variable,source);
    const drain=new AbortController(),rows=[];
    // The stop depends on a live sample: the engine never ends by itself.
    const result=await runNativeApi(project(),name,{allowGenerated:true,signal:t.signal,drainSignal:drain.signal,
      sample:row=>{rows.push(row);drain.abort();}});
    assert.deepEqual([result.drained,result.ok,result.observed],[true,true,{requests:1,failed:0}]);
    assert.deepEqual(rows.map(row=>[row.label,row.passed]),[['lookup',true]]);
  });

  test(name+' keeps measured samples at the run deadline and fails the run',posix,async t=>{
    await engine(t,variable,source);
    const rows=[];
    await assert.rejects(runNativeApi(project(),name,{allowGenerated:true,signal:t.signal,timeoutMs:3000,
      sample:row=>rows.push(row)}),/run deadline/);
    assert.equal(rows.length,1);
  });
}

// The server counts the requests, so lost engine output cannot pass. One user
// has at most one request in flight. The slow case stays below any writer buffer.
for(const [name,binary] of Object.entries({k6:'K6_PATH',jmeter:'JMETER_PATH',locust:'LOCUST_PATH',gatling:'GATLING_PROJECT'})){
  for(const [rate,replyMs,drainMs] of [['fast',5,3000],['slow',1000,6000],['stalled',30000,3000]]){
    test('installed '+name+' keeps every completed request of a drained '+rate+' run',
      {skip:!process.env['MINIPERF_'+binary],timeout:120000},async t=>{
      const drain=new AbortController(),rows=[];
      let hits=0,timer,atDrain;
      const server=createServer((req,res)=>{
        hits++;
        timer??=setTimeout(()=>{atDrain=hits;drain.abort();},drainMs);
        setTimeout(()=>res.end('ok'),replyMs);
      });
      server.listen(0,'127.0.0.1');await once(server,'listening');
      t.after(()=>{clearTimeout(timer);server.closeAllConnections();server.close();});
      const yaml=project({iterations:100000},{request:{url:'http://127.0.0.1:'+server.address().port+'/',status:200}});
      const result=await runNativeApi(yaml,name,{allowGenerated:true,signal:t.signal,drainSignal:drain.signal,
        sample:row=>rows.push(row)});
      assert.deepEqual([result.drained,result.ok],[true,true]);
      t.diagnostic(`rows ${rows.length}, server hits ${hits}, at drain ${atDrain}`);
      assert.equal(rows.length,result.observed.requests);
      assert.ok(rows.length>=atDrain-1&&rows.length<=hits&&rows.length>=hits-2,`${rows.length} of ${hits}`);
    });
  }
}

for(const [name,binary] of Object.entries({k6:'K6_PATH',jmeter:'JMETER_PATH',locust:'LOCUST_PATH',gatling:'GATLING_PROJECT'})){
  for(const users of [1,3])
  test('installed '+name+' keeps every measured request of '+users+' users drained with a runtime decision in flight',
    {skip:!process.env['MINIPERF_'+binary],timeout:120000},async t=>{
    let hits=0;
    const server=createServer((req,res)=>{hits++;res.end('{}');});
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const drain=new AbortController(),reasons=[],rows=[];
    let calls=0;
    const yaml=project({concurrency:users,iterations:5},{request:{url:'http://127.0.0.1:'+server.address().port+'/',status:200}})+
      '      - id: checked\n        ai: {mode: runtime, action: assert, instruction: Was it found?}\n';
    const result=await runNativeApi(yaml,name,{allowGenerated:true,signal:t.signal,drainSignal:drain.signal,
      sample:row=>rows.push(row),
      runtime:{allowRuntime:true,maxCalls:5*users,timeoutMs:18000,onReceipt:r=>reasons.push(r.reasonCode),provider:{
        decideApi(_,evidence){
          if(!calls++)return Promise.resolve(verdict(evidence));
          setTimeout(()=>drain.abort(),500);
          return new Promise(()=>{});
        }}}});
    assert.deepEqual([result.drained,result.ok,result.runtime],[true,true,{passed:1,failed:0,errors:0}]);
    assert.deepEqual([...new Set(reasons)],['assertion_passed','RUNTIME_AI_CANCELLED']);
    assert.equal(rows.length,hits);
    if(users===1)assert.deepEqual([rows.length,reasons.length],[2,2]);
  });
}

test('an engine that ignores the stop is killed after the grace period',posix,async t=>{
  await engine(t,'MINIPERF_K6_PATH',k6Point+"\nprocess.on('SIGTERM',()=>{});");
  const drain=new AbortController(),started=Date.now();
  const result=await runNativeApi(project(),'k6',{allowGenerated:true,signal:t.signal,drainSignal:drain.signal,
    sample:()=>drain.abort()});
  assert.equal(result.drained,true);
  assert.ok(Date.now()-started>9000);
});

test('cancellation still ends the engine at once',posix,async t=>{
  await engine(t,...engines.k6);
  const cancel=new AbortController();
  await assert.rejects(runNativeApi(project(),'k6',{allowGenerated:true,signal:cancel.signal,
    sample:()=>cancel.abort()}),/interrupted|abort/i);
});

test('the default deadline covers the authored schedule',posix,async t=>{
  await engine(t,...engines.k6);
  const timeouts=[],timeout=AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal,'timeout',ms=>{timeouts.push(ms);return timeout(Math.min(ms,3000));});
  await assert.rejects(runNativeApi(project({rampUp:'15m'}),'k6',{allowGenerated:true,signal:t.signal}),/run deadline/);
  // 900 s of ramp, 600 s of slack and two requests of up to 60 s each.
  assert.ok(timeouts.includes(1620000),String(timeouts));
});

test('a schedule that cannot fit its deadline is refused before traffic',async()=>{
  for(const [execution,step] of [[{rampUp:'15m'},{}],[{},{request:{url:'http://127.0.0.1:1/',status:200,'think-time':'10m'}}]])
    await assert.rejects(runNativeApi(project(execution,step),'k6',{
      allowGenerated:true,signal:new AbortController().signal,timeoutMs:600000}),/No requests were sent/);
});

test('a native journey writes results while the engine runs and reports a drain',posix,async t=>{
  await engine(t,'MINIPERF_K6_PATH',`const fs=require('fs');
const out=process.argv.join(' ').match(/json=(\\S+)/)[1];
for(const second of [10,11,20]){
  const time=new Date(Date.UTC(2020,0,1,0,0,second)).toISOString();
  fs.appendFileSync(out,JSON.stringify({type:'Point',metric:'http_req_duration',
    data:{time,value:5,tags:{name:'lookup',status:'200',expected_response:'true'}}})+'\\n'+
    JSON.stringify({type:'Point',metric:'checks',data:{time,value:1,tags:{check:'lookup HTTP 200'}}})+'\\n');
}
process.on('SIGTERM',()=>process.exit(105));`);
  const drain=new AbortController(),added=[],flushed=[];
  const writer={async add(row){added.push(row);},async flushBefore(ms){
    flushed.push([ms,added.length]);
    drain.abort();
  }};
  const plan={...journey(),pacing:{iterations:3},
    runtimeNodes:new Map([['checked',{stepId:'checked'}]])};
  const yaml=project({iterations:3},{});
  const withCheck=yaml+'      - id: checked\n        ai: {mode: runtime, action: assert, instruction: Was it found?}\n';
  const report=await executeNativeJourney(plan,withCheck,undefined,
    {signal:t.signal,drainSignal:drain.signal,provider:{decideApi(){}},directory:'unused'},writer,[]);
  assert.deepEqual([report.drained,report.completed,added.length],[true,3,3]);
  assert.ok(flushed.length&&flushed[0][1]<=3);
});

test('a Gatling log is read as it grows',()=>{
  const int=n=>{const b=Buffer.alloc(4);b.writeInt32BE(n);return b;};
  const text=s=>Buffer.concat([int(s.length),Buffer.from(s),Buffer.from([0])]);
  const stamp=Buffer.alloc(8);stamp.writeBigInt64BE(1000n);
  const run=Buffer.concat([Buffer.from([0]),text('3.13.1'),text('a'),stamp,text('b'),int(0),int(0)]);
  const request=(label,index)=>Buffer.concat([Buffer.from([1]),int(0),int(index),
    ...(label?[text(label)]:[]),int(1),int(2),Buffer.from([1]),int(index<0?-2:2),...(index<0?[]:[int(0)])]);
  const log=Buffer.concat([run,request('lookup',1),request(undefined,-1)]);
  const parse=gatlingBinaryReader(),labels=[];
  for(let n=1;n<=log.length;n++)for(const row of parse(log.subarray(0,n),true))labels.push(row.label);
  assert.deepEqual(labels,['lookup','lookup']);
  assert.throws(()=>gatlingBinaryReader()(log.subarray(0,log.length-1)),/Truncated/);
});
