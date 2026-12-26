// tier: e2e
// The command runs a request list on the MiniPerf engine when the list says so, and names what it cannot run.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

const cli=resolve('dist/cli.js');
const exec=promisify(execFile);
const miniperf=async(args,cwd)=>exec(process.execPath,[cli,...args],{cwd,env:{...process.env,NO_COLOR:'1'},timeout:60_000}).then(
  ({stdout,stderr})=>({code:0,out:stdout+stderr}),error=>({code:error.code??1,out:(error.stdout??'')+(error.stderr??'')+(error.message??'')}));

async function fixture(t,{executor,settings,scenario={},row={},files={}}){
  const dir=await mkdtemp(join(tmpdir(),'request-list-command-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.url);res.writeHead(req.url==='/boom'?500:200,{'content-type':'application/json'}).end('{"id":17}');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  for(const [name,text] of Object.entries(files))await writeFile(join(dir,name),text);
  const file=join(dir,'catalog.yaml');
  await writeFile(file,stringify({...(settings&&{settings}),
    execution:[{...(executor&&{executor}),scenario:'catalog',concurrency:2,iterations:3,...row}],
    scenarios:{catalog:{'default-address':'http://127.0.0.1:'+server.address().port,requests:[
      {url:'/items',label:'Browse','extract-jsonpath':{id:'$.id'}},
      {url:'/item/${id}',label:'Item',assert:[{contains:'17'}]},
      {url:'/boom',label:'Boom'},
      {url:'/after',label:'After'},
    ],...scenario}}}));
  return {dir,file,hits};
}

test('miniperf run: executor miniperf runs the list as steps, a failed status goes on to the next request',async t=>{
  const {dir,file,hits}=await fixture(t,{executor:'miniperf'});
  const got=await miniperf(['run',file,'--output',join(dir,'out'),'--plain'],dir);
  assert.equal(got.code,0,got.out);
  const count=url=>hits.filter(hit=>hit===url).length;
  assert.deepEqual([count('/items'),count('/item/17'),count('/boom'),count('/after')],[6,6,6,6]);
  assert.match(got.out,/Boom/);
  assert.match(got.out,/Completed 6 iterations/);
  // The saved file is not changed, and no converted copy is left beside it.
  assert.match(await readFile(file,'utf8'),/executor: miniperf/);
  assert.deepEqual((await readdir(dir)).filter(name=>/\.ya?ml$/.test(name)),['catalog.yaml']);
});

test('miniperf FILE and settings.default-executor choose the same engine',async t=>{
  const {dir,file,hits}=await fixture(t,{settings:{'default-executor':'miniperf'}});
  const got=await miniperf([file,'--output',join(dir,'out'),'--plain'],dir);
  assert.equal(got.code,0,got.out);
  assert.equal(hits.filter(hit=>hit==='/after').length,6);
});

test('a list without an executor keeps the JMeter default of the command',async t=>{
  const {dir,file,hits}=await fixture(t,{});
  // A workload has no steps to plan. A list on the steps engine does.
  const plan=await miniperf(['plan',file],dir);
  assert.notEqual(plan.code,0);
  assert.match(plan.out,/workload file with no steps to plan or compile/);
  const miniperfFile=await fixture(t,{executor:'miniperf'});
  const steps=await miniperf(['plan',miniperfFile.file],miniperfFile.dir);
  assert.equal(steps.code,0,steps.out);
  assert.deepEqual(hits,[]);
});

test('a field that only JMeter can run stops the run before any request, and says which',async t=>{
  const {dir,file,hits}=await fixture(t,{executor:'miniperf',scenario:{requests:[{url:'/a',jsr223:[{'script-text':'1'}]},{url:'/b?t=${__time()}'}]}});
  const got=await miniperf(['run',file,'--output',join(dir,'out'),'--plain'],dir);
  assert.notEqual(got.code,0);
  assert.match(got.out,/executor miniperf cannot run/);
  assert.match(got.out,/requests\.0\.jsr223 \(jsr223\)/);
  assert.match(got.out,/requests\.1\.url \(\$\{__function\(\)\}\)/);
  assert.deepEqual(hits,[]);
});

test('a data file next to the list is read, and a data file outside the folder is named',async t=>{
  const fine=await fixture(t,{executor:'miniperf',files:{'ids.csv':'id\n17\n'},scenario:{'data-sources':['ids.csv'],requests:[{url:'/item/${id}',label:'Item'}]}});
  const got=await miniperf(['run',fine.file,'--output',join(fine.dir,'out'),'--plain'],fine.dir);
  assert.equal(got.code,0,got.out);
  assert.equal(fine.hits.filter(hit=>hit==='/item/17').length,6);
  const outside=await fixture(t,{executor:'miniperf',scenario:{'data-sources':['../ids.csv'],requests:['/a']}});
  const refused=await miniperf(['run',outside.file,'--plain'],outside.dir);
  assert.notEqual(refused.code,0);
  assert.match(refused.out,/data-sources\.0\.path \(path\)/);
});

test('miniperf check reads the list as steps and names a field that it cannot run',async t=>{
  const fine=await fixture(t,{executor:'miniperf'});
  const ok=await miniperf(['check',fine.file],fine.dir);
  assert.equal(ok.code,0,ok.out);
  assert.match(ok.out,/^OK /);
  const bad=await fixture(t,{executor:'miniperf',scenario:{requests:[{url:'/a',jsr223:[{'script-text':'1'}]}]}});
  const refused=await miniperf(['check',bad.file],bad.dir);
  assert.equal(refused.code,1);
  assert.match(refused.out,/requests\.0\.jsr223 \(jsr223\)/);
});
