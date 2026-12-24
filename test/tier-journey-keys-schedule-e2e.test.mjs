// tier: e2e
import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

// Every scenario is named after its key and one command runs them all. The server saw when each user started a visit.
const hits=[];
let cwd,url;
const server=createServer((req,res)=>{
  const [,scenario,user,visit]=req.url.split('/');
  hits.push({scenario,user,visit,at:performance.now()});
  setTimeout(()=>res.end('ok'),20);
});
const rows={
  scenario:{},
  iterations:{iterations:3},
  concurrency:{concurrency:3},
  duration:{duration:'1s'},
  holdFor:{rampUp:'500ms',holdFor:'1s'},
  rampUp:{rampUp:'900ms',concurrency:3},
  rampWorkers:{rampUp:'2s',concurrency:4,rampWorkers:2},
  arrivalRate:{arrivalRate:5,iterations:6},
  initialConcurrency:{initialConcurrency:2,concurrency:4,duration:'500ms'},
};
const steps=name=>[{request:{url:url+name+'/${user.id}/${iteration.id}'}}];
async function run(document,...args){
  await writeFile(join(cwd,'shop.yaml'),stringify({version:1,...document}));
  return promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run','shop.yaml','--json','--output','out',...args],
    {cwd,timeout:60000,env:{...process.env,HOME:cwd,XDG_CONFIG_HOME:cwd}});
}
const visits=name=>hits.filter(hit=>hit.scenario===name);
const users=name=>new Set(visits(name).map(hit=>hit.user)).size;
/** Milliseconds from the first request of the scenario to each request. */
const starts=name=>visits(name).map(hit=>Math.round(hit.at-visits(name)[0].at));

before(async()=>{
  cwd=await mkdtemp(join(tmpdir(),'journey-schedule-'));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  url='http://127.0.0.1:'+server.address().port+'/';
  await run({execution:Object.entries(rows).map(([scenario,row])=>({scenario,executor:'http',...row})),
    scenarios:Object.fromEntries([...Object.keys(rows),'unlisted'].map(name=>[name,{steps:steps(name),
      ...(['duration','holdFor','initialConcurrency'].includes(name)&&{thinkTime:'40ms'})}]))});
},{timeout:60000});
after(()=>{server.closeAllConnections();server.close();return rm(cwd,{recursive:true,force:true});});

const checks={
  scenario(){assert.equal(visits('scenario').length,1);assert.equal(visits('unlisted').length,0);},
  iterations(){assert.deepEqual(visits('iterations').map(hit=>hit.visit),['1','2','3']);},
  concurrency(){assert.deepEqual([visits('concurrency').length,users('concurrency')],[3,3]);},
  // Visits start until the limit. The one that is running then may finish.
  duration(){const last=starts('duration').at(-1);assert.ok(last>500&&last<1200,'last visit after '+last+' ms');},
  holdFor(){const last=starts('holdFor').at(-1);assert.ok(last>1000&&last<1700,'last visit after '+last+' ms');},
  rampUp(){const [,second,third]=starts('rampUp');assert.ok(second>=200&&third>=500,second+', '+third);},
  // Two groups of two users: both groups start one user at once and one halfway.
  rampWorkers(){const at=starts('rampWorkers');assert.ok(at[1]<400&&at[2]>=850&&at[3]-at[2]<400,at.join());},
  arrivalRate(){const at=starts('arrivalRate');assert.equal(at.length,6);assert.ok(at[5]>=850,at.join());},
  initialConcurrency(){assert.equal(users('initialConcurrency'),2);},
};
// feature: executionKeys/scenario executionKeys/iterations executionKeys/concurrency executionKeys/duration executionKeys/holdFor
// feature: executionKeys/rampUp executionKeys/rampWorkers executionKeys/arrivalRate executionKeys/initialConcurrency
for(const [key,check] of Object.entries(checks))test('executionKeys/'+key,check);

const refused={
  scenario:[{scenario:'gone'},/execution uses 'gone'/],
  executor:[{executor:'siege'},/external executors/],
  duration:[{duration:'500ms',holdFor:'1s'},/Choose duration/],
  rampWorkers:[{rampWorkers:2},/rampWorkers requires/],
  arrivalRate:[{arrivalRate:0},/arrivalRate must be a positive number/],
};
for(const [key,[row,message]] of Object.entries(refused))
  test('a wrong '+key+' stops the command before any request',async()=>{
    hits.length=0;
    await assert.rejects(run({execution:[{scenario:'shop',executor:'http',...row}],scenarios:{shop:{steps:steps('shop')}}}),
      error=>error.code>0&&message.test(error.stderr));
    assert.equal(hits.length,0);
  });
