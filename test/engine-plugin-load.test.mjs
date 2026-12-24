// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {createConnection} from 'node:net';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {compileJourney,planJourney,runJourney} from '../dist/journey/api.js';
import {executeProject} from '../dist/journey/engine.js';
import {readProject} from '../dist/journey/project.js';
import {prepareDatasets} from '../dist/journey/variables.js';
import {ActiveControlRegistry} from '../dist/controls/registry.js';
import {serveControlIpc} from '../dist/controls/ipc.js';
import {reviewJourney} from '../dist/assistant/journey-run.js';
import {minimumVersion,validate} from '../dist/schemas/index.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
let hits=[],serverDelay=0;
const server=createServer((request,response)=>{
  hits.push({url:request.url,at:Date.now()});
  setTimeout(()=>response.end('{}'),serverDelay);
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
server.unref();
const url='http://127.0.0.1:'+server.address().port+'/';

/** Each test writes one plugin file. It reports to the test through this object. */
let seen;
function project(t,yaml,contributions,files={}){
  const root=mkdtempSync(join(tmpdir(),'engine-load-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  hits=[];serverDelay=0;
  seen=globalThis.pluginSeen={events:[],samples:[]};
  const all={'buy.yaml':yaml,...(contributions&&{'plugins/burst.mjs':
    'const seen=globalThis.pluginSeen;\nconst never=()=>new Promise(()=>{});\nexport const contributions='+contributions+';\n'}),...files};
  for(const [name,text] of Object.entries(all)){
    mkdirSync(dirname(join(root,name)),{recursive:true});
    writeFileSync(join(root,name),text);
  }
  return root;
}
const run=(root,options={})=>runJourney(join(root,'buy.yaml'),{directory:join(root,'out'),trustTools:true,...options});

function journey({row='',top='',path='${user.id}/${iteration.id}'}={}){
  return `plugins: [./plugins/burst.mjs]
${top}
execution:
- scenario: buy
  ${row}
scenarios:
  buy:
    steps:
    - request: {url: "${url}${path}"}
`;
}
const scheduled=(row='',top,path)=>journey({row:'scheduler: {plugin: "burst:s"}\n  '+row,top,path});
const scheduler=body=>`{schedulers:{s:{create:(options,context)=>{seen.context=context;seen.options=options;return ${body};}}}}`;
const always=scheduler('{admit:(user,iteration)=>{seen.events.push([user,iteration]);return true},close(){seen.events.push("closed")}}');

async function control(registry,kind,extra={}){
  const [row]=registry.targets();
  const revision=(row.revision??0);
  return registry.command(row.actorId,{kind,runId:'demo',sessionId:'session',correlationId:kind+revision,
    previousRevision:revision,revision:revision+1,deadlineMs:2000,...extra});
}
const registry=()=>new ActiveControlRegistry({runId:'demo',sessionId:'session'});
async function until(check){
  for(let i=0;i<600&&!check();i++)await delay(5);
  assert.ok(check(),'condition not reached');
}

test('a wave scheduler starts each wave on time',{timeout:20000},async t=>{
  const root=project(t,scheduled('concurrency: 4\n  iterations: 1\n  duration: 10s'),scheduler(`{async admit(user,iteration,{startsAtMs,signal}){
    seen.startsAtMs=startsAtMs;seen.events.push(user);
    const wave=Math.floor(user/2)+iteration-1;
    await new Promise(done=>setTimeout(done,Math.max(0,startsAtMs+wave*400-Date.now())));
    return true;
  }}`));
  // The first run loads the request client, so the timed run starts warm.
  await run(root,{directory:join(root,'warm')});
  hits=[];seen.events=[];
  const report=await run(root);
  assert.deepEqual(report.plugins,['burst']);
  assert.equal(report.completed,4);
  assert.deepEqual(seen.events.sort(),[0,1,2,3]);
  assert.equal(seen.context.users,4);
  assert.equal(seen.context.durationMs,10000);
  assert.equal(seen.context.scenario,'buy');
  for(const hit of hits){
    const user=Number(hit.url.split('/')[1])-1,late=hit.at-seen.startsAtMs-Math.floor(user/2)*400;
    assert.ok(late>=-5&&late<50,'user '+user+' was '+late+' ms from its wave');
  }
});

test('a scheduler row beside an ordinary row keeps to its own scenario',{timeout:10000},async t=>{
  const root=project(t,`plugins: [./plugins/burst.mjs]
execution:
- {scenario: plain, iterations: 1}
- {scenario: buy, iterations: 2, duration: 5s, scheduler: {plugin: "burst:s"}}
scenarios:
  plain: {steps: [{request: {url: "${url}plain"}}]}
  buy: {steps: [{request: {url: "${url}buy"}}]}
`,always);
  await run(root);
  assert.equal(seen.context.scenario,'buy');
  assert.deepEqual(seen.events,[[0,1],[0,2],'closed']);
  assert.equal(hits.length,3);
});

test('iteration limit holds although the scheduler always says yes',{timeout:10000},async t=>{
  const root=project(t,scheduled('concurrency: 2\n  iterations: 3\n  duration: 30s'),always);
  const report=await run(root);
  assert.equal(report.completed,6);
  assert.equal(hits.length,6);
  assert.ok(seen.events.every(event=>event==='closed'||event[1]<=3));
  assert.equal(seen.events.filter(event=>event==='closed').length,1);
});

const stuck=scheduler('{admit:()=>{seen.events.push("admit");return never()}}');

test('a deadline ends a scheduler that ignores its signal',{timeout:10000},async t=>{
  const root=project(t,scheduled('concurrency: 2\n  iterations: 5\n  duration: 600ms'),stuck);
  const started=Date.now();
  const report=await run(root);
  assert.ok(Date.now()-started>=550&&Date.now()-started<3000);
  assert.equal(report.completed,0);
  assert.equal(hits.length,0);
});

test('stop and Ctrl-C end a scheduler that ignores its signal',{timeout:10000},async t=>{
  const root=project(t,scheduled('concurrency: 2\n  duration: 60s'),stuck);
  const controls=registry();
  const stopped=run(root,{controls});
  await until(()=>seen.events.length===2);
  assert.equal((await control(controls,'stop')).status,'applied');
  assert.equal((await stopped).completed,0);

  const abort=new AbortController();
  const interrupted=run(root,{signal:abort.signal,directory:join(root,'second')});
  await until(()=>seen.events.length===4);
  abort.abort(Error('interrupted by test'));
  await assert.rejects(interrupted,/interrupted by test/);
  assert.equal(hits.length,0);
});

test('pause holds a user the scheduler already let go, until resume',{timeout:10000},async t=>{
  const root=project(t,scheduled('iterations: 1\n  duration: 30s'),
    scheduler('{admit:()=>new Promise(done=>{seen.release=()=>done(true)})}'));
  const controls=registry();
  const running=run(root,{controls});
  await until(()=>seen.release);
  assert.equal((await control(controls,'pause')).status,'applied');
  seen.release();
  await delay(200);
  assert.equal(hits.length,0);
  assert.equal((await control(controls,'resume')).status,'applied');
  assert.equal((await running).completed,1);
  assert.equal(hits.length,1);
});

for(const [name,answer,reason] of [['throws','(()=>{throw Error("wave broke "+seen.options.token)})()','wave broke [REDACTED]'],
  ['answers without a boolean','"yes"','expected true or false, not string']])
  test('admit that '+name+' fails the run and lets other users finish',{timeout:10000},async t=>{
    const root=project(t,scheduled('concurrency: 2\n  duration: 30s').replace('{plugin: "burst:s"}','{plugin: "burst:s", with: {token: "${secret.KEY}"}}'),
      scheduler(`{async admit(user,iteration){
        if(user===0){await new Promise(done=>setTimeout(done,150));return ${answer};}
        if(iteration>1)await new Promise(done=>setTimeout(done,60000).unref());
        return true;
      }}`));
    serverDelay=300;
    const samples=[];
    await assert.rejects(run(root,{secrets:{KEY:'topsecret'},sample:sample=>samples.push(sample)}),error=>{
      assert.match(error.message,/^Plugin burst:s admit\(\) failed at execution\[0\]\.scheduler \(buy\.yaml:\d+\): /);
      assert.ok(error.message.endsWith(reason),error.message);
      return true;
    });
    assert.equal(hits.length,1);
    assert.deepEqual(samples.filter(s=>s.sampleKind==='request').map(s=>s.outcome),['passed']);
  });

test('a scheduler cannot take a host control',async t=>{
  const root=project(t,scheduled('duration: 5s'),scheduler('{admit:()=>true,control:{capabilities:[{kind:"pause"}],apply(){}},close(){seen.events.push("closed")}}'));
  await assert.rejects(run(root),/burst:s create\(\) failed.*cannot add the control pause/);
  assert.equal(hits.length,0);
  assert.deepEqual(seen.events,['closed']);
});

test('the control socket changes the rate and refuses other kinds',{timeout:15000},async t=>{
  const root=project(t,scheduled('duration: 30s'),scheduler(`(()=>{let gap=2000,wake=()=>{};return {
    async admit(user,iteration,{signal}){
      if(iteration>1)await new Promise(done=>{const timer=setTimeout(done,gap);wake=()=>{clearTimeout(timer);done()};
        signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});});
      return true;
    },
    control:{capabilities:[{kind:'throughput'}],apply(command){gap=1000/command.target;wake();return {status:'applied',observed:{rate:command.target}}}}
  }})()`));
  const controls=registry();
  const folder=mkdtempSync(join(tmpdir(),'ctl-'));
  chmodSync(folder,0o700);
  const path=join(folder,'s'),token='0123456789abcdef0123';
  const ipc=await serveControlIpc(controls,{path,token,runId:'demo',runnerId:'local'});
  t.after(async()=>{await ipc.close();rmSync(folder,{recursive:true,force:true});});
  const send=body=>new Promise((resolve,reject)=>{
    let text='';
    const socket=createConnection(path,()=>socket.write(JSON.stringify({id:'1',token,...body})+'\n'));
    socket.on('data',chunk=>{text+=chunk;}).on('end',()=>resolve(JSON.parse(text))).on('error',reject);
  });
  let sent=0;
  const command=async(kind,extra={})=>{
    const {targets:[row]}=await send({op:'targets'});
    const answer=await send({op:'command',actorId:row.actorId,command:{kind,runId:'demo',sessionId:'session',
      correlationId:'c'+sent++,previousRevision:row.revision,revision:row.revision+1,...extra}});
    return answer.receipt??answer;
  };
  const running=run(root,{controls});
  t.after(async()=>{for(const row of controls.targets())await control(controls,'stop');await running.catch(()=>{});});
  await until(()=>hits.length===1);
  const changed=await command('throughput',{target:50});
  assert.equal(changed.status,'applied',JSON.stringify(changed));
  assert.equal(changed.observed.rate,50);
  await until(()=>hits.length>=10);
  assert.equal((await command('properties',{value:{a:1}})).status,'rejected');
  assert.equal((await command('pause')).status,'applied');
  await delay(100);
  const held=hits.length;
  await delay(200);
  assert.equal(hits.length,held);
  assert.equal((await command('stop')).status,'applied');
  await running;
});

const rows=(count,extra='')=>`{dataSources:{d:{create(options,context){seen.options=options;seen.context=context;return {
  ${extra}
  row:index=>index<${count}?{name:'n'+index}:undefined,close(){seen.events.push('closed')}}}}}}`;
const data=({allocation,exhaustion,row})=>journey({row,path:'${data.users.name}',top:'datasets:\n  users: {plugin: "burst:d", allocation: '+
  allocation+', exhaustion: '+exhaustion+'}'});
const names=()=>hits.map(hit=>hit.url.slice(1)).sort();

test('a data source gives a row per iteration or per user',{timeout:10000},async t=>{
  const each=project(t,data({allocation:'unique-per-iteration',exhaustion:'error',row:'concurrency: 2\n  iterations: 2'}),rows(4,'length:4,'));
  await run(each,{controls:registry()});
  assert.deepEqual(names(),['n0','n1','n2','n3']);
  assert.equal(seen.context.scenario,'');
  assert.equal(seen.context.runId,'demo');
  assert.deepEqual(seen.events,['closed']);
  const user=project(t,data({allocation:'unique-per-user',exhaustion:'error',row:'concurrency: 2\n  iterations: 2'}),rows(2));
  await run(user);
  assert.deepEqual(names(),['n0','n0','n1','n1']);
});

test('a data source that ends stops the run, and reuse starts over',{timeout:10000},async t=>{
  const short=project(t,data({allocation:'unique-per-iteration',exhaustion:'error',row:'iterations: 3'}),rows(2));
  await assert.rejects(run(short),/Dataset exhausted: users/);
  assert.equal(hits.length,2);
  assert.deepEqual(seen.events,['closed']);
  const reused=project(t,data({allocation:'unique-per-iteration',exhaustion:'reuse',row:'iterations: 3'}),rows(2,'length:2,'));
  await run(reused);
  assert.deepEqual(names(),['n0','n0','n1']);
});

for(const [name,exhaustion,extra,message] of [
  ['reuse without length','reuse','',/exhaustion: reuse needs a data source with a length/],
  ['too few rows for a fixed run','error','length:2,',/Dataset exhausted: users needs 3 rows, found 2/]])
  test('a data source with '+name+' ends the run before traffic and is closed once',async t=>{
    const root=project(t,data({allocation:'unique-per-iteration',exhaustion,row:'iterations: 3'}),rows(2,extra));
    await assert.rejects(run(root),message);
    assert.equal(hits.length,0);
    assert.deepEqual(seen.events,['closed']);
  });

test('two partitions of a data source never share a row',()=>{
  for(const length of [6,undefined]){
    const source={length,row:index=>index<6?{id:index}:undefined};
    const read=index=>{
      const {datasets:[users]}=prepareDatasets({datasets:{users:{plugin:'p:d',allocation:'unique-per-iteration'}}},'.',[],
        {index,count:2},new Map([['users',source]]));
      return [users.next().id,users.next().id,users.next().id];
    };
    assert.deepEqual([read(0),read(1)],[[0,2,4],[1,3,5]]);
  }
});

const sink=(body='',create='')=>`{listeners:{csv:{create(config,context){seen.context=context;seen.options=config;${create}
  return {prepare(){seen.events.push('prepare')},startup(){seen.events.push('startup')},
    ${body||"onSample(event){seen.samples.push(structuredClone(event));event.outcome='changed';},"}
    shutdown(){seen.events.push('shutdown')},postProcess(){seen.events.push('postProcess')}}}}}}`;
const output=(row,extra='')=>journey({row,path:'x',top:'outputs:\n- {plugin: "burst:csv"'+extra+'}'});
function saved(directory){
  const totals={};
  for(const line of readFileSync(join(directory,'maxoperf-kpis.ldjson'),'utf8').trim().split('\n')){
    const row=JSON.parse(line);
    if(row.outcome!=='all'||row.label==='COMBINED')continue;
    const key=[row.label,row.sample_kind].join(' ');
    totals[key]=(totals[key]??0)+row.count;
  }
  return totals;
}

test('an output gets every sample once, and saved results equal a run without it',{timeout:10000},async t=>{
  const root=project(t,output('concurrency: 3\n  iterations: 4'),sink());
  const samples=[];
  await run(root,{sample:sample=>samples.push(sample)});
  assert.deepEqual(seen.events,['prepare','startup','shutdown','postProcess']);
  assert.equal(samples.length,36);
  assert.deepEqual(seen.samples,samples.map(sample=>({kind:'observation',timestamp:sample.timestampMs,...sample})));
  await assert.rejects(seen.context.emit({kind:'x',timestamp:0}),/Journey outputs cannot emit samples/);
  const plain=project(t,output('concurrency: 3\n  iterations: 4').replace(/outputs:\n.*\n/,''),sink());
  await run(plain);
  assert.deepEqual(saved(join(root,'out')),saved(join(plain,'out')));
  assert.equal(saved(join(root,'out'))['buy request'],12);
});

test('an output that throws gets no more samples and fails the run at its end',{timeout:10000},async t=>{
  const root=project(t,output('iterations: 5'),sink("onSample(){seen.events.push('sample');throw Error('disk full '+seen.options.token)},",''),{});
  writeFileSync(join(root,'buy.yaml'),output('iterations: 5',', with: {token: "${secret.KEY}"}'));
  const samples=[];
  await assert.rejects(run(root,{secrets:{KEY:'topsecret'},sample:sample=>samples.push(sample)}),
    {message:/^Output burst:csv onSample\(\) failed at outputs\[0\] \(buy\.yaml:\d+\): disk full \[REDACTED\]$/});
  assert.equal(hits.length,5);
  assert.equal(samples.length,15);
  assert.deepEqual(seen.events,['prepare','startup','sample','shutdown','postProcess']);
});

test('a slow output slows users instead of growing without limit',{timeout:20000},async t=>{
  const root=project(t,output('concurrency: 2\n  iterations: 200'),sink('onSample(){return never()},'));
  let samples=0,atFirstPause;
  const running=run(root,{pluginTimeoutMs:600,sample:()=>samples++});
  await delay(450);
  atFirstPause=samples;
  await assert.rejects(running,{message:/^Plugin burst:csv onSample\(\) did not finish within 600 ms at outputs\[0\] \(buy\.yaml:\d+\)$/});
  assert.ok(atFirstPause>=256&&atFirstPause<=258,'samples while the output was stuck: '+atFirstPause);
  assert.equal(samples,1200);
  assert.equal(hits.length,400);
});

const every=({schedulers='',dataSources='',listeners=''}={})=>`{
  schedulers:{s:{create(options){seen.scheduler=options;${schedulers};return {admit:()=>true,close(){seen.events.push('s closed')}}}}},
  dataSources:{d:{create(options){seen.data=options;${dataSources};return {row:()=>({}),close(){seen.events.push('d closed')}}}}},
  listeners:{csv:{create(config){seen.output=config;${listeners};return {onSample(){},shutdown(){seen.events.push('o closed')}}}}},
}`;
const all=(token='')=>`plugins: [./plugins/burst.mjs]
datasets:
  users: {plugin: "burst:d"${token}}
outputs:
- {plugin: "burst:csv"${token}}
execution:
- {scenario: buy, duration: 30s, iterations: 1, scheduler: {plugin: "burst:s"${token}}}
scenarios:
  buy: {steps: [{request: {url: "${url}x"}}]}
`;

test('secrets reach each part and stay out of results',async t=>{
  const root=project(t,all(', with: {token: "${secret.KEY}"}'),every());
  await run(root,{secrets:{KEY:'topsecret'}});
  assert.deepEqual([seen.scheduler.token,seen.data.token,seen.output.token],['topsecret','topsecret','topsecret']);
  for(const name of readdirSync(join(root,'out')))assert.ok(!readFileSync(join(root,'out',name),'utf8').includes('topsecret'),name);
});

for(const [part,closed] of [['dataSources',[]],['schedulers',['d closed']],['listeners',['d closed','s closed']]])
  test('a throwing create of '+part+' ends the run before traffic, masked, and closes earlier parts',async t=>{
    const root=project(t,all(', with: {token: "${secret.KEY}"}'),every({[part]:'throw Error("bad "+(options??config).token)'.replace('options??config',part==='listeners'?'config':'options')}));
    await assert.rejects(run(root,{secrets:{KEY:'topsecret'}}),error=>{
      assert.match(error.message,/create\(\) failed.*: bad \[REDACTED\]$/);
      return true;
    });
    assert.equal(hits.length,0);
    assert.deepEqual(seen.events.sort(),closed);
  });

for(const [part,id] of [['dataSources','burst:d'],['schedulers','burst:s'],['listeners','burst:csv']])
  test('a create of '+part+' that never ends is stopped and named',{timeout:10000},async t=>{
    const root=project(t,all(),every({[part]:'return never()'}));
    await assert.rejects(run(root,{pluginTimeoutMs:300}),{message:new RegExp('^Plugin '+id+' create\\(\\) did not finish within 300 ms at \\S+ \\(buy\\.yaml:\\d+\\)$')});
    assert.equal(hits.length,0);
    const abort=new AbortController();
    setTimeout(()=>abort.abort(Error('interrupted by test')),200);
    await assert.rejects(run(root,{signal:abort.signal,directory:join(root,'second')}),/interrupted by test/);
  });

for(const phase of ['prepare','startup'])
  test('an output '+phase+' that never ends is stopped before traffic',{timeout:10000},async t=>{
    const root=project(t,output('iterations: 1'),`{listeners:{csv:{create:()=>({${phase}:never,onSample(){},shutdown(){seen.events.push('shutdown')}})}}}`);
    await assert.rejects(run(root,{pluginTimeoutMs:300}),{message:new RegExp('^Plugin burst:csv '+phase+'\\(\\) did not finish within 300 ms at outputs\\[0\\] \\(buy\\.yaml:\\d+\\)$')});
    assert.equal(hits.length,0);
    assert.deepEqual(seen.events,['shutdown']);
  });

for(const [part,call,body] of [
  ['listeners','shutdown',{listeners:'return {onSample(){},shutdown:never}'}],
  ['listeners','postProcess',{listeners:'return {onSample(){},postProcess:never}'}],
  ['schedulers','close',{schedulers:'return {admit:()=>true,close:never}'}],
  ['dataSources','close',{dataSources:'return {row:()=>({}),close:never}'}]])
  test(call+' of '+part+' that never ends or throws is reported and keeps the verdict',{timeout:10000},async t=>{
    const root=project(t,all(),every(body));
    const warnings=[];
    const report=await run(root,{pluginTimeoutMs:300,onWarning:message=>warnings.push(message)});
    assert.equal(report.completed,1);
    assert.equal(warnings.length,1,warnings.join());
    assert.match(warnings[0],new RegExp(call+'\\(\\) did not finish within 300 ms'));
    const broken=project(t,all(),every({[part]:Object.values(body)[0].replace(call+':never',call+'(){throw Error("flush broke")}')}));
    warnings.length=0;
    assert.equal((await run(broken,{onWarning:message=>warnings.push(message)})).completed,1);
    assert.match(warnings.join(),new RegExp(call+'\\(\\) failed at [^:]+ \\(buy\\.yaml:\\d+\\): flush broke'));
  });

test('a close problem never hides an earlier error',async t=>{
  const root=project(t,all(),every({schedulers:'return {admit:()=>{throw Error("first")},close(){throw Error("second")}}'}));
  const warnings=[];
  await assert.rejects(run(root,{onWarning:message=>warnings.push(message)}),/admit\(\) failed.*first$/);
  assert.match(warnings.join(),/second/);
});

const node=(args,cwd,env={})=>new Promise(done=>{
  execFile(process.execPath,args,{cwd,timeout:60000,env:{...process.env,HOME:cwd,...env}},(error,stdout,stderr)=>
    done({code:error?error.code??error.signal:0,stdout,stderr}));
});
const lingering=`{schedulers:{s:{create:()=>{setInterval(()=>{},1000);return {admit:()=>true}}}}}`;

test('the command closes a process that a plugin keeps open, and lists the plugins',{timeout:40000},async t=>{
  const root=project(t,scheduled('iterations: 1\n  duration: 5s'),lingering);
  const text=await node([cli,'run','buy.yaml','--trust-tools','--output','text'],root);
  assert.equal(text.code,0,text.stderr);
  assert.match(text.stdout,/Plugins: burst\n/);
  assert.match(text.stderr,/A plugin left work running\. Closing\./);
  const json=await node([cli,'run','buy.yaml','--trust-tools','--json','--output','json'],root);
  assert.equal(json.code,0,json.stderr);
  const result=JSON.parse(json.stdout.trim().split('\n').at(-1));
  assert.deepEqual(result.plugins,['burst']);
  assert.equal(minimumVersion('journey-run-result',result),'1.3.0');
  assert.deepEqual(validate('journey-run-result','1.3.0',result),[]);
  assert.notDeepEqual(validate('journey-run-result','1.3.0',{...result,plugins:[1]}),[]);
});

test('a project whose package.json has no type loads a plugin file without a Node.js warning',{timeout:40000},async t=>{
  const root=project(t,'plugins: [./burst.js]\n'+
    'execution:\n  - {scenario: buy, iterations: 1}\nscenarios:\n  buy: {steps: [{request: {url: "'+url+'"}}]}\n',undefined,
  {'package.json':'{"name":"shop"}','burst.js':"process.emitWarning('from the plugin');\nexport const contributions={steps:{pay:{async run(){return {};}}}};\n"});
  for(const args of [['run','buy.yaml','--trust-tools'],['sdk','check','./burst.js']]){
    const {error,stderr}=await new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:root},
      (error,stdout,stderr)=>done({error,stderr})));
    assert.equal(error,null,stderr);
    assert.doesNotMatch(stderr,/no type|not specified|MODULE_TYPELESS/);
    assert.match(stderr,/from the plugin/);
  }
});

test('miniperf ci refuses a journey that names a package and still runs the later file',{timeout:60000},async t=>{
  const slow=`version: 1
execution:
- {scenario: slow, iterations: 1}
scenarios:
  slow:
    steps:
    - request: {url: "${url}slow", thinkTime: 8s}
    - request: {url: "${url}slow", assert: {status: 500}}
`;
  const first=`version: 1
plugins: [burst-pack]
execution:
- {scenario: buy, iterations: 1, duration: 5s, scheduler: {plugin: "burst:s"}}
scenarios:
  buy: {steps: [{request: {url: "${url}first"}}]}
`;
  const root=project(t,first,undefined,{'a.miniperf.yaml':first,'b.miniperf.yaml':slow,
    'node_modules/burst-pack/package.json':JSON.stringify({name:'burst-pack',version:'1.0.0',type:'module',exports:'./index.js'}),
    'node_modules/burst-pack/index.js':`export default {manifest:{id:'burst',packageVersion:'1.0.0',sdkVersion:'0.1.0',configSchema:{},hooks:[],sampleKinds:[],controls:[],capabilities:[]},
      contributions:{schedulers:{s:{create:()=>{setInterval(()=>{},1000);return {admit:()=>true}}}}}};`});
  rmSync(join(root,'buy.yaml'));
  const result=await node([cli,'ci','--tests','*.miniperf.yaml'],root,{MINIPERF_ALLOW_UNSIGNED_PLUGINS:'1'});
  assert.equal(result.code,1,result.stdout+result.stderr);
  assert.match(result.stdout,/a\.miniperf\.yaml/);
  assert.match(result.stdout,/b\.miniperf\.yaml/);
  assert.match(result.stdout+result.stderr,/Plugin package burst-pack is named by this project and runs code/);
  assert.equal(hits.filter(hit=>hit.url==='/slow').length,2);
  assert.equal(hits.filter(hit=>hit.url==='/first').length,0);
});

const loud=`(()=>{seen.events.push('imported');return {dataSources:{d:{create:()=>({row:()=>({})})}}}})()`;
test('check, plan and doctor handle a plugin dataset without loading it',{timeout:30000},async t=>{
  const root=project(t,data({allocation:'unique-per-user',exhaustion:'error',row:'iterations: 1'}),
    `(()=>{throw Error('imported')})()`);
  planJourney(join(root,'buy.yaml'));
  await compileJourney(join(root,'buy.yaml'),{signal:new AbortController().signal});
  const bundle=readProject(join(root,'buy.yaml'));
  const {datasets:[users]}=prepareDatasets(bundle.project,bundle.root,bundle.plans);
  assert.throws(()=>users.next(),{message:'Dataset users comes from a plugin and is available only during a run.'});
  const checked=await node([cli,'check','buy.yaml'],root);
  assert.equal(checked.code,0,checked.stdout+checked.stderr);
  const doctor=await node([cli,'doctor','buy.yaml'],root);
  assert.match(doctor.stdout,/\[warning\] variables  A dataset comes from a plugin/);
  assert.doesNotMatch(doctor.stdout,/\[error\]/);
  assert.equal(hits.length,0);
});

test('entry points that cannot load engine plugins refuse a journey that names them',{timeout:30000},async t=>{
  const hooksOnly=`{hooks:{h:{events:['beforeRun'],run(){seen.events.push('ran')}}}}`;
  const root=project(t,journey({row:'iterations: 1'}),hooksOnly);
  await assert.rejects(executeProject(readProject(join(root,'buy.yaml')),{directory:join(root,'out'),signal:new AbortController().signal}),
    {message:'This entry point cannot run engine plugins. Use miniperf run.'});
  const text=readFileSync(join(root,'buy.yaml'),'utf8');
  assert.throws(()=>reviewJourney(root,{path:'buy.yaml',text},url.slice(0,-1)),/Each|journey|Rejected/);
  const served=project(t,journey({row:'executor: http\n  driver: k6\n  iterations: 1'}),hooksOnly);
  const result=await node([cli,'runtime','serve','buy.yaml','--frozen','--export','k6','--allow-generated'],served);
  assert.notEqual(result.code,0);
  assert.match(result.stderr,/Engine plugins need the built-in engine/);
  assert.equal(hits.length,0);
  assert.ok(!existsSync(join(root,'out')));
  assert.deepEqual(seen.events,[]);
});

test('errors from rows, controls, close and reportFailure are masked',{timeout:15000},async t=>{
  // An env value is no variable secret, so only the plugin mask hides it.
  const env={TOKEN:'envsecret'};
  const row=project(t,data({allocation:'unique-per-user',exhaustion:'error',row:'iterations: 1'}),
    `{dataSources:{d:{create:()=>({row(){throw Error('row envsecret')},close(){throw Error('close envsecret')}})}}}`);
  const warnings=[];
  await assert.rejects(run(row,{env,onWarning:message=>warnings.push(message)}),{message:/^Plugin burst:d row\(\) failed at datasets\.users \(buy\.yaml:\d+\): row \[REDACTED\]$/});
  assert.match(warnings.join(),/^Plugin burst:d close\(\) failed at datasets\.users \(buy\.yaml:\d+\): close \[REDACTED\]$/);

  const live=project(t,scheduled('duration: 30s'),
    scheduler(`{admit:()=>never(),close(){throw Error('close envsecret')},control:{capabilities:[{kind:'throughput'}],apply(){throw Error('apply envsecret')}}}`));
  const controls=registry();
  warnings.length=0;
  const running=run(live,{env,controls,onWarning:message=>warnings.push(message)});
  await until(()=>controls.targets().length);
  const receipt=await control(controls,'throughput',{target:1});
  assert.match(receipt.reason,/^Plugin burst:s control\.apply\(\) failed at execution\[0\]\.scheduler \(buy\.yaml:\d+\): apply \[REDACTED\]$/);
  await control(controls,'stop');
  await running;
  assert.match(warnings.join(),/^Plugin burst:s close\(\) failed at execution\[0\]\.scheduler \(buy\.yaml:\d+\): close \[REDACTED\]$/);

  const reported=project(t,output('duration: 30s'),`{listeners:{csv:{create:(config,context)=>({
    onSample(){context.reportFailure(Error('report envsecret'))}})}}}`);
  await assert.rejects(run(reported,{env}),{message:/^Output burst:csv reportFailure\(\) failed at outputs\[0\] \(buy\.yaml:\d+\): report \[REDACTED\]$/});
});

// integration feature: projectKeys/plugins projectKeys/outputs executionKeys/scheduler
test('a scheduler, a data source and a CSV output agree with the server and the saved results',{timeout:15000},async t=>{
  const root=project(t,`plugins: [./plugins/burst.mjs]
datasets:
  users: {plugin: "burst:d", with: {count: 6}, allocation: unique-per-iteration}
outputs:
- {plugin: "burst:csv", with: {file: samples.csv}}
execution:
- {scenario: buy, concurrency: 2, iterations: 3, duration: 30s, scheduler: {plugin: "burst:s"}}
scenarios:
  buy:
    steps:
    - request: {url: "${url}\${data.users.name}"}
`,`{
    schedulers:{s:{create:()=>({admit:async()=>true})}},
    dataSources:{d:{create:({count})=>({length:count,row:index=>({name:'n'+index})})}},
    listeners:{csv:{create({file}){const lines=[];return {
      onSample(event){if(event.sampleKind==='request')lines.push(event.label+','+event.outcome)},
      async postProcess(){(await import('node:fs')).writeFileSync(new URL('../'+file,import.meta.url),lines.join('\\n'))}}}}}
  }`);
  const report=await run(root);
  assert.equal(report.completed,6);
  assert.deepEqual(names(),['n0','n1','n2','n3','n4','n5']);
  const lines=readFileSync(join(root,'samples.csv'),'utf8').split('\n');
  assert.equal(lines.length,6);
  assert.ok(lines.every(line=>line.endsWith(',passed')),lines.join());
  assert.equal(saved(join(root,'out'))['buy request'],6);
});

const boom=`()=>{throw Error('BOOM')}`;
const failing={
  'burst:e extract()':['request: {url: "URL", extract: {v: {plugin: "burst:e"}}}',`{extractors:{e:{extract:${boom}}}}`,'steps[0].request.extract.v'],
  'burst:c check()':['request: {url: "URL", assert: [{plugin: "burst:c"}]}',`{checks:{c:{check:${boom}}}}`,'steps[0].request.assert[0]'],
  'burst:s run()':['plugin: "burst:s"',`{steps:{s:{run:${boom}}}}`,'steps[0]'],
};
for(const [call,[step,contributions,path]] of Object.entries(failing))
  test('a throwing '+call+' names the call and the journey location',async t=>{
    const root=project(t,`plugins: [./plugins/burst.mjs]
execution:
- {scenario: buy, iterations: 1}
scenarios:
  buy:
    steps:
    - ${step.replace('URL',url)}
`,contributions);
    const warnings=[];
    await assert.rejects(run(root,{onWarning:message=>warnings.push(message)}),
      error=>error.message.includes(call+' failed at scenarios.buy.'+path+' (buy.yaml:7): BOOM')||assert.fail(error.message));
  });

const parted={
  'burst:t send()':['transport: {plugin: "burst:t"}',`{transports:{t:{create:()=>({send:${boom}})}}}`,'transport','buy.yaml:6'],
  'burst:h beforeRequest()':['requestHooks: [{plugin: "burst:h"}]',`{requestHooks:{h:{create:()=>({beforeRequest:${boom}})}}}`,'requestHooks[0]','buy.yaml:6'],
  'burst:h afterResponse()':['requestHooks: [{plugin: "burst:h"}]',`{requestHooks:{h:{create:()=>({afterResponse:${boom}})}}}`,'requestHooks[0]','buy.yaml:6'],
};
for(const [call,[key,contributions,path,where]] of Object.entries(parted))
  test('a throwing '+call+' names the call and the journey location',async t=>{
    const root=project(t,`plugins: [./plugins/burst.mjs]
execution:
- {scenario: buy, iterations: 1}
scenarios:
  buy:
    ${key}
    steps:
    - request: {url: "${url}"}
`,contributions);
    await assert.rejects(run(root),
      error=>error.message.includes(call+' failed at scenarios.buy.'+path+' ('+where+'): BOOM')||assert.fail(error.message));
  });

test('a throwing row() and onSample() name the journey location',async t=>{
  const source=project(t,data({allocation:'unique-per-user',exhaustion:'error',row:'iterations: 1'}),
    `{dataSources:{d:{create:()=>({row:${boom}})}}}`);
  await assert.rejects(run(source),{message:/^Plugin burst:d row\(\) failed at datasets\.users \(buy\.yaml:\d+\): BOOM$/});
  const sink_=project(t,output('iterations: 1'),`{listeners:{csv:{create:()=>({onSample:${boom}})}}}`);
  await assert.rejects(run(sink_),{message:/^Output burst:csv onSample\(\) failed at outputs\[0\] \(buy\.yaml:\d+\): BOOM$/});
});

test('a row() that returns a promise fails the run, and close() still runs',async t=>{
  const root=project(t,data({allocation:'unique-per-user',exhaustion:'error',row:'iterations: 1'}),
    `{dataSources:{d:{create:()=>({async row(){throw Error('db down')},close(){seen.events.push('closed')}})}}}`);
  await assert.rejects(run(root),{message:/^Plugin burst:d row\(\) failed at .*: it must return a value, not a promise$/});
  assert.deepEqual(seen.events,['closed']);
  assert.equal(hits.length,0);
});

test('a run warns once that transport and request hooks leave websocket steps alone',async t=>{
  const sockets=project(t,`plugins: [./plugins/burst.mjs]
execution:
- {scenario: buy, iterations: 1}
scenarios:
  buy:
    requestHooks: [{plugin: "burst:h"}]
    steps:
    - request: {url: "${url}"}
    - if: \${user.id} == 0
      then:
      - websocket: {url: "ws://127.0.0.1:1/", send: a}
`,`{requestHooks:{h:{create:()=>({beforeRequest(){}})}}}`);
  const warnings=[];
  await run(sockets,{onWarning:message=>warnings.push(message)});
  assert.deepEqual(warnings.filter(text=>/websocket/.test(text)),
    ['Scenario buy: transport and requestHooks apply to HTTP request steps only, not to websocket or grpc steps.']);
});

test('plugins see every Set-Cookie value, and untouched cookies stay apart',async t=>{
  const cookies=createServer((_,response)=>response.writeHead(200,['set-cookie','sid=1','set-cookie','theme=dark']).end('{}'));
  await new Promise(done=>cookies.listen(0,'127.0.0.1',done));
  t.after(()=>cookies.close());
  const root=project(t,`plugins: [./plugins/burst.mjs]
execution:
- {scenario: buy, iterations: 1}
scenarios:
  buy:
    requestHooks: [{plugin: "burst:h"}]
    steps:
    - request: {url: "http://127.0.0.1:${cookies.address().port}/", extract: {v: {plugin: "burst:e"}}, assert: [{plugin: "burst:c"}, {subject: headers, contains: "set-cookie: sid=1\\nset-cookie: theme=dark"}]}
`,`(()=>{const see=response=>seen.events.push(response.headers['set-cookie']);return {
    requestHooks:{h:{create:()=>({afterResponse(response){see(response)}})}},
    extractors:{e:{extract(response){see(response);return 'v'}}},
    checks:{c:{check(response){see(response);return true}}}}})()`);
  await run(root);
  assert.deepEqual(seen.events,Array(3).fill('sid=1\ntheme=dark'));
});

test('live properties and config-file commands reach a scheduler that declares them',{timeout:15000},async t=>{
  const root=project(t,scheduled('duration: 30s'),scheduler(`{admit:()=>never(),control:{capabilities:[{kind:'properties'},{kind:'config-file'}],
    apply(command){seen.events.push([command.kind,command.value]);return {status:'applied',observed:{}}}}}`));
  const controls=registry();
  const running=run(root,{controls});
  await until(()=>controls.targets().length);
  for(const [kind,value] of [['properties',{a:1}],['config-file',{mode:'safe'}]]){
    const receipt=await control(controls,kind,{value});
    assert.equal(receipt.status,'applied',JSON.stringify(receipt));
  }
  assert.deepEqual(structuredClone(seen.events),[['properties',{a:1}],['config-file',{mode:'safe'}]]);
  await control(controls,'stop');
  await running;
});

/** A server that sets two cookies, for the tests about credentials and cookies. */
async function cookieServer(t){
  const made=createServer((_,response)=>response.writeHead(200,['set-cookie','sid=SESSIONCOOKIE-abc123; Path=/','set-cookie','theme=dark']).end('{}'));
  await new Promise(done=>made.listen(0,'127.0.0.1',done));
  t.after(()=>made.close());
  return 'http://127.0.0.1:'+made.address().port+'/';
}
const secretValues=/SESSIONCOOKIE|BEARERTOKEN|PROXYTOKEN|HOOKTOKEN/;
const echo=`request=>{throw Error('refused '+JSON.stringify(request.headers)+' '+String(request.headers.cookie).split(/[=;]/)[1]+' '+String(request.headers.authorization).split(' ')[1])}`;
for(const [name,method,key,contributions] of [
  ['send() of a read','GET','transport',`{transports:{x:{create:()=>({send:${echo}})}}}`],
  ['send() of a write','POST','transport',`{transports:{x:{create:()=>({send:${echo}})}}}`],
  ['beforeRequest()','POST','requestHooks',`{requestHooks:{x:{create:()=>({beforeRequest(request){request.headers['proxy-authorization']='Basic HOOKTOKEN';(${echo})(request);}})}}}`],
  ['afterResponse()','GET','requestHooks',`{requestHooks:{x:{create:()=>({afterResponse(response){throw Error('refused '+response.headers['set-cookie']+' SESSIONCOOKIE-abc123 BEARERTOKEN-1 PROXYTOKEN-2')}})}}}`],
])
  test('an error of '+name+' never shows the credentials of the exchange',async t=>{
    const origin=await cookieServer(t);
    const root=project(t,`plugins: [./plugins/burst.mjs]
execution:
- {scenario: login, iterations: 1}
scenarios:
  login:
    ${key==='transport'?'transport: {plugin: "burst:x"}':'requestHooks: [{plugin: "burst:x"}]'}
    steps:
    - request: {url: "${origin}", method: ${method}, headers: {authorization: "Bearer BEARERTOKEN-1", proxy-authorization: "Basic PROXYTOKEN-2", cookie: "sid=SESSIONCOOKIE-abc123"}}
`,contributions);
    await assert.rejects(run(root),error=>{
      assert.match(error.message,/burst:x (send|beforeRequest|afterResponse)\(\) failed at .*\(buy\.yaml:\d+\): refused/);
      assert.doesNotMatch(error.message,secretValues,error.message);
      if(method==='POST'&&key==='transport')assert.match(error.message,/^HTTP delivery uncertain/);
      return true;
    });
  });

test('a cookie from the jar is hidden in the error of an uncertain write, which names the location',async t=>{
  const origin=await cookieServer(t);
  const root=project(t,`plugins: [./plugins/burst.mjs]
execution:
- {scenario: login, iterations: 1}
scenarios:
  login:
    transport: {plugin: "burst:x"}
    steps:
    - request: {url: "${origin}login"}
    - request: {url: "${origin}order", method: POST}
`,`{transports:{x:{create:()=>({send({url,headers}){
    if(url.endsWith('login'))return {status:200,headers:{'set-cookie':'session=SESSIONCOOKIE-abc123; Path=/'},body:[]};
    throw Error('reset '+headers.cookie+' alone SESSIONCOOKIE-abc123');
  }})}}}`);
  await assert.rejects(run(root),{
    message:/^HTTP delivery uncertain\. Check effects before retrying\. burst:x send\(\) failed at scenarios\.login\.transport \(buy\.yaml:\d+\): reset \[REDACTED\] alone \[REDACTED\]$/});
});

test('a hook that changes set-cookie leaves separate cookies behind',async t=>{
  const origin=await cookieServer(t);
  const root=project(t,`plugins: [./plugins/burst.mjs]
execution:
- {scenario: buy, iterations: 1}
scenarios:
  buy:
    requestHooks: [{plugin: "burst:h"}]
    steps:
    - request: {url: "${origin}", extract: {v: {plugin: "burst:e"}}, assert: [{subject: headers, contains: "set-cookie: sid=SESSIONCOOKIE-abc123; Path=/\\nset-cookie: theme=dark\\nset-cookie: c=3"}]}
`,`{requestHooks:{h:{create:()=>({afterResponse(response){response.headers['set-cookie']+='\\nc=3';}})}},
    extractors:{e:{extract(response){seen.events.push(response.headers['set-cookie']);return 'v'}}}}`);
  await run(root);
  assert.deepEqual(seen.events,['sid=SESSIONCOOKIE-abc123; Path=/\ntheme=dark\nc=3']);
});

test('an output with a schema refuses a wrong option before any request',async t=>{
  const listener=`{listeners:{csv:{schema:{type:'object',required:['file'],additionalProperties:false,properties:{file:{type:'string'}}},
    create:()=>{seen.events.push('created');return {onSample(){}}}}}};
export const manifest={configSchema:{type:'object',required:['dir']}}`;
  const wrong=project(t,output('iterations: 1',', with: {fiel: x.csv}'),listener);
  await assert.rejects(run(wrong),{message:/^Invalid options for burst:csv at outputs\[0\] \(buy\.yaml:\d+\): /});
  assert.equal(hits.length,0);
  assert.deepEqual(seen.events,[]);
  const right=project(t,output('iterations: 1',', with: {file: x.csv}'),listener);
  await run(right);
  assert.deepEqual(seen.events,['created']);
  const broken=project(t,output('iterations: 1'),`{listeners:{csv:{schema:{type:'nope'},create:()=>({onSample(){}})}}}`);
  await assert.rejects(run(broken),/Invalid options schema for burst:csv/);
  assert.equal(hits.length,0);
});

test('an output needs no check()',{timeout:60000},async t=>{
  const root=project(t,output('iterations: 1'),`{listeners:{csv:{create:()=>({onSample(){seen.events.push('sample')}})}}}`);
  await run(root);
  assert.ok(seen.events.length);
  const repo=fileURLToPath(new URL('..',import.meta.url));
  const typed=mkdtempSync(join(repo,'node_modules','.typed-'));
  t.after(()=>rmSync(typed,{recursive:true,force:true}));
  writeFileSync(join(typed,'own.mts'),"import type {SampleConsumerModule} from '@maxoperf/miniperf-sdk';\nexport const module:SampleConsumerModule={schema:{},create:()=>({onSample(){}})};\n");
  const checked=await node([join(repo,'node_modules/typescript/bin/tsc'),'--noEmit','--strict','--skipLibCheck','--module','nodenext','--target','es2022',join(typed,'own.mts')],repo);
  assert.equal(checked.code,0,checked.stdout+checked.stderr);
});

/** The error of one request to a server that answers with the cookies `sid=NEWCOOKIE-1` and `env=live`. */
async function exchangeError(t,request,contributions,part){
  const made=createServer((_,response)=>response.writeHead(200,['set-cookie','sid=NEWCOOKIE-1; Path=/','set-cookie','env=live']).end('{}'));
  await new Promise(done=>made.listen(0,'127.0.0.1',done));
  t.after(()=>made.close());
  const root=project(t,`plugins: [./plugins/burst.mjs]
execution:
- {scenario: login, iterations: 1}
scenarios:
  login:
    ${part}
    steps:
    - request: {url: "http://127.0.0.1:${made.address().port}/"${request}}
`,contributions);
  let failure;
  await assert.rejects(run(root,{secrets:{KEY:'sk_live_9f8e7d6c5b4a'}}),error=>{failure=error.message;return true;});
  return failure;
}
const throws=text=>`(...args)=>{throw Error('refused '+(${text})(...args))}`;
const hook='requestHooks: [{plugin: "burst:x"}]',transport='transport: {plugin: "burst:x"}';
const answer=rest=>`{transports:{x:{create:()=>({send:({headers})=>({status:200,headers:{'set-cookie':'sid=NEWCOOKIE-1'},body:[],...(${rest})(headers)})})}}}`;

for(const [name,contributions,part,request=''] of [
  ['afterResponse()',`{requestHooks:{x:{create:()=>({afterResponse:${throws("r=>r.headers['set-cookie']+' alone NEWCOOKIE-1'")}})}}}`,hook],
  ['check()',`{checks:{x:{check:${throws("r=>JSON.stringify(r.headers)")}}}}`,'headers: {}',', assert: [{plugin: "burst:x"}]'],
  ['a check() reason',`{checks:{x:{check:r=>'refused '+r.headers['set-cookie']}}}`,'headers: {}',', assert: [{plugin: "burst:x"}]'],
  ['extract()',`{extractors:{x:{extract:${throws("r=>r.headers['set-cookie']")}}}}`,'headers: {}',', extract: {v: {plugin: "burst:x"}}'],
  ['discard()',answer(`()=>({status:302,headers:{location:'/next','set-cookie':'sid=NEWCOOKIE-1'},discard(){throw Error('refused NEWCOOKIE-1')}})`),transport],
  ['the body',answer(`headers=>({body:(async function*(){throw Error('refused '+headers.authorization+' NEWCOOKIE-1')})()})`),transport,', headers: {authorization: "Bearer BEARERTOKEN-1"}'],
])
  test('the error of '+name+' hides a cookie that only the response set',async t=>{
    const message=await exchangeError(t,request,contributions,part);
    assert.match(message,/refused .*\[REDACTED\]/);
    assert.doesNotMatch(message,/NEWCOOKIE|BEARERTOKEN/);
  });

test('a cookie value inside a declared secret does not uncover the rest of the secret',async t=>{
  for(const [part,contributions,request] of [
    [transport,`{transports:{x:{create:()=>({send:${throws("({headers})=>headers['x-api-key']+' and '+headers.cookie")}})}}}`,', headers: {x-api-key: "${secret.KEY}", cookie: "env=live"}'],
    [transport,`{transports:{x:{create:()=>({send:${throws("({headers})=>headers['x-api-key']+' and '+headers.cookie")}})}}}`,', headers: {x-api-key: "${secret.KEY}", cookie: "token=pre-${secret.KEY}-post"}'],
  ])
    assert.match(await exchangeError(t,request,contributions,part),/: refused \[REDACTED\] and \[REDACTED\]$/);
});

test('short cookie values leave the words of an error alone',async t=>{
  const message=await exchangeError(t,', headers: {cookie: "a=1; ok=no"}',`{transports:{x:{create:()=>({send:${throws("({headers})=>'1 of 10 nodes, no route, '+headers.cookie")}})}}}`,transport);
  assert.match(message,/: refused 1 of 10 nodes, no route, \[REDACTED\]$/);
});

test('a discard() that throws does not replace the first error',async t=>{
  const message=await exchangeError(t,'',answer(`()=>({headers:{'content-encoding':'gzip, gzip, gzip, gzip, gzip, gzip'},discard(){throw Error('from discard')}})`),transport);
  assert.match(message,/too many content-encodings/);
});

test('a discard() that throws never shows the credentials of the exchange',async t=>{
  const origin=await cookieServer(t);
  const root=project(t,`plugins: [./plugins/burst.mjs]
execution:
- {scenario: login, iterations: 1}
scenarios:
  login:
    transport: {plugin: "burst:x"}
    steps:
    - request: {url: "${origin}", headers: {authorization: "Bearer BEARERTOKEN-1"}}
`,`{transports:{x:{create:()=>({send:({headers})=>({status:302,headers:{location:'/next'},body:[],
    discard(){throw Error('release '+headers.authorization)}})})}}}`);
  await assert.rejects(run(root),{message:/burst:x send\(\) failed at .*: release \[REDACTED\]$/});
});
