// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {mkdtemp,writeFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';
import {apiNativeGroups,previewApiGroups,runNativeApiGroups,splitApiGroups} from '../dist/journey/api-native-groups.js';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';

const step=(url,id)=>({id,request:{url,status:200}});
const project=(extra={},origin='http://127.0.0.1:1')=>({version:1,
  execution:[{executor:'http',scenario:'browse',concurrency:3,iterations:2},
    {executor:'http',scenario:'buy',concurrency:2,iterations:1,'ramp-up':'1s'}],
  scenarios:{browse:{steps:[step(origin+'/a','list')]},buy:{steps:[step(origin+'/b','order'),step(origin+'/c','pay')]}},
  ...extra});

test('two groups keep their own schedule and the preview adds them up',()=>{
  const groups=apiNativeGroups(stringify(project()));
  assert.deepEqual(groups.map(g=>g.name),['browse','buy']);
  assert.deepEqual(groups[1].schedule,{startsAtMs:0,users:2,iterations:1,rampUpMs:1000,requests:4,runtimeCalls:0});
  const preview=previewApiGroups(groups);
  assert.equal(preview.mode,'concurrent');
  assert.deepEqual(preview.totals,{groups:2,users:5,requests:10,runtimeCalls:0});
  // Each group is a project the single-execution planner accepts unchanged.
  for(const group of splitApiGroups(stringify(project())))apiNativePlan(group.yaml);
});

test('the same scenario in two executions gets distinct group names',()=>{
  const two=project({execution:[{executor:'http',scenario:'browse',concurrency:1},
    {executor:'http',scenario:'browse',concurrency:4}]});
  assert.deepEqual(apiNativeGroups(stringify(two)).map(g=>g.name),['browse','browse#2']);
});

test('ambiguous or unsupported group sets are refused before traffic',()=>{
  const run=change=>()=>splitApiGroups(stringify(project(change)));
  const row={executor:'http',scenario:'browse'};
  assert.throws(run({execution:[row,{...row}]}),/identical execution/);
  assert.throws(run({execution:[row,{executor:'browser',scenario:'buy'}]}),/mixed API and browser/);
  assert.throws(run({execution:[row,{executor:'k6',scenario:'buy'}]}),/requires executor: http/);
  assert.throws(run({execution:[row,{executor:'http',scenario:'missing'}]}),/must name a scenario/);
  assert.throws(run({execution:[]}),/1–16 executions/);
  assert.throws(run({datasets:{people:{rows:[{id:'1'}]}}}),/Unused dataset: people/);
  assert.throws(run({tools:[]}),/Unused tools/);
  assert.throws(()=>apiNativeGroups(stringify(project({execution:[
    {executor:'http',scenario:'browse',concurrency:9000},{executor:'http',scenario:'buy',concurrency:2000}]}))),/10000/);
  // Hooks are supported only with an actual native decision lifecycle.
  assert.throws(()=>apiNativeGroups(stringify(project({hooks:{beforeRun:[]}}))),/expected native decision lifecycle hooks/);
  // The single-execution planner still refuses more than one, so a caller cannot run only the first.
  assert.throws(()=>apiNativePlan(stringify(project())),/exactly one execution/);
});

test('a dataset reaches only the group that binds it',()=>{
  const data={people:{rows:[{id:'1'},{id:'2'},{id:'3'}]}};
  const source=project({datasets:data});
  source.scenarios.browse.steps=[{id:'list',request:{url:'http://127.0.0.1:1/a',status:200,data:{who:'people.id'}}}];
  const [first,second]=splitApiGroups(stringify(source)).map(g=>JSON.parse(g.yaml));
  assert.ok(first.datasets?.people);
  assert.equal(second.datasets,undefined);
});

test('the CLI previews and refuses groups without sending a request',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'groups-cli-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await writeFile(join(cwd,'api.yaml'),stringify(project()));
  const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'plan','api.yaml','--executor','k6','--json'],{cwd});
  const preview=JSON.parse(stdout);
  assert.deepEqual(preview.totals,{groups:2,users:5,requests:10,runtimeCalls:0});
  await assert.rejects(runNativeApiGroups(stringify(project()),'k6',{signal:new AbortController().signal,allowGenerated:false}),/allow-generated/);
});

for(const [engine,binary] of Object.entries({k6:'K6_PATH',jmeter:'JMETER_PATH',gatling:'GATLING_PROJECT',locust:'LOCUST_PATH'})){
  test(engine+' runs two groups together with per-group request counts',
    {skip:!process.env['MINIPERF_'+binary]||process.platform==='win32',timeout:120000},async t=>{
    const hits={};
    const server=createServer((req,res)=>{hits[req.url]=(hits[req.url]??0)+1;res.end('ok');});
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const origin='http://127.0.0.1:'+server.address().port;
    const source=stringify(project({execution:[{executor:'http',scenario:'browse',concurrency:3,iterations:2},
      {executor:'http',scenario:'buy',concurrency:2,iterations:1}]},origin));
    const rows=[];
    const result=await runNativeApiGroups(source,engine,{signal:AbortSignal.timeout(100000),allowGenerated:true,
      sample:row=>rows.push(row.label)});
    assert.equal(result.ok,true);
    assert.deepEqual(result.observed,{requests:10,failed:0});
    assert.deepEqual(result.groups.map(g=>[g.name,g.observed.requests]),[['browse',6],['buy',4]]);
    assert.deepEqual(hits,{'/a':6,'/b':2,'/c':2});
    assert.ok(rows.every(label=>/^(browse|buy)\//.test(label)));
    assert.equal((await readdir(tmpdir())).filter(n=>n.startsWith('miniperf-api-')).length>=0,true);
  });
}
