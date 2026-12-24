// tier: e2e
// Several cores through the packed CLI, as an installed user runs it.
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createConnection} from 'node:net';
import {createServer} from 'node:http';
import {mkdtemp,readdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {installPackedCli} from './support/packed-cli.mjs';

const cli=await installPackedCli();
after(cli.remove);

let seen=[];
const server=createServer((request,response)=>{seen.push({url:request.url,at:Date.now()});response.end('{}');});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
server.unref();
const url='http://127.0.0.1:'+server.address().port+'/';

async function project(row,{top='',path='r',step=''}={}){
  const dir=await mkdtemp(join(cli.root,'run-'));
  await writeFile(join(dir,'load.yaml'),`${top}
execution:
  - scenario: buy
    ${row}
scenarios:
  buy:
    steps:
    - request:
        url: ${url}${path}${step}
`);
  return dir;
}
async function saved(directory){
  let total=0;
  for(const name of await readdir(directory))if(/^maxoperf-kpis.*\.ldjson$/.test(name))
    for(const line of (await readFile(join(directory,name),'utf8')).split('\n').filter(Boolean)){
      const row=JSON.parse(line);
      if(row.sample_kind==='request'&&row.outcome==='all'&&row.label!=='COMBINED')total+=row.throughput;
    }
  return total;
}
const run=(dir,...args)=>cli.run(['run','load.yaml','--output','out',...args],{cwd:dir});

// feature: cliFlags/cores
test('S04: the same journey on 1, 2 and 4 cores, with fixed iterations, timed and at an arrival rate',{timeout:300000},async()=>{
  const fixed=[],rates=[];
  for(const cores of ['1','2','4']){
    const dir=await project('concurrency: 8\n    iterations: 3',{path:'r?user=${user.id}&iteration=${iteration.id}'});
    seen=[];
    const result=JSON.parse((await run(dir,'--cores',cores,'--json')).stdout);
    assert.equal(result.cores,Number(cores));
    assert.equal(result.completed,24);
    assert.equal(await saved(join(dir,'out')),24);
    fixed.push(seen.map(item=>item.url).sort());

    const timed=await project('concurrency: 8\n    duration: 2s',{step:'\n        think-time: 20ms'});
    seen=[];
    const {stdout}=await run(timed,'--cores',cores);
    assert.match(stdout,new RegExp('^Cores: '+cores+'$','m'));
    assert.equal(await saved(join(timed,'out')),seen.length);

    const arrivals=await project('concurrency: 8\n    arrivalRate: 100\n    duration: 2s');
    seen=[];
    await run(arrivals,'--cores',cores,'--json');
    assert.equal(await saved(join(arrivals,'out')),seen.length);
    rates.push(seen.length);
  }
  assert.deepEqual(fixed[1],fixed[0]);
  assert.deepEqual(fixed[2],fixed[0]);
  for(const count of rates)assert.ok(Math.abs(count-rates[0])<=rates[0]*0.02,'arrivals '+rates);
});

test('S06: --cores 2 is refused before any request, and auto runs on one core with the reason',{timeout:60000},async()=>{
  const cases={
    'shared variables':{top:'variables:\n  shared: {count: 0}'},
    'shared steps':{step:'\n    - increment: {name: orders}'},
    hooks:{top:'plugins: [./burst.mjs]',args:['--trust-tools'],plugin:'export const contributions={hooks:{any:{events:["beforeRun"],run(){}}}};'},
    initialConcurrency:{row:'concurrency: 64\n    initialConcurrency: 1\n    duration: 1s'},
    rampWorkers:{row:'executor: http\n    concurrency: 64\n    rampWorkers: 2\n    rampUp: 1s'},
    'browser scenarios':{row:'concurrency: 64\n    executor: browser',step:'\n    - go: '+url},
    'judge steps':{step:'\n        judge: {rubric: Is it polite, threshold: 0.5}'},
    // Its own provider and an empty PATH: an AI tool on this machine must not decide the result.
    'AI steps':{row:'executor: http\n    concurrency: 64',env:{PATH:cli.root},args:['--runtime-provider','local','--runtime-model','fixture','--runtime-endpoint',url+'v1'],step:'\n    - ai: {instruction: The status is 200, action: assert, mode: runtime}'},
    tools:{top:'tools:\n  calc: {module: ./calc.mjs}',args:['--trust-tools']},
    'MCP servers':{top:'mcp:\n  shop: {command: node, args: [shop.mjs]}',args:['--trust-tools']},
    'failed-exchange capture':{env:{MAXOPERF_RUNNER_ERROR_BODY_CAPTURE:'1'}},
  };
  for(const [reason,{row='concurrency: 64',args=[],plugin,env,...extra}] of Object.entries(cases)){
    const dir=await project(row,extra);
    if(plugin)await writeFile(join(dir,'burst.mjs'),plugin);
    seen=[];
    await assert.rejects(cli.run(['run','load.yaml','--output','out','--cores','2',...args],{cwd:dir,env}),
      error=>error.code===1&&error.stderr.includes('Cannot use 2 cores: this journey uses '+reason+'.')||assert.fail(reason+': '+error.stderr),reason);
    assert.equal(seen.length,0,reason);
  }
  const small=await project('concurrency: 2');
  seen=[];
  await assert.rejects(run(small,'--cores','4'),error=>error.stderr.includes('Cannot use 4 cores: scenario buy has 2 users.'));
  await assert.rejects(run(small,'--cores','many'),error=>error.stderr.includes('cores must be auto or an integer from 1 to 64'));
  assert.equal(seen.length,0);
  const auto=await project('concurrency: 64',{top:'variables:\n  shared: {count: 0}'});
  assert.match((await run(auto)).stdout,/^Cores: 1 \(shared variables\)$/m);
  assert.equal(seen.length,64);
  const scheduled=await project('concurrency: 64\n    duration: 1s\n    scheduler: {plugin: "burst:s"}',{top:'plugins: [./burst.mjs]',step:'\n        think-time: 50ms'});
  await writeFile(join(scheduled,'burst.mjs'),'export const contributions={schedulers:{s:{create:()=>({admit:()=>true})}}};');
  assert.match((await run(scheduled,'--trust-tools')).stdout,/^Cores: 1 \(a scheduler plugin\)$/m);
});

/** A CLI run that the test controls while it goes. */
function start(dir,args,env={}){
  let child;
  const ended=new Promise(resolve=>{
    child=execFile(process.execPath,[join(cli.dist,'cli.js'),'run','load.yaml','--output','out','--cores','2','--plain',...args],
      {cwd:dir,env:{PATH:process.env.PATH,HOME:cli.root,...env},timeout:40000},(error,stdout,stderr)=>resolve({error,stdout,stderr}));
  });
  return {child,ended};
}

/** Waits for `count` requests, but fails at once when the run ends first. */
async function requests(count,ended){
  let result;
  ended.then(value=>{result=value;});
  while(seen.length<count){
    assert.equal(result,undefined,'the run ended early: '+result?.stderr);
    await delay(20);
  }
}

test('S07: pause, resume, a scheduler rate and stop reach both cores through the control socket',{timeout:60000},async()=>{
  const dir=await project('concurrency: 4\n    duration: 30s\n    scheduler: {plugin: "burst:s"}',{top:'plugins: [./burst.mjs]'});
  await writeFile(join(dir,'burst.mjs'),`import {setTimeout as sleep} from 'node:timers/promises';
export const contributions={schedulers:{s:{create:(options,{partition})=>{
  let perSecond=40,next=0;
  return {
    async admit(user,iteration,{startsAtMs,signal}){
      next=Math.max(next,startsAtMs)+1000*partition.count/perSecond;
      await sleep(Math.max(0,next-Date.now()),undefined,{signal});
      return true;
    },
    control:{capabilities:[{kind:'throughput'}],apply(command){perSecond=command.value;next=0;return {status:'applied',observed:{perSecond}};}},
  };
}}}};`);
  const sockets=await mkdtemp(join(cli.root,'ctl-')),path=join(sockets,'s'),token='0123456789abcdef0123';
  seen=[];
  const {ended}=start(dir,['--trust-tools'],{MINIPERF_CONTROL_SOCKET:path,MINIPERF_CONTROL_TOKEN:token,MINIPERF_CONTROL_RUN_ID:'demo'});
  const send=body=>new Promise((resolve,reject)=>{
    let text='';
    const socket=createConnection(path,()=>socket.write(JSON.stringify({id:'1',token,...body})+'\n'));
    socket.on('data',chunk=>{text+=chunk;}).on('end',()=>resolve(JSON.parse(text))).on('error',reject);
  });
  let sent=0;
  const command=async(kind,extra={})=>{
    const {targets:[row]}=await send({op:'targets'});
    const answer=await send({op:'command',actorId:row.actorId,command:{kind,runId:'demo',sessionId:row.sessionId,
      correlationId:'c'+sent++,previousRevision:row.revision??0,revision:(row.revision??0)+1,...extra}});
    assert.equal(answer.receipt?.status,'applied',JSON.stringify(answer));
    return answer.receipt;
  };
  await requests(10,ended);
  assert.equal((await command('pause')).observed.paused,true);
  await delay(200);
  const held=seen.length;
  await delay(400);
  assert.equal(seen.length,held,'no request while paused');
  await command('resume');
  assert.equal((await command('throughput',{value:100,unit:'rps'})).observed.perSecond,100);
  await delay(300);
  const before=seen.length;
  await delay(1000);
  assert.ok(seen.length-before>70&&seen.length-before<130,(seen.length-before)+' requests in a second at 100');
  await command('stop');
  const {error,stderr}=await ended;
  assert.equal(error,null,stderr);
  assert.equal(await saved(join(dir,'out')),seen.length);
});

test('S07: a core that exits ends the run within 10 seconds with exit code 1, and the samples open',{timeout:60000},async()=>{
  const dir=await project('concurrency: 4\n    duration: 30s',{top:'plugins: [./burst.mjs]',step:'\n        think-time: 20ms'});
  await writeFile(join(dir,'load.yaml'),(await readFile(join(dir,'load.yaml'),'utf8'))
    .replace('  buy:\n','  buy:\n    requestHooks: [{plugin: "burst:crash"}]\n'));
  await writeFile(join(dir,'burst.mjs'),`export const contributions={requestHooks:{crash:{create:(options,{partition})=>{
  const at=Date.now()+3000;
  return {beforeRequest(){if(partition.index===1&&Date.now()>at)process.exit(3);}};
}}}};`);
  seen=[];
  const started=Date.now();
  const {error,stderr}=await start(dir,['--trust-tools']).ended;
  assert.ok(Date.now()-started<13000,'the crash came after 3 s');
  assert.equal(error?.code,1);
  assert.match(stderr,/A worker stopped unexpectedly \(code 3\)\. Results are incomplete\./);
  assert.ok(await saved(join(dir,'out'))>0);
  await cli.run(['inspect','out'],{cwd:dir});
});

test('S07: Ctrl-C stops both cores, leaves no process and keeps the results readable',{timeout:60000},async()=>{
  const dir=await project('concurrency: 4\n    duration: 30s',{step:'\n        think-time: 20ms'});
  seen=[];
  let child;
  const ended=new Promise(resolve=>{
    child=execFile(process.execPath,[join(cli.dist,'cli.js'),'run','load.yaml','--output','out','--cores','2','--plain'],
      {cwd:dir,env:{PATH:process.env.PATH,HOME:cli.root},timeout:40000},(error,stdout,stderr)=>resolve({error,stdout,stderr}));
  });
  await requests(40,ended);
  const stopped=Date.now();
  child.kill('SIGINT');
  const {error}=await ended;
  assert.ok(Date.now()-stopped<10000);
  assert.equal(error?.code,1);
  const after=seen.length;
  await delay(200);
  assert.equal(seen.length,after);
  const count=await saved(join(dir,'out'));
  assert.ok(count>=after-4&&count<=after,count+' of '+after);
  await cli.run(['inspect','out'],{cwd:dir});
});
