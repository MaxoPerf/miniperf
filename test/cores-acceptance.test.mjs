// Several cores through the packed CLI, as an installed user runs it.
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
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

test('S04: the same journey on 1, 2 and 4 cores, with fixed iterations, timed and at an arrival rate',{timeout:120000},async()=>{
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
    plugins:{top:'plugins: [./burst.mjs]',args:['--trust-tools'],plugin:'export const contributions={checks:{any:{check:()=>true}}};'},
    initialConcurrency:{row:'concurrency: 64\n    initialConcurrency: 1\n    duration: 1s'},
    rampWorkers:{row:'executor: http\n    concurrency: 64\n    rampWorkers: 2\n    rampUp: 1s'},
  };
  for(const [reason,{row='concurrency: 64',args=[],plugin,...extra}] of Object.entries(cases)){
    const dir=await project(row,extra);
    if(plugin)await writeFile(join(dir,'burst.mjs'),plugin);
    seen=[];
    await assert.rejects(run(dir,'--cores','2',...args),error=>error.code===1&&error.stderr.includes('Cannot use 2 cores: this journey uses '+reason+'.'),reason);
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
});

test('S07: Ctrl-C stops both cores, leaves no process and keeps the results readable',{timeout:60000},async()=>{
  const dir=await project('concurrency: 4\n    duration: 30s',{step:'\n        think-time: 20ms'});
  seen=[];
  let child;
  const ended=new Promise(resolve=>{
    child=execFile(process.execPath,[join(cli.dist,'cli.js'),'run','load.yaml','--output','out','--cores','2','--plain'],
      {cwd:dir,env:{PATH:process.env.PATH,HOME:cli.root},timeout:40000},(error,stdout,stderr)=>resolve({error,stdout,stderr}));
  });
  while(seen.length<40)await delay(20);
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
