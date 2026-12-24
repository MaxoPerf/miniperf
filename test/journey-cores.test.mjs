// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deepEqual as looseEqual} from 'node:assert';
import {createServer} from 'node:http';
import {EventEmitter} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Worker} from 'node:worker_threads';
import {chooseCores,runOnCores} from '../dist/journey/cores.js';
import {collectFailures} from '../dist/journey/failures.js';
import {compileJourney,runJourney} from '../dist/journey/api.js';
import {parseProject} from '../dist/journey/project.js';
import {createPacer,parsePacing} from '../dist/journey/pacing.js';
import {LdjsonWriter} from '../dist/ldjson.js';
import {ActiveControlRegistry} from '../dist/controls/registry.js';
import {previewJourneyBundle} from '../dist/journey/exchange.js';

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
/** Waits for `done`, but fails at once when the run ends first. */
async function until(done,running){
  let ended;
  running.then(value=>{ended='with '+JSON.stringify(value);},error=>{ended='with '+error.stack;});
  while(!done()){
    assert.equal(ended,undefined,'the run ended early');
    await delay(10);
  }
}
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
    ['hooks',{pluginHooks:true}]])
    assert.deepEqual(choose(journey(),'auto',context),{count:1,reason});
  assert.deepEqual(choose(journey(),'auto',{managed:true}),{count:1,reason:'a managed run'});
  assert.throws(()=>choose(journey(),2,{managed:true}),{message:'Cannot use 2 cores: this is a managed run. Remove --cores.'});
});

test('plugins run on several cores, but auto does not split a scheduler plugin by itself',()=>{
  const users='concurrency: 200';
  assert.deepEqual(choose(journey({top:'plugins: [./burst.mjs]',row:users,scenario:'\n    requestHooks: [{plugin: "burst:h"}]'}),'auto'),{count:6});
  const scheduled=journey({top:'plugins: [./burst.mjs]',row:users+'\n    duration: 1s\n    scheduler: {plugin: "burst:s"}'});
  assert.deepEqual(choose(scheduled,'auto'),{count:1,reason:'a scheduler plugin'});
  assert.deepEqual(choose(scheduled,2),{count:2});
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

/** Two pacers that share one arrival grid, as two threads of one run do. */
function sharedPacers(row,users=2){
  const slots=new BigInt64Array(2),start=performance.now();
  return [0,1].map(first=>createPacer(parsePacing(row),users,signal(),undefined,{start,first,stride:2,total:users*2,slots}));
}

test('threads catch up like a local run after a stall',async()=>{
  // Every user waits for a slot 20 ms apart while the loop stalls for 25 of them.
  const pacers=sharedPacers({arrivalRate:50,duration:3});
  const admitted=[];
  await Promise.all(pacers.flatMap(pacer=>[0,1].map(async user=>{
    for(let iteration=1;iteration<=5;iteration++){
      await pacer.admit(user,iteration);
      admitted.push(performance.now());
      if(admitted.length===1){const end=performance.now()+500;while(performance.now()<end);}
    }
  })));
  for(const pacer of pacers)pacer.dispose();
  assert.ok(admitted.filter(at=>at-admitted[0]<600).length>=10,'slots that fell due are admitted back to back');
});

test('threads skip idle time and time in a pause together',async()=>{
  const pacers=sharedPacers({arrivalRate:20,duration:5});
  const start=performance.now();
  await pacers[0].admit(0,1);
  await delay(500);
  // Ten slots passed with no user waiting, so the next users do not start back to back.
  await pacers[1].admit(0,1);
  const first=performance.now();
  await pacers[0].admit(0,2);
  assert.ok(performance.now()-first>20,'no backlog after idle time');
  const control=(kind)=>{for(const pacer of pacers)pacer.control.apply({kind},signal());};
  control('pause');
  let done=0;
  const waiting=pacers.flatMap(pacer=>[0,1].map(user=>pacer.admit(user,3).then(()=>{done++;})));
  await delay(500);
  assert.equal(done,0);
  control('resume');
  await delay(20);
  assert.ok(done<=2,'no backlog after a pause, but '+done);
  await Promise.all(waiting);
  // Slots 0 to 4 at the earliest, on the grid of 50 ms.
  assert.ok(performance.now()-start>1100);
  for(const pacer of pacers)pacer.dispose();
});

test('a slow user in one thread leaves the arrival rate alone, as on one core',{timeout:60000},async t=>{
  // User 1 is alone in its thread on four cores and takes 600 ms for each request.
  const yaml=journey({row:'concurrency: 4\n    arrivalRate: 40\n    duration: 4s',path:'r?user=${user.id}'});
  const counts=[];
  for(const cores of [1,4]){
    target(t,(request,response)=>setTimeout(()=>response.end('{}'),request.url.endsWith('user=1')?600:0));
    const {saved}=await run(t,yaml,{cores});
    assert.equal(saved,seen.length);
    counts.push(seen.length);
  }
  assert.ok(counts[1]>=counts[0]*0.95&&counts[1]<=162,'one core '+counts[0]+', four '+counts[1]);
});

/** A thread whose messages the test writes. */
class Fake extends EventEmitter {
  sent=[];
  postMessage(message){this.sent.push(message);this.emit('sent',message);}
  async terminate(){this.terminated=true;}
}
async function fakes(t,{count=2,flushMs=20,graceMs=50,rows,controls,drainSignal,verify,abort=new AbortController()}={}){
  const root=folder(t,'');
  const writer=await LdjsonWriter.create({directory:root,flushIntervalMs:0,maxBufferedSamples:count*1_000_000,kpiFormat:'saved'});
  const flushedTo=[],threads=[];
  const host={runId:'run-1',signal:abort.signal,record:async()=>{},
    writer:{add:sample=>writer.add(sample),flushBefore:ms=>{flushedTo.push(ms);return writer.flushBefore(ms);}}};
  const plans=bundle(journey()).plans;
  const result=runOnCores({bundle:{plans},count,settings:{},controls,drainSignal,verify},host,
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
  assert.deepEqual(await result,{users:4,completed:2,failed:0,cancelled:0,failedIterations:0});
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

test('a command that times out is cancelled in every thread',async t=>{
  const controls=new ActiveControlRegistry({runId:'run-1',sessionId:'session-1'});
  const {threads,result,finish}=await fakes(t,{controls,flushMs:1000});
  for(const thread of threads)thread.emit('message',ready);
  const receipt=await controls.command(controls.targets()[0].actorId,{kind:'pause',runId:'run-1',sessionId:'session-1',
    correlationId:'c',previousRevision:0,revision:1,deadlineMs:50});
  assert.equal(receipt.status,'timeout');
  for(const {sent} of threads)
    assert.deepEqual(sent.filter(item=>item.type==='cancel').map(item=>item.id),sent.filter(item=>item.type==='control').map(item=>item.id));
  for(const thread of threads)thread.emit('message',done);
  await result;
  await finish();
});

test('project files that change while the threads load end the run before any request',async t=>{
  const {threads,result,finish}=await fakes(t,{verify(){throw Error('Project revision changed during preparation');}});
  for(const thread of threads)thread.emit('message',ready);
  for(const thread of threads)thread.emit('message',done);
  await assert.rejects(result,{message:'Project revision changed during preparation'});
  assert.ok(threads.every(thread=>!thread.sent.some(sent=>sent.type==='start')));
  await finish();
  // And for real: the dataset changes after the parent has read and checked it.
  target(t);
  const root=folder(t,journey({top:'datasets:\n  users: {file: users.csv}',path:'r?name=${data.users.name}'}));
  const file=join(root,'load.yaml'),data=join(root,'users.csv'),directory=join(root,'out');
  writeFileSync(data,'name\none\ntwo\nthree\nfour\n');
  await compileJourney(file,{signal:signal(),directory:join(root,'compile')});
  const {revision}=previewJourneyBundle(file);
  let changed=false;
  const running=runJourney(file,{directory,signal:signal(),frozen:true,projectRevision:revision,cores:2});
  await until(()=>changed||=existsSync(join(directory,'project.revision')),running);
  writeFileSync(data,'name\nfive\nsix\nseven\neight\n');
  await assert.rejects(running,{message:'Project revision changed during preparation'});
  assert.equal(seen.length,0);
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

test('a thread holds its users while 16 batches are unacknowledged, and abort frees them',{timeout:60000},async t=>{
  target(t);
  const {project,plans,root,file}=bundle(journey({row:'concurrency: 2\n    duration: 20s',step:'\n        think-time: 1ms'}));
  const worker=new Worker(new URL('../dist/journey/core-worker.js',import.meta.url),
    {workerData:{bundle:{project,plans,root,file},partition:{index:0,count:2},runId:'run-1',options:{},plugins:[],slots:new BigInt64Array(2)}});
  t.after(()=>worker.terminate());
  const batches=[];
  const finished=new Promise(resolve=>worker.on('message',message=>{
    if(message.type==='ready')worker.postMessage({type:'start',atUnixMs:Date.now()});
    else if(message.type==='samples'&&message.rows.length)batches.push(message);
    else if(message.type==='done')resolve(message);
  }));
  // Nothing is acknowledged, so the requests stop.
  await until(()=>batches.length>=16,finished);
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

test('a busy thread drops a command that timed out before the thread could read it',{timeout:60000},async t=>{
  target(t);
  // The first step keeps the thread busy until a file says that both messages were sent.
  const home=plugged(t,'{}',journey({top:'plugins: [./burst.mjs]',row:'concurrency: 2\n    duration: 20s',
    steps:`    - plugin: burst:hold\n    - request: {url: "${url}", think-time: 1ms}`}));
  writeFileSync(join(home.root,'burst.mjs'),`import {existsSync,writeFileSync} from 'node:fs';
const file=name=>new URL(name,import.meta.url);
export const contributions={steps:{hold:{run(){writeFileSync(file('./busy'),'');while(!existsSync(file('./sent')));}}}};`);
  const {project,plans,root,file}=parseProject(readFileSync(join(home.root,'load.yaml'),'utf8'),join(home.root,'load.yaml'));
  const worker=new Worker(new URL('../dist/journey/core-worker.js',import.meta.url),
    {workerData:{bundle:{project,plans,root,file},partition:{index:0,count:2},runId:'run-1',options:{trustTools:true},plugins:[],slots:new BigInt64Array(2)}});
  t.after(()=>worker.terminate());
  const answers=new Map();
  const finished=new Promise(resolve=>worker.on('message',message=>{
    if(message.type==='ready')worker.postMessage({type:'start',atUnixMs:Date.now()});
    else if(message.type==='samples'){worker.postMessage({type:'ack',batch:message.batch});}
    else if(message.type==='control')answers.set(message.id,message);
    else if(message.type==='done')resolve(message);
  }));
  await until(()=>existsSync(join(home.root,'busy')),finished);
  worker.postMessage({type:'control',id:1,execution:0,command:{kind:'pause'}});
  await delay(20);
  worker.postMessage({type:'cancel',id:1});
  writeFileSync(join(home.root,'sent'),'');
  await until(()=>answers.has(1),finished);
  assert.equal(answers.get(1).pool.paused,false);
  worker.postMessage({type:'control',id:2,execution:0,command:{kind:'pause'}});
  await until(()=>answers.has(2),finished);
  assert.equal(answers.get(2).pool.paused,true);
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
  const arrivals=async cores=>{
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
    return seen.length;
  };
  // A pause of the host while every user is busy skips arrivals on any number of cores. A real loss repeats.
  const tries=[];
  for(let attempt=0;attempt<3;attempt++){
    const one=await arrivals(1),four=await arrivals(4);
    if(Math.abs(four-one)<=Math.max(2,one*0.02))return;
    tries.push('one core '+one+', four '+four);
  }
  assert.fail(tries.join('; '));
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

test('a cancelled and a drained run stop every thread, and finished requests are saved',{timeout:60000},async t=>{
  const yaml=journey({row:'concurrency: 4\n    duration: 30s',step:'\n        think-time: 20ms'});
  for(const [option,cancelled] of [['signal',true],['drainSignal',false]]){
    target(t);
    const stop=new AbortController();
    const root=folder(t,yaml),directory=join(root,'out');
    const running=runJourney(join(root,'load.yaml'),{directory,signal:signal(),cores:2,[option]:stop.signal});
    await until(()=>seen.length>=20,running);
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

test('pause, resume and stop take effect in every thread, on two executions',{timeout:60000},async t=>{
  target(t);
  const yaml=journey({row:`concurrency: 4
    duration: 30s
  - scenario: other
    concurrency: 2
    duration: 30s`,step:'\n        think-time: 20ms'})+`  other:\n    steps:\n    - request: {url: ${url}other, think-time: 20ms}\n`;
  const controls=new ActiveControlRegistry({runId:'run-1',sessionId:'session-1'});
  const root=folder(t,yaml),directory=join(root,'out');
  const running=runJourney(join(root,'load.yaml'),{directory,signal:signal(),cores:2,controls});
  await until(()=>seen.length>=20,running);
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

test('a run on two cores explains its failed steps like a run on one',async t=>{
  target(t,(_request,response)=>response.end('{"state":"open","password":"PW-SERVER-42"}'));
  const yaml=journey({row:'concurrency: 6\n    iterations: 6',steps:`    - request:
        url: ${url}orders
        assert-jsonpath: [{jsonpath: $.state, expected-value: closed}]
    - request:
        url: ${url}orders
        assert-jsonpath: [{jsonpath: $.password, expected-value: x}]`});
  const explain=async cores=>{
    const root=folder(t,yaml),directory=join(root,'out');
    let found;
    await assert.rejects(runJourney(join(root,'load.yaml'),{directory,signal:signal(),cores,onSummary:run=>{found=run;}}));
    const saved=readFileSync(join(directory,'run-summary.json'),'utf8');
    assert.doesNotMatch(saved,/PW-SERVER|"open"/);
    return {...found,saved:JSON.parse(saved)};
  };
  const [one,two]=[await explain(1),await explain(2)];
  const rows=run=>run.failures.map(({failure:{elapsedMs,...failure},...local})=>({...local,failure}));
  assert.equal(two.failures.length,1);
  assert.equal(two.failures[0].failure.count,6);
  assert.equal(two.failures[0].failure.line,9);
  assert.equal(two.failures[0].actual,'"open"');
  assert.deepEqual(rows(two),rows(one));
  assert.equal(two.saved.failures[0].count,6);
});

test('failed steps of several threads are listed in the order they first failed',async()=>{
  const thread=async(...labels)=>{
    const found=collectFailures();
    for(const label of labels){
      found.add({error:Error('x'),scenario:'buy',step:{label,request:'/'+label},label,elapsedMs:1,secrets:()=>[]});
      await delay(5);
    }
    return found.keyed(()=>({path:'steps',file:''}));
  };
  const early=await thread('b','c'),late=await thread('a','b'),all=collectFailures();
  // The thread that failed last ends first.
  all.merge(late);
  all.merge(early);
  assert.deepEqual(all.list(()=>({path:'steps',file:''})).map(({failure})=>[failure.step,failure.count]),[['b',2],['c',1],['a',1]]);
});

test('two cores keep failing steps apart that differ only in their body',async t=>{
  let count=0;
  // The first user fails in the first step, the second user in the second step.
  target(t,(_request,response)=>{const at=++count;setTimeout(()=>{response.statusCode=at===2?201:200;response.end('{}');},at===1?0:300);});
  const step=text=>`    - label: same
      request: {url: "${url}x", method: POST, body: ${text}, status: 201}`;
  const root=folder(t,journey({row:'concurrency: 2\n    iterations: 1',steps:step('one')+'\n'+step('two')}));
  let found;
  await assert.rejects(runJourney(join(root,'load.yaml'),{directory:join(root,'out'),signal:signal(),cores:2,onSummary:run=>{found=run;}}));
  assert.deepEqual(found.failures.map(({failure})=>[failure.path,failure.count]).sort(),
    [['scenarios.buy.steps[0]',1],['scenarios.buy.steps[1]',1]]);
});

test('one verdict: a failure criterion on two cores fails like on one, with the same totals',async t=>{
  const yaml=journey({top:'reporting: [{module: passfail, criteria: [{subject: hits, condition: "!=", threshold: 5, stop: false}]}]',row:'concurrency: 4\n    iterations: 2'});
  for(const cores of [1,2]){
    // The first four requests are answered together, so all users are active at once.
    let waiting=[];
    target(t,(_request,response)=>{
      if(!waiting)return response.end('{}');
      waiting.push(response);
      if(waiting.length===4){for(const held of waiting)held.end('{}');waiting=undefined;}
    });
    const users=[];
    const root=folder(t,yaml),directory=join(root,'out');
    await assert.rejects(runJourney(join(root,'load.yaml'),{directory,signal:signal(),cores,onUsers:active=>users.push(active)}),{exitCode:3});
    assert.equal(total(directory),8);
    assert.equal(Math.max(...users),4,'the users of all threads add up');
    assert.equal(users.at(-1),0);
  }
});

test('a fail rule tolerates failed iterations on two cores like on one, and a failure outside it ends the run',async t=>{
  const steps=`    - label: covered
      request: /covered
    - label: other
      request: /other`;
  const top='baseURL: '+url.slice(0,-1)+'\nreporting: [{module: passfail, criteria: ["fail of covered > 60%"]}]';
  for(const cores of [1,2]){
    let covered=0;
    target(t,(request,response)=>{response.statusCode=request.url==='/covered'&&++covered%2?500:200;response.end('{}');});
    const {report,saved}=await run(t,journey({top,row:'concurrency: 4\n    iterations: 10',steps}),{cores});
    assert.deepEqual([report.completed,report.failedIterations,report.failed,covered],[20,20,0,40],cores+' cores');
    assert.equal(saved,60);
    target(t,(request,response)=>{response.statusCode=request.url==='/other'?500:200;response.end('{}');});
    await assert.rejects(run(t,journey({top,row:'concurrency: 4\n    iterations: 10',steps}),{cores}),/HTTP 500/);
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

// Plugins on several cores. Threads share no memory with the test, so plugins report through a file.
function plugged(t,contributions,yaml){
  const root=folder(t,yaml);
  writeFileSync(join(root,'burst.mjs'),`import {appendFileSync,readFileSync} from 'node:fs';
import {threadId,isMainThread} from 'node:worker_threads';
import {setTimeout as sleep} from 'node:timers/promises';
const note=(kind,value={})=>appendFileSync(new URL('./notes.ldjson',import.meta.url),JSON.stringify({kind,thread:threadId,main:isMainThread,...value})+'\\n');
const block=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
// The first refusal stops the other threads, so every thread gets here before one refuses.
const refuse=async(options,{partition})=>{
  note('create');
  while(readFileSync(new URL('./notes.ldjson',import.meta.url),'utf8').split('"create"').length<=partition.count)await sleep(5);
  throw Error('bad key '+options.key);
};
export const contributions=${contributions};
`);
  return {root,directory:join(root,'out'),
    run:(options={})=>runJourney(join(root,'load.yaml'),{directory:join(root,'out'),signal:signal(),trustTools:true,cores:2,...options}),
    notes(kind){
      let text='';
      try {text=readFileSync(join(root,'notes.ldjson'),'utf8');}catch{}
      return text.split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(note=>note.kind===kind);
    }};
}
const waves=`{create:(options,context)=>({
  async admit(user,iteration,{startsAtMs}){note('admit',{user,iteration,startsAtMs,partition:context.partition,users:context.users});return true;},
  close(){note('closed',{part:'scheduler'});},
})}`;
const sink=(body='')=>`{create(){return {async onSample(event){${body}note('sample',{of:event.sampleKind});},shutdown(){note('closed',{part:'output'});}};}}`;

test('a scheduler, data source, request hook, step and output work on two cores',{timeout:60000},async t=>{
  target(t);
  const project=plugged(t,`{
    schedulers:{s:${waves}},
    dataSources:{d:{create(options,context){note('data',{partition:context.partition,runId:context.runId});
      return {length:100,row:i=>({name:'n'+i}),close(){note('closed',{part:'data'});}};}}},
    requestHooks:{h:{create(options,context){note('hook',{partition:context.partition});
      return {beforeRequest(request){request.headers['x-signed']='yes';},close(){note('closed',{part:'hook'});}};}}},
    steps:{p:{run(options,context){note('step',{user:context.user,partition:context.partition});return 'done';},close(){note('closed',{part:'step'});}}},
    listeners:{csv:${sink()}},
  }`,journey({top:`plugins: [./burst.mjs]
outputs: [{plugin: "burst:csv"}]
datasets:
  users: {plugin: "burst:d", allocation: unique-per-iteration}`,row:'concurrency: 6\n    iterations: 2\n    duration: 30s\n    scheduler: {plugin: "burst:s"}',
    scenario:'\n    requestHooks: [{plugin: "burst:h"}]',steps:`    - request: {url: "${url}r?user=\${user.id}&row=\${data.users.name}"}
    - plugin: burst:p`}));
  const report=await project.run();
  assert.deepEqual([report.cores,report.completed,report.failed,report.plugins],[2,12,0,['burst']]);
  assert.equal(total(project.directory),12);
  const used=seen.map(item=>new URL(item.url,url).searchParams);
  assert.equal(new Set(used.map(query=>query.get('row'))).size,12,'no row repeats');
  assert.equal(new Set(used.map(query=>query.get('user'))).size,6);
  const parts=kind=>project.notes(kind).map(note=>note.partition.index+'/'+note.partition.count).sort();
  for(const kind of ['data','hook'])assert.deepEqual(parts(kind),['0/2','1/2'],kind);
  const admitted=project.notes('admit');
  assert.equal(new Set(admitted.map(note=>note.user+':'+note.iteration)).size,12);
  assert.ok(admitted.every(note=>!note.main&&note.users===6&&note.user%2===note.partition.index));
  assert.equal(new Set(admitted.map(note=>note.startsAtMs)).size,1,'one start in all threads');
  assert.equal(project.notes('step').length,12);
  // Only the process that writes has outputs, and it gets every sample once.
  assert.equal(project.notes('sample').filter(note=>note.of==='request').length,12);
  assert.ok(project.notes('sample').every(note=>note.main));
  const closed=project.notes('closed').map(note=>note.part).sort();
  assert.deepEqual(closed,['data','data','hook','hook','output','scheduler','scheduler','step','step']);
});

for(const [part,contributions,top,extra] of [
  ['scheduler',"{schedulers:{s:{create:refuse}}}",'',
    {row:'concurrency: 4\n    duration: 30s\n    scheduler: {plugin: "burst:s", with: {key: "${secret.KEY}"}}'}],
  ['data source',"{dataSources:{d:{create:refuse}}}",
    'datasets:\n  users: {plugin: "burst:d", with: {key: "${secret.KEY}"}}',{}],
  ['request hook',"{requestHooks:{h:{create:refuse}}}",'',
    {scenario:'\n    requestHooks: [{plugin: "burst:h", with: {key: "${secret.KEY}"}}]'}],
])test('a '+part+' that cannot be created in a thread ends the run like on one core, masked and before traffic',{timeout:60000},async t=>{
  target(t);
  const messages=[];
  for(const cores of [1,2]){
    const project=plugged(t,contributions,journey({top:'plugins: [./burst.mjs]\n'+top,row:'concurrency: 4',...extra}));
    await assert.rejects(project.run({cores,secrets:{KEY:'hunter2-secret'}}),error=>{messages.push(error.message);return true;});
    assert.equal(project.notes('create').length,cores);
    assert.equal(project.notes('create')[0].main,cores===1,'the threads create the parts');
  }
  assert.equal(messages[1],messages[0]);
  assert.match(messages[1],/bad key \[REDACTED\]/);
  assert.equal(seen.length,0);
});

test('a create that never ends in a thread is stopped by the plugin time limit',{timeout:30000},async t=>{
  target(t);
  const project=plugged(t,'{requestHooks:{h:{create:()=>new Promise(()=>{})}}}',
    journey({top:'plugins: [./burst.mjs]',scenario:'\n    requestHooks: [{plugin: "burst:h"}]'}));
  await assert.rejects(project.run({pluginTimeoutMs:500}),/burst:h create\(\) did not finish within 500 ms/);
  assert.equal(seen.length,0);
});

test('a thread loads no project file without consent',{timeout:30000},async t=>{
  const project=plugged(t,'{}',journey({top:'plugins: [./burst.mjs]'}));
  writeFileSync(join(project.root,'burst.mjs'),`import {writeFileSync} from 'node:fs';
writeFileSync(new URL('./imported',import.meta.url),'');
export const contributions={};`);
  const prepared=parseProject(readFileSync(join(project.root,'load.yaml'),'utf8'),join(project.root,'load.yaml'));
  const worker=new Worker(new URL('../dist/journey/core-worker.js',import.meta.url),
    {workerData:{bundle:{project:prepared.project,plans:prepared.plans,root:prepared.root,file:prepared.file},
      partition:{index:0,count:2},runId:'run-1',options:{},plugins:[]}});
  t.after(()=>worker.terminate());
  const messages=[];
  await new Promise(resolve=>worker.on('message',message=>{messages.push(message);if(message.type==='done')resolve();}));
  assert.equal(messages[0].type,'refused');
  assert.match(messages[0].message,/use --trust-tools/);
  assert.ok(!readdirSync(project.root).includes('imported'));
});

test('two executions on two cores: pause one, change the rate of the scheduler of the other',{timeout:60000},async t=>{
  target(t);
  // Each thread sends its share of the total rate.
  const project=plugged(t,`{schedulers:{rate:{create:(options,context)=>{
    let perSecond=20,next=0;
    return {
      async admit(user,iteration,{startsAtMs,signal}){
        next=Math.max(next,startsAtMs)+1000*context.partition.count/perSecond;
        await sleep(Math.max(0,next-Date.now()),undefined,{signal});
        return true;
      },
      control:{capabilities:[{kind:'throughput'}],
        async snapshot(){return {perSecond};},
        apply(command){
          if(command.value===13)throw Error('unlucky');
          perSecond=command.value;next=0;note('rate',{value:command.value});
          return {status:'applied',observed:{perSecond}};
        }},
    };
  }}}}`,journey({top:'plugins: [./burst.mjs]',row:`concurrency: 4
    duration: 30s
    scheduler: {plugin: "burst:rate"}
  - scenario: other
    concurrency: 4
    duration: 30s`,step:'\n        think-time: 20ms'})+`  other:\n    steps:\n    - request: {url: ${url}other, think-time: 20ms}\n`);
  const controls=new ActiveControlRegistry({runId:'run-1',sessionId:'session-1'});
  const running=project.run({controls});
  await until(()=>seen.some(item=>item.url==='/r'),running);
  const [buy,other]=controls.targets().map(item=>item.actorId);
  assert.ok(controls.targets()[0].capabilities.some(capability=>capability.kind==='throughput'));
  const revisions={};
  const command=(actorId,kind,extra={})=>{
    const revision=revisions[actorId]??0;
    revisions[actorId]=revision+1;
    return controls.command(actorId,{kind,runId:'run-1',sessionId:'session-1',correlationId:actorId+revision,
      previousRevision:revision,revision:revision+1,...extra});
  };
  const paused=await command(other,'pause');
  assert.equal(paused.status,'applied',JSON.stringify(paused));
  const changed=await command(buy,'throughput',{value:100,unit:'rps'});
  assert.equal(changed.status,'applied',JSON.stringify(changed));
  assert.equal(changed.observed.perSecond,100);
  assert.equal(changed.observed.users,4);
  assert.equal(changed.observed.paused,false);
  await delay(300);
  const before=seen.length;
  await delay(1000);
  const sent=seen.slice(before);
  assert.ok(sent.every(item=>item.url==='/r'),'the paused execution sends nothing');
  assert.ok(sent.length>70&&sent.length<130,sent.length+' requests in a second at 100');
  await controls.refresh?.();
  const [first,second]=controls.targets();
  assert.equal(first.observed.users,4);
  assert.ok(first.observed.admitted>0);
  assert.deepEqual([first.observed.paused,second.observed.paused],[false,true]);
  assert.equal(project.notes('rate').length,2,'every thread got the command');
  const refused=await command(buy,'throughput',{value:13,unit:'rps'});
  assert.equal(refused.status,'rejected');
  assert.match(JSON.stringify(refused),/unlucky/);
  await command(other,'resume');
  await command(buy,'stop');
  await command(other,'stop');
  await running;
  assert.equal(total(project.directory),seen.length);
});

test('a live command shows its new value at once and is dropped when it times out, as on one core',{timeout:60000},async t=>{
  for(const cores of [1,2]){
    target(t);
    const project=plugged(t,`{schedulers:{rate:{create:()=>{
      let perSecond=20;
      return {
        async admit(user,iteration,{signal}){await sleep(20,undefined,{signal});return true;},
        control:{capabilities:[{kind:'throughput'}],
          // The answer is older than it looks.
          async snapshot(){const value=perSecond;await sleep(100);return {perSecond:value};},
          async apply(command,signal){
            if(command.value===99)await sleep(1000,undefined,{signal});
            perSecond=command.value;note('rate',{value:command.value});
            return {status:'applied',observed:{perSecond}};
          }},
      };
    }}}}`,journey({top:'plugins: [./burst.mjs]',row:'concurrency: 2\n    duration: 30s\n    scheduler: {plugin: "burst:rate"}'}));
    const controls=new ActiveControlRegistry({runId:'run-1',sessionId:'session-1'});
    const running=project.run({controls,cores});
    await until(()=>seen.length>=5,running);
    let revision=0;
    const command=(kind,extra={})=>controls.command(controls.targets()[0].actorId,{kind,runId:'run-1',sessionId:'session-1',
      correlationId:'c'+revision,previousRevision:revision,revision:++revision,...extra});
    for(const value of [5,7])
      assert.equal((await command('throughput',{value,unit:'rps'})).observed.perSecond,value,'on '+cores);
    assert.equal((await command('throughput',{value:99,unit:'rps',deadlineMs:200})).status,'timeout');
    await delay(1200);
    assert.ok(!project.notes('rate').some(note=>note.value===99),'on '+cores);
    const stopped=await command('stop');
    assert.equal(stopped.status,'applied',JSON.stringify(stopped));
    await running;
  }
});

test('threads take the Node.js options of the command, but not a profiler',{timeout:60000},async t=>{
  target(t);
  const root=folder(t,journey({row:'concurrency: 4\n    iterations: 1'}));
  writeFileSync(join(root,'pre.mjs'),"import {appendFileSync} from 'node:fs';\nimport {isMainThread} from 'node:worker_threads';\nappendFileSync(new URL('./loaded.txt',import.meta.url),isMainThread?'main\\n':'thread\\n');\n");
  const cli=(name,...options)=>promisify(execFile)(process.execPath,[...options,resolve('dist/cli.js'),'run','load.yaml','--cores','2','--output',name],{cwd:root,timeout:30000});
  await cli('one','--import','./pre.mjs');
  assert.deepEqual(readFileSync(join(root,'loaded.txt'),'utf8').trim().split('\n').sort(),['main','thread','thread']);
  await cli('two','--cpu-prof','--cpu-prof-dir=prof');
  assert.equal(readdirSync(join(root,'prof')).length,1);
  assert.equal(seen.length,8);
});

test('a scheduler that fails in one thread stops every thread, as on one core',{timeout:30000},async t=>{
  target(t);
  const project=plugged(t,`{schedulers:{s:{create:(options,context)=>({async admit(user,iteration){
    await sleep(20);
    if(context.partition.index===1&&iteration===5)throw Error('no more');
    return true;
  }})}}}`,journey({top:'plugins: [./burst.mjs]',row:'concurrency: 4\n    duration: 20s\n    scheduler: {plugin: "burst:s"}'}));
  const started=Date.now();
  await assert.rejects(project.run(),/Plugin burst:s admit\(\) failed at execution\[0\]\.scheduler .*no more/);
  assert.ok(Date.now()-started<10000);
  assert.equal(total(project.directory),seen.length);
});

test('a slow output and a stalled thread slow a run on two cores and lose nothing',{timeout:90000},async t=>{
  target(t);
  const project=plugged(t,`{
    requestHooks:{stall:{create:(options,context)=>{let calls=0;return {beforeRequest(){if(context.partition.index===1&&++calls===20)block(8000);}};}}},
    listeners:{csv:{create(){let first=true;return {async onSample(event){if(first){first=false;await sleep(6000);}note('sample',{of:event.sampleKind});}};}}},
  }`,journey({top:'plugins: [./burst.mjs]\noutputs: [{plugin: "burst:csv"}]',row:'concurrency: 40\n    iterations: 250',
    scenario:'\n    requestHooks: [{plugin: "burst:stall"}]'}));
  const report=await project.run();
  assert.deepEqual([report.completed,report.failed],[10000,0]);
  assert.equal(seen.length,10000);
  assert.equal(total(project.directory),10000);
  assert.equal(project.notes('sample').filter(note=>note.of==='request').length,10000);
});

test('a drain loses no sample of a finished request, also with a slow output',{timeout:60000},async t=>{
  target(t);
  const project=plugged(t,`{listeners:{csv:${sink("await sleep(5);")}}}`,
    journey({top:'plugins: [./burst.mjs]\noutputs: [{plugin: "burst:csv"}]',row:'concurrency: 8\n    duration: 30s'}));
  const drain=new AbortController();
  const running=project.run({drainSignal:drain.signal});
  await until(()=>seen.length>=400,running);
  drain.abort();
  assert.equal((await running).drained,true);
  assert.equal(total(project.directory),seen.length);
  assert.equal(project.notes('sample').filter(note=>note.of==='request').length,seen.length);
});
