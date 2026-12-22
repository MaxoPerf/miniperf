import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deepEqual as looseEqual} from 'node:assert';
import {createServer} from 'node:http';
import {EventEmitter} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Worker} from 'node:worker_threads';
import {chooseCores,runOnCores} from '../dist/journey/cores.js';
import {compileJourney,runJourney} from '../dist/journey/api.js';
import {parseProject} from '../dist/journey/project.js';
import {createPacer,parsePacing} from '../dist/journey/pacing.js';
import {LdjsonWriter} from '../dist/ldjson.js';
import {ActiveControlRegistry} from '../dist/controls/registry.js';

// What the target saw, and how it answers.
let seen=[],handler=(_request,response)=>response.end('{}');
const server=createServer((request,response)=>{
  let body='';
  request.on('data',chunk=>{body+=chunk;});
  request.on('end',()=>{seen.push({url:request.url,at:Date.now(),body});handler(request,response);});
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
server.unref();
const url='http://127.0.0.1:'+server.address().port+'/';
function target(t,answer){
  seen=[];
  if(answer)handler=answer;
  t.after(()=>{handler=(_request,response)=>response.end('{}');});
}

function folder(t,yaml){
  const root=mkdtempSync(join(tmpdir(),'journey-cores-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,'load.yaml'),yaml);
  return root;
}
const journey=({top='',row='concurrency: 4',scenario='',step='',steps,path='r'}={})=>`${top}
execution:
  - scenario: buy
    ${row}
scenarios:
  buy:${scenario}
    steps:
${steps??`    - request:
        url: ${url}${path}${step}`}
`;
const bundle=(yaml,file='load.yaml')=>parseProject(yaml,join(tmpdir(),file));
const choose=(yaml,cores,context={},available=16)=>chooseCores(bundle(yaml),{cores,...context},available);
const signal=()=>new AbortController().signal;
async function run(t,yaml,options={}){
  const root=folder(t,yaml),directory=join(root,'out'),samples=[];
  const report=await runJourney(join(root,'load.yaml'),{directory,signal:signal(),sample:sample=>samples.push(sample),...options});
  return {report,samples,directory,saved:total(directory)};
}
/** Saved request count over every second of the result file. */
function total(directory,kind='request'){
  return readdirSync(directory).filter(name=>/^maxoperf-kpis.*\.ldjson$/.test(name))
    .flatMap(name=>readFileSync(join(directory,name),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)))
    .filter(row=>row.sample_kind===kind&&row.outcome==='all'&&row.label!=='COMBINED').reduce((n,row)=>n+row.throughput,0);
}

test('auto uses one core for 32 users each, keeps one free and stops at eight',()=>{
  for(const [users,available,count] of [[1,16,1],[63,16,1],[64,16,2],[200,16,6],[1000,16,8],[1000,4,3],[1000,1,1]])
    assert.deepEqual(choose(journey({row:'concurrency: '+users}),'auto',{},available),{count},users+' users on '+available);
  assert.deepEqual(choose(journey(),1),{count:1});
  assert.deepEqual(choose(journey(),4),{count:4});
  for(const cores of [0,65,1.5,'2',NaN])assert.throws(()=>choose(journey(),cores),/cores must be auto or an integer from 1 to 64/);
  assert.throws(()=>choose(journey({row:'concurrency: 2'}),4),{message:'Cannot use 4 cores: scenario buy has 2 users.'});
  // The smallest execution limits every thread.
  const two=journey({row:`concurrency: 100
  - scenario: small
    concurrency: 1`})+`  small:\n    steps:\n    - request: {url: ${url}}\n`;
  assert.throws(()=>choose(two,2),{message:'Cannot use 2 cores: scenario small has 1 user.'});
  assert.deepEqual(choose(two,'auto'),{count:1});
});

const request=`    - request: {url: ${url}}`;
const refused={
  'browser scenarios':journey({steps:'    - go: '+url}),
  'a native driver':journey({row:'driver: k6\n    executor: http'}),
  'judge steps':journey({step:'\n        judge: {rubric: Is it polite, threshold: 0.5}'}),
  hooks:journey({top:'hooks: {beforeRun: [{call: tools.run}]}'}),
  'AI steps':journey({row:'executor: http',steps:request+'\n    - ai: {instruction: The status is 200, action: assert, mode: runtime}'}),
  tools:journey({top:'tools:\n  shop: {module: ./shop.mjs}'}),
  'MCP servers':journey({top:'mcp:\n  shop: {command: node, args: [server.js]}'}),
  'shared variables':journey({top:'variables:\n  shared: {count: 0}'}),
  'shared steps':journey({steps:request+'\n    - increment: {name: orders}'}),
  plugins:journey({top:'plugins: [./burst.mjs]'}),
  initialConcurrency:journey({row:'concurrency: 4\n    initialConcurrency: 1\n    duration: 1s'}),
  rampWorkers:journey({row:'concurrency: 4\n    executor: http\n    rampWorkers: 2\n    rampUp: 1s'}),
};
test('every feature that needs one core says so, and auto shows it',()=>{
  for(const [reason,yaml] of Object.entries(refused)){
    assert.deepEqual(choose(yaml,'auto'),{count:1,reason},reason);
    assert.throws(()=>choose(yaml,2),error=>error.message.startsWith('Cannot use 2 cores: this journey uses '+reason+'. Remove --cores or '),reason);
  }
  assert.throws(()=>choose(refused['shared variables'],4),
    {message:'Cannot use 4 cores: this journey uses shared variables. Remove --cores or the shared variables.'});
  for(const [reason,context] of [['debugging',{debug:true}],['failed-exchange capture',{capture:true}],
    ['hooks',{pluginHooks:true}],['plugins',{plugins:true}]])
    assert.deepEqual(choose(journey(),'auto',context),{count:1,reason});
  assert.deepEqual(choose(journey(),'auto',{managed:true}),{count:1,reason:'a managed run'});
  assert.throws(()=>choose(journey(),2,{managed:true}),{message:'Cannot use 2 cores: this is a managed run. Remove --cores.'});
});

test('a compiled assertion or condition also keeps a journey on one core',()=>{
  // A frozen lock is read back as these prepared fields. The check must not depend on how they were authored.
  const project=bundle(journey({row:'concurrency: 64'}));
  project.plans[0].resolution=[{path:'steps[1]',mode:'compiled'}];
  assert.deepEqual(chooseCores(project,{cores:'auto'},16),{count:1,reason:'AI steps'});
  const condition=bundle(journey({row:'concurrency: 64'}));
  condition.plans[0].controls=[{path:'steps[0]',mode:'compiled'}];
  assert.deepEqual(chooseCores(condition,{cores:'auto'},16),{count:1,reason:'AI steps'});
});

test('a prepared project crosses to a thread whole',()=>{
  const project=bundle(journey({top:'datasets:\n  users: {rows: [{name: ann}]}',steps:`    - request:
        url: ${url}
        method: POST
        json: {name: "\${data.users.name}"}
        extract: {id: {jsonpath: $.id}}
    - transaction: pay
      steps:
      - repeat: 2
        steps:
        - request: {url: ${url}pay, assert: {status: 200}}
      - if: {actual: 1, equals: 1}
        then: [{websocket: {url: "ws://127.0.0.1:1/", send: hi}}]`}));
  const {project:raw,plans,root,file}=project;
  // One step object can stand in two places, and the engine uses steps as map keys.
  plans[0].steps.push(plans[0].steps[0]);
  const copy=structuredClone({project:raw,plans,root,file});
  // A clone drops the empty prototypes of some maps, and nothing else.
  looseEqual(copy.plans,plans);
  assert.equal(copy.plans[0].steps[0],copy.plans[0].steps.at(-1),'a shared step stays shared');
});

test('threads catch up like a local run after a stall, and still skip idle time',async()=>{
  // Four users wait for slots 40 ms apart while the loop stalls for more than ten of them.
  async function afterStall(catchUp){
    const pacer=createPacer(parsePacing({arrivalRate:50,duration:3}),4,signal(),undefined,
      {start:performance.now(),first:0,stride:2,total:8,catchUp});
    const admitted=[];
    const users=[0,1,2,3].map(async user=>{
      for(let iteration=1;iteration<=5;iteration++){
        await pacer.admit(user,iteration);
        admitted.push(performance.now());
        if(admitted.length===1){const until=performance.now()+500;while(performance.now()<until);}
      }
    });
    await Promise.all(users);
    pacer.dispose();
    return admitted.filter(at=>at-admitted[0]<600).length;
  }
  assert.ok(await afterStall(true)>=10,'slots that fell due are admitted back to back');
  assert.ok(await afterStall(false)<=6,'a managed run still skips them');
});

/** A thread whose messages the test writes. */
class Fake extends EventEmitter {
  sent=[];
  postMessage(message){this.sent.push(message);this.emit('sent',message);}
  async terminate(){this.terminated=true;}
}
async function fakes(t,{count=2,flushMs=20,graceMs=50,rows,controls,drainSignal,abort=new AbortController()}={}){
  const root=folder(t,'');
  const writer=await LdjsonWriter.create({directory:root,flushIntervalMs:0,maxBufferedSamples:count*1_000_000,kpiFormat:'saved'});
  const flushedTo=[],threads=[];
  const host={runId:'run-1',signal:abort.signal,record:async()=>{},
    writer:{add:sample=>writer.add(sample),flushBefore:ms=>{flushedTo.push(ms);return writer.flushBefore(ms);}}};
  const plans=bundle(journey()).plans;
  const result=runOnCores({bundle:{plans},count,settings:{},controls,drainSignal},host,
    {flushMs,graceMs,spawn:()=>{const thread=new Fake();threads.push(thread);return thread;}});
  result.catch(()=>{});
  return {threads,result,flushedTo,abort,async finish(){await writer.finalize();return total(root);}};
}
const sample=timestampMs=>({scenarioId:'buy',scenarioRef:'buy',executor:'journey',label:'buy',stepLabel:'Step 1',
  sampleKind:'request',timestampMs,elapsedMs:1,outcome:'passed'});
const pool=(extra={})=>({paused:false,stopped:false,admitted:0,waiting:0,users:2,finished:false,...extra});
const samples=(rows,extra={})=>({type:'samples',batch:0,rows,outcomes:[],throughMs:Date.now(),pools:[pool()],...extra});
const done={type:'done',completed:1,failed:0,cancelled:0,users:2};
const ready={type:'ready',controls:[[{kind:'pause'},{kind:'resume'},{kind:'stop'}]]};

test('150,000 open samples save, and no second is written past a slow thread',async t=>{
  const {threads:[fast,slow],result,flushedTo,finish}=await fakes(t);
  fast.emit('message',ready);
  slow.emit('message',ready);
  const {atUnixMs}=fast.sent.find(message=>message.type==='start');
  assert.equal(slow.sent.find(message=>message.type==='start').atUnixMs,atUnixMs,'one start for all');
  // The slow thread's progress stands 10 s back, so nothing after it may be written.
  const old=Date.now()-10000,began=performance.now();
  slow.emit('message',samples([],{throughMs:old}));
  fast.emit('message',samples(Array.from({length:150000},(_,i)=>sample(old+i%6000))));
  assert.ok(performance.now()-began<20000,'taking the rows is not quadratic');
  await delay(80);
  assert.ok(flushedTo.every(ms=>ms<=old-2000),'flushed '+flushedTo+' past '+old);
  assert.deepEqual(fast.sent.filter(message=>message.type==='ack'),[{type:'ack',batch:0}]);
  slow.emit('message',samples([sample(old)],{batch:1}));
  fast.emit('message',samples([],{batch:1}));
  await delay(80);
  assert.ok(flushedTo.at(-1)>old,'it moves on with the slow thread');
  for(const thread of [fast,slow])thread.emit('message',done);
  assert.deepEqual(await result,{users:4,completed:2,failed:0,cancelled:0});
  assert.ok(fast.terminated&&slow.terminated);
  assert.equal(await finish(),150001);
});

for(const [title,end,message] of [
  ['silent for 60 flushes',()=>{},'A worker stopped responding. Results are incomplete.'],
  ['that exits',thread=>thread.emit('exit',3),'A worker stopped unexpectedly (code 3). Results are incomplete.'],
  ['that throws',thread=>{thread.emit('error',Error('boom'));thread.emit('exit',1);},'A worker stopped unexpectedly (code 1). Results are incomplete.'],
])test('a thread '+title+' fails the run and keeps the samples received',async t=>{
  const {threads:[good,bad],result,finish}=await fakes(t,{flushMs:5});
  // The healthy thread keeps reporting and answers an abort.
  const beat=setInterval(()=>good.emit('message',samples([])),2);
  t.after(()=>clearInterval(beat));
  good.on('sent',sent=>{if(sent.type==='abort'){clearInterval(beat);good.emit('message',done);}});
  good.emit('message',ready);
  bad.emit('message',ready);
  bad.emit('message',samples([sample(Date.now()),sample(Date.now())]));
  end(bad);
  await assert.rejects(result,{message});
  assert.ok(good.sent.some(sent=>sent.type==='abort'));
  assert.ok(bad.terminated&&good.terminated);
  assert.equal(await finish(),2);
});

test('the failure of the lowest user slot is reported, and a cancelled run keeps its own error',async t=>{
  const failed=(slot,message)=>({type:'failed',execution:0,slot,name:'Error',message});
  const first=await fakes(t);
  for(const thread of first.threads)thread.emit('message',ready);
  first.threads[0].emit('message',failed(2,'user two'));
  first.threads[1].emit('message',failed(1,'user one'));
  for(const thread of first.threads)thread.emit('message',done);
  await assert.rejects(first.result,{message:'user one'});
  await first.finish();
  const second=await fakes(t);
  second.abort.abort();
  await assert.rejects(second.result,{name:'AbortError'});
  assert.ok(second.threads.every(thread=>thread.terminated&&thread.sent.some(sent=>sent.type==='abort')));
  await second.finish();
});

test('a thread that fails before the start stops the others, and no user begins',async t=>{
  const {threads:[good,bad],result,finish}=await fakes(t);
  good.on('sent',sent=>{if(sent.type==='abort')good.emit('message',done);});
  good.emit('message',ready);
  bad.emit('message',{type:'failed',execution:1,slot:0,name:'Error',message:'Dataset exhausted: users'});
  bad.emit('message',done);
  await assert.rejects(result,{message:'Dataset exhausted: users'});
  assert.ok(!good.sent.some(sent=>sent.type==='start'));
  await finish();
});

test('a command reaches every running thread and the live state adds them up',async t=>{
  const controls=new ActiveControlRegistry({runId:'run-1',sessionId:'session-1'});
  const {threads:[a,b],result,finish}=await fakes(t,{controls,flushMs:1000});
  const answer=(thread,status,extra)=>thread.on('sent',sent=>{
    if(sent.type==='control')thread.emit('message',{type:'control',id:sent.id,execution:0,receipt:{status,reason:'no'},pool:pool(extra)});
  });
  answer(a,'applied',{paused:true,admitted:3});
  answer(b,'applied',{paused:true,admitted:4});
  a.emit('message',ready);
  b.emit('message',ready);
  const actorId=controls.targets()[0].actorId;
  assert.equal(actorId,'journey-local-1');
  let revision=0;
  const command=kind=>controls.command(actorId,{kind,runId:'run-1',sessionId:'session-1',correlationId:'c'+revision,
    previousRevision:revision,revision:++revision});
  const paused=await command('pause');
  assert.equal(paused.status,'applied');
  assert.deepEqual(paused.observed,{paused:true,stopped:false,admitted:7,waiting:0,users:4});
  assert.deepEqual(controls.targets()[0].observed,paused.observed);
  b.removeAllListeners('sent');
  answer(b,'rejected',{admitted:4});
  assert.equal((await command('resume')).status,'partial');
  // A thread that has finished is left out, also when it leaves before it replies.
  b.removeAllListeners('sent');
  b.on('sent',sent=>{if(sent.type==='control')b.emit('message',done);});
  assert.equal((await command('pause')).status,'applied');
  a.emit('message',samples([],{pools:[pool({finished:true})]}));
  assert.deepEqual(controls.targets(),[],'a finished execution has no actor');
  a.emit('message',done);
  await result;
  await finish();
});

test('a drain reaches every thread, and one that ignores it is terminated',async t=>{
  const drain=new AbortController();
  const {threads:[a,b],result,finish}=await fakes(t,{drainSignal:drain.signal,flushMs:1000});
  a.emit('message',ready);
  b.emit('message',ready);
  drain.abort();
  assert.ok(a.sent.some(sent=>sent.type==='drain')&&b.sent.some(sent=>sent.type==='drain'));
  a.emit('message',done);
  b.emit('message',done);
  assert.equal((await result).users,4);
  await finish();
});

test('a thread holds its users while 16 batches are unacknowledged, and abort frees them',async t=>{
  target(t);
  const {project,plans,root,file}=bundle(journey({row:'concurrency: 2\n    duration: 20s',step:'\n        think-time: 1ms'}));
  const worker=new Worker(new URL('../dist/journey/core-worker.js',import.meta.url),
    {workerData:{bundle:{project,plans,root,file},partition:{index:0,count:2},runId:'run-1',options:{}}});
  t.after(()=>worker.terminate());
  const batches=[];
  const finished=new Promise(resolve=>worker.on('message',message=>{
    if(message.type==='ready')worker.postMessage({type:'start',atUnixMs:Date.now()});
    else if(message.type==='samples'&&message.rows.length)batches.push(message);
    else if(message.type==='done')resolve(message);
  }));
  // Nothing is acknowledged, so the requests stop.
  while(batches.length<16)await delay(50);
  await delay(300);
  const held=seen.length;
  await delay(300);
  assert.equal(seen.length,held,'users wait');
  for(const {batch} of batches)worker.postMessage({type:'ack',batch});
  await delay(300);
  assert.ok(seen.length>held,'an ack lets them go on');
  await delay(1500);
  worker.postMessage({type:'abort'});
  await finished;
});

test('1, 2 and 4 cores give equal iterations, user ids, dataset rows and saved totals',async t=>{
  const rows=Array.from({length:40},(_,i)=>'{name: n'+i+'}').join(', ');
  const yaml=journey({top:`datasets:
  users: {rows: [${rows}], allocation: unique-per-iteration}`,row:'concurrency: 7\n    iterations: 3',
    path:'r?user=${user.id}&iteration=${iteration.id}&row=${data.users.name}'});
  const results=[];
  for(const cores of [1,2,4]){
    target(t);
    const {report,samples,saved}=await run(t,yaml,{cores});
    assert.equal(report.cores,cores);
    assert.equal(report.users,7);
    assert.equal(report.completed,21);
    assert.equal(report.failed,0);
    assert.equal(samples.filter(item=>item.sampleKind==='request').length,21);
    assert.equal(saved,21);
    results.push(seen.map(item=>item.url).sort());
  }
  assert.deepEqual(results[1],results[0]);
  assert.deepEqual(results[2],results[0]);
});

test('timed runs repeat no user id or row, and the arrival rate holds through a stall',async t=>{
  const rows=Array.from({length:2000},(_,i)=>'{name: n'+i+'}').join(', ');
  const yaml=journey({top:`datasets:
  users: {rows: [${rows}], allocation: unique-per-iteration}`,row:'concurrency: 16\n    arrivalRate: 80\n    duration: 4s',
    path:'r?user=${user.id}&row=${data.users.name}'});
  const counts=[];
  for(const cores of [1,4]){
    let stalled=false,waiting=[];
    target(t,(_request,response)=>{
      // The whole target stalls for one second, one second in.
      if(!stalled&&Date.now()-seen[0].at>1000){
        stalled=true;
        setTimeout(()=>{for(const held of waiting)held.end('{}');waiting=undefined;},1000);
      }
      if(stalled&&waiting)waiting.push(response);
      else response.end('{}');
    });
    const {saved}=await run(t,yaml,{cores});
    assert.equal(saved,seen.length);
    const used=seen.map(item=>new URL(item.url,url).searchParams);
    assert.equal(new Set(used.map(query=>query.get('row'))).size,seen.length,'no row repeats');
    assert.ok(new Set(used.map(query=>query.get('user'))).size<=16);
    counts.push(seen.length);
  }
  assert.ok(Math.abs(counts[1]-counts[0])<=Math.max(2,counts[0]*0.02),'one core '+counts[0]+', four '+counts[1]);
});

test('a parent blocked for 3 s slows the run and loses nothing',async t=>{
  target(t);
  let blocked=false;
  const {saved,samples}=await run(t,journey({row:'concurrency: 4\n    duration: 4s',step:'\n        think-time: 5ms'}),{cores:2,
    sample(){
      if(blocked)return;
      blocked=true;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,3000);
    }});
  assert.equal(saved,seen.length);
  assert.equal(samples.length,0,'the callback above replaced the collector');
});

test('a cancelled and a drained run stop every thread, and finished requests are saved',async t=>{
  const yaml=journey({row:'concurrency: 4\n    duration: 30s',step:'\n        think-time: 20ms'});
  for(const [option,cancelled] of [['signal',true],['drainSignal',false]]){
    target(t);
    const stop=new AbortController();
    const root=folder(t,yaml),directory=join(root,'out');
    const running=runJourney(join(root,'load.yaml'),{directory,signal:signal(),cores:2,[option]:stop.signal});
    while(seen.length<20)await delay(20);
    stop.abort();
    if(cancelled)await assert.rejects(running,/abort/i);
    else assert.equal((await running).drained,true);
    const after=seen.length;
    await delay(200);
    assert.equal(seen.length,after,'no request after the run ended');
    // A cancelled request may have reached the target without a finished response.
    if(cancelled)assert.ok(total(directory)>=after-4&&total(directory)<=after,total(directory)+' of '+after);
    else assert.equal(total(directory),after);
  }
});

test('pause, resume and stop take effect in every thread, on two executions',async t=>{
  target(t);
  const yaml=journey({row:`concurrency: 4
    duration: 30s
  - scenario: other
    concurrency: 2
    duration: 30s`,step:'\n        think-time: 20ms'})+`  other:\n    steps:\n    - request: {url: ${url}other, think-time: 20ms}\n`;
  const controls=new ActiveControlRegistry({runId:'run-1',sessionId:'session-1'});
  const root=folder(t,yaml),directory=join(root,'out');
  const running=runJourney(join(root,'load.yaml'),{directory,signal:signal(),cores:2,controls});
  while(seen.length<20)await delay(20);
  const revisions={};
  const command=async(actorId,kind)=>{
    const revision=revisions[actorId]??0;
    revisions[actorId]=revision+1;
    const receipt=await controls.command(actorId,{kind,runId:'run-1',sessionId:'session-1',correlationId:actorId+revision,
      previousRevision:revision,revision:revision+1});
    assert.equal(receipt.status,'applied',JSON.stringify(receipt));
    return receipt.observed;
  };
  const [buy,other]=controls.targets().map(item=>item.actorId);
  const state=await command(buy,'pause');
  assert.equal(state.paused,true);
  assert.equal(state.users,4);
  assert.ok(state.admitted>0);
  await delay(200);
  const before=seen.length;
  await delay(300);
  const paused=seen.slice(before);
  assert.ok(paused.length&&paused.every(item=>item.url==='/other'),'only the other execution goes on');
  await command(buy,'resume');
  await delay(300);
  assert.ok(seen.slice(before).some(item=>item.url==='/r'));
  await command(buy,'stop');
  await command(other,'stop');
  const report=await running;
  assert.equal(report.users,6);
  assert.equal(total(directory),seen.length);
  assert.deepEqual(controls.targets(),[]);
});

test('two failing users end a run on two cores like a run on one',async t=>{
  const yaml=journey({row:'concurrency: 4\n    iterations: 1',path:'r?user=${user.id}',step:'\n        assert: {status: 200}'});
  const messages=[];
  for(const cores of [1,2]){
    target(t,(request,response)=>{
      const user=new URL(request.url,url).searchParams.get('user');
      response.statusCode=user==='2'?418:user==='3'?503:200;
      response.end('{}');
    });
    const root=folder(t,yaml),directory=join(root,'out');
    await assert.rejects(runJourney(join(root,'load.yaml'),{directory,signal:signal(),cores}),error=>{messages.push(error.message);return true;});
    assert.equal(total(directory),4,'the other users go on');
  }
  assert.equal(messages[1],messages[0]);
});

test('one verdict: a failure criterion on two cores fails like on one, with the same totals',async t=>{
  const yaml=journey({top:'reporting: [{module: passfail, criteria: [{subject: hits, condition: "!=", threshold: 5, stop: false}]}]',row:'concurrency: 4\n    iterations: 2'});
  for(const cores of [1,2]){
    target(t);
    const users=[];
    const root=folder(t,yaml),directory=join(root,'out');
    await assert.rejects(runJourney(join(root,'load.yaml'),{directory,signal:signal(),cores,onUsers:active=>users.push(active)}),{exitCode:3});
    assert.equal(total(directory),8);
    assert.equal(users.at(-1),0);
  }
});

test('the run reports cores only when asked, and refuses before any request',async t=>{
  target(t);
  assert.ok(!('cores' in (await run(t,journey())).report));
  const auto=(await run(t,journey({top:'variables:\n  shared: {count: 0}'}),{cores:'auto'})).report;
  assert.deepEqual([auto.cores,auto.coresReason],[1,'shared variables']);
  seen=[];
  await assert.rejects(run(t,journey({top:'variables:\n  shared: {count: 0}'}),{cores:2}),/Cannot use 2 cores/);
  assert.equal(seen.length,0);
});

// Real threads standing in for the worker, to see how Node ends them.
for(const [title,crash,message] of [
  ['calls process.exit','process.exit(3)','(code 3)'],
  ['throws in a timer','setTimeout(()=>{throw Error("boom");},5)','(code 1)'],
])test('a real thread that '+title+' fails the run, and no thread is left',async t=>{
  const source=`const {parentPort,workerData}=require('node:worker_threads');
    parentPort.on('message',message=>{
      if(message.type==='abort')parentPort.postMessage({type:'done',completed:0,failed:0,cancelled:0,users:0});
      if(message.type!=='start')return;
      parentPort.postMessage({type:'samples',batch:0,rows:workerData.rows,outcomes:[],throughMs:Date.now(),pools:[]});
      if(workerData.index===1){${crash};}
    });
    parentPort.postMessage({type:'ready',controls:[[]]});`;
  const root=folder(t,'');
  const writer=await LdjsonWriter.create({directory:root,flushIntervalMs:0,kpiFormat:'saved'});
  const threads=[];
  await assert.rejects(runOnCores({bundle:{plans:bundle(journey()).plans},count:2,settings:{}},
    {runId:'run-1',signal:signal(),writer,record:async()=>{}},{spawn:({partition})=>{
      const thread=new Worker(source,{eval:true,stderr:true,workerData:{index:partition.index,rows:[sample(Date.now())]}});
      threads.push(thread);
      return thread;
    }}),{message:'A worker stopped unexpectedly '+message+'. Results are incomplete.'});
  assert.deepEqual(threads.map(thread=>thread.threadId),[-1,-1]);
  await writer.finalize();
  assert.equal(total(root),2);
});

test('a frozen journey with a compiled assertion runs on one core under auto and saves the same receipts',async t=>{
  target(t,(_request,response)=>response.writeHead(200,{'content-type':'application/json'}).end('{"status":"confirmed"}'));
  const root=folder(t,journey({top:'ai: {mode: compiled}',row:'executor: http\n    concurrency: 64\n    iterations: 1',
    steps:`    - request: {url: ${url}order}
    - ai: {action: assert, instruction: Is the order confirmed?}`}));
  const file=join(root,'load.yaml');
  const predicate={version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:'confirmed'},value:true}]};
  await compileJourney(file,{signal:signal(),directory:join(root,'compile'),
    compileProvider:{async compilePredicate(){return {kind:'compiled',predicate};}}});
  const replay=async(cores,name)=>{
    const directory=join(root,name);
    const report=await runJourney(file,{directory,signal:signal(),frozen:true,strictReplay:true,cores});
    const receipts=readdirSync(directory).filter(item=>item.endsWith('.ai.ldjson'))
      .flatMap(item=>readFileSync(join(directory,item),'utf8').trim().split('\n')).map(line=>{
        const {invocationId,aiMs,actionMs,...rest}=JSON.parse(line);
        return rest;
      }).sort((a,b)=>a.userId-b.userId);
    return {report,receipts};
  };
  const one=await replay(1,'one'),auto=await replay('auto','auto');
  assert.deepEqual([auto.report.cores,auto.report.coresReason],[1,'AI steps']);
  assert.equal(auto.receipts.length,64);
  assert.deepEqual(auto.receipts,one.receipts);
});

test('a managed assignment runs on one core with no new output, and only an explicit --cores 2 is refused',async t=>{
  target(t);
  const root=folder(t,journey({row:'concurrency: 64\n    iterations: 1'}));
  const scenarioId='scn-0000000000',manifest=join(root,'assignment.json');
  writeFileSync(manifest,JSON.stringify({version:1,scenarios:[{executor:'journey',executionIndex:0,scenarioId,scenarioRef:'buy',artifactStem:'00-'+scenarioId}]}));
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run','load.yaml','--frozen','--output','out',...args],
    {cwd:root,timeout:30000,env:{...process.env,MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-1',MAXOPERF_SCENARIO_MANIFEST:manifest}});
  await assert.rejects(cli('--cores','2'),error=>error.stderr.includes('Cannot use 2 cores: this is a managed run. Remove --cores.'));
  assert.equal(seen.length,0);
  const {stdout,stderr}=await cli('--json');
  assert.ok(!('cores' in JSON.parse(stdout)));
  assert.doesNotMatch(stdout+stderr,/"cores|^Cores:/m);
  assert.equal(seen.length,64);
});

test('a sample callback that throws fails a run on several cores without ending the process',async t=>{
  target(t);
  await assert.rejects(run(t,journey(),{cores:2,sample(){throw Error('callback broke');}}),/callback broke/);
});
