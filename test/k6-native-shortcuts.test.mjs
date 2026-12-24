// tier: e2e
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { k6NativeShortcuts } from '../dist/executors/load/k6-shortcuts.js';

test('native k6 load selects iterations per worker, duration or stages and preserves entry-script scenario ownership', () => {
  for (const [load, expected] of [
    [{}, ['--iterations','1']],
    [{concurrency:{local:2}, iterations:'3'}, ['--vus','2','--iterations','6']],
    [{concurrency:2,iterations:9,'hold-for':'2.9s'}, ['--vus','2','--duration','2s']],
    [{'ramp-up':'1.9s','hold-for':'4.1s',iterations:8,concurrency:2}, ['--stage','1s:2','--stage','3s:2']],
    [{throughput:20,steps:2,'ramp-up':'2s'}, ['--stage','2s:1']],
  ]) {
    assert.deepEqual(k6NativeShortcuts('import "./scenarios.js";',load),expected);
    assert.deepEqual(k6NativeShortcuts('// externally-controlled',load),[]);
  }
  assert.throws(() => k6NativeShortcuts('externally-controlled',{iterations:'bad'}),/iterations/);
});

test('explicit YAML schedules reject native overrides without disclosing command-line values', () => {
  const schedule = cmdline => k6NativeShortcuts('// externally-controlled', {
    'load-source':'yaml', concurrency:2, iterations:3, moduleSettings:{cmdline},
  });
  for (const flag of ['--vus=3','--iterations 1','--duration=10s','--stage 2s:2','-u3','-i 4','-d5s','-s 2s:2']) {
    assert.throws(() => schedule('--env PRIVATE=private-flag-value ' + flag), error =>
      /Remove native load flags.*load-source: yaml/.test(error.message) && !error.message.includes('private-flag-value'));
  }
  assert.deepEqual(schedule('--env NAME=--vus=1 --summary-trend-stats avg --insecure-skip-tls-verify'),
    ['--vus','2','--iterations','6']);
  assert.deepEqual(k6NativeShortcuts('// externally-controlled', {moduleSettings:{cmdline:'--vus=3'}}), []);
});

const exec = promisify(execFile), cli = resolve('dist/cli.js');
test('real k6 entry script receives YAML shortcuts and keeps its externally controlled scenario', {
  skip:!process.env.MINIPERF_NATIVE_K6_BINARY && 'Requires native k6', timeout:90000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'miniperf-k6-profile-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  let received = [];
  const server = createServer((req,res) => { received.push(req.url); res.end('ok'); });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const plain = {scenarios:{authored:{executor:'shared-iterations',vus:1,iterations:4}}};
  const owned = {scenarios:{controlled:{executor:'externally-controlled',vus:1,maxVUs:1,duration:'1s'}}};
  await writeFile(join(dir,'options.js'),'export const options='+JSON.stringify(plain)+';');
  for (const [name,settings,script,scenario,total] of [
    ['plain',{concurrency:2,iterations:3},'export const options='+JSON.stringify(plain),'default',6],
    ['imported',{},'export {options} from "./options.js"','default',1],
    ['owned-import',{'load-source':'script'},'export {options} from "./options.js"','authored',4],
    ['explicit-yaml',{'load-source':'yaml',iterations:2},'// externally-controlled\nexport const options='+JSON.stringify(plain),'default',2],
    ['comment',{iterations:1},'// externally-controlled\nexport const options='+JSON.stringify(plain),'authored',4],
    ['control',{concurrency:4,iterations:3},'export const options='+JSON.stringify(owned),'controlled',null],
  ]) {
    received=[];
    const out=join(dir,name);
    await writeFile(join(dir,'entry.js'),`import http from 'k6/http'; import exec from 'k6/execution'; import {sleep} from 'k6';
${script};
export default function(){ http.get(${JSON.stringify(url)} + '/' + exec.scenario.name + '/' + __ENV.PROFILE_MARKER); sleep(0.1); }`);
    await writeFile(join(dir,'run.json'),JSON.stringify({
      settings:{'artifacts-dir':out}, modules:{k6:{path:process.env.MINIPERF_NATIVE_K6_BINARY,cmdline:'--env PROFILE_MARKER=tagged'}},
      execution:{executor:'k6',scenario:'example',...settings},scenarios:{example:{script:'entry.js'}},
    }));
    try {
      await exec(process.execPath,[cli,'-n','run.json'],{cwd:dir,signal:t.signal});
    } catch (error) {
      const native = (await readdir(out)).find(name => name.startsWith('k6-'));
      const stderr = native ? await readFile(join(out,native,'stderr.log'),'utf8').catch(()=> '') : '';
      assert.fail([name,error.stdout,error.stderr,stderr].join('\n'));
    }
    const effective=JSON.parse(await readFile(join(out,'effective.json'),'utf8')).execution;
    const merged=JSON.parse(await readFile(join(out,'merged.json'),'utf8')).execution;
    if (settings['load-source']==='script') {
      assert.equal(effective['load-source'],'script');
      assert.ok(!Object.hasOwn(effective,'concurrency')&&!Object.hasOwn(effective,'throughput'));
    } else {
      assert.deepEqual(effective.concurrency,settings.concurrency===undefined?{}:{local:settings.concurrency});
      assert.deepEqual(effective.throughput,{});
    }
    assert.equal(merged.concurrency,settings.concurrency);
    assert.ok(!Object.hasOwn(merged,'throughput'));
    if (total!==null) assert.equal(received.length,total,name);
    assert.ok(received.length>0,name);
    assert.deepEqual([...new Set(received)],['/'+scenario+'/tagged'],name);
    const saved=JSON.parse((await exec(process.execPath,[cli,'inspect',out])).stdout);
    assert.equal(saved.summary.count,received.length,name);
    const rows=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    assert.ok(rows.some(row=>row.sample_kind==='transaction' && row.outcome==='passed'),name);
  }
});

test('effective k6 snapshots preserve authored provider maps and leave other executors alone',async()=>{
  const {k6Snapshot}=await import('../dist/executors/load/k6-shortcuts.js');
  const workload={concurrency:{custom:3,cloud:40},throughput:15};
  const plan={provisioning:'local',executions:[
    {executor:'k6',scenario:{script:'test.js'}},
    {executor:'k6',scenario:{requests:[]}},
    {executor:'other',scenario:{script:'test.js'}}
  ]};
  const owned={execution:[{'load-source':'script',scenario:'example'}]};
  assert.deepEqual(k6Snapshot(owned,plan),owned);
  const config={provisioning:'custom',execution:[workload,workload,workload]};
  const result=k6Snapshot(config,plan);
  assert.deepEqual(result.execution,[{...workload,throughput:{custom:15}},workload,workload]);
  assert.equal(config.execution[0].throughput,15);
  assert.equal(k6Snapshot(config,{...plan,provisioning:'cloud'}),config);
});

test('native k6 explains precedence and rejects unrepresentable schedules before launching',()=>{
  const warnings=[];
  const describe=settings=>k6NativeShortcuts('',settings,message=>warnings.push(message));
  assert.deepEqual(describe({'hold-for':'5s','ramp-up':'2s',iterations:4,concurrency:3}),
    ['--stage','2s:3','--stage','3s:3']);
  assert.match(warnings.pop(),/Ignoring iterations.*ramp-up/);
  assert.deepEqual(describe({concurrency:3,iterations:4}),['--vus','3','--iterations','12']);
  assert.equal(warnings.length,0);
  for (const [options,reason] of [
    [{'ramp-up':'2s','hold-for':'1s'},/hold-for includes ramp-up/],
    [{'ramp-up':'0.5s'},/ramp-up/],
    [{'hold-for':'500ms'},/hold-for/],
    [{'load-source':'script',iterations:1},/remove YAML settings iterations/],
    [{'load-source':'default'},/load-source/],
    [{concurrency:-1},/concurrency/],
    [{iterations:-1},/iterations/],
    [{concurrency:3,iterations:Number.MAX_SAFE_INTEGER},/safe integer/],
  ]) assert.throws(()=>describe(options),reason);
  assert.deepEqual(k6NativeShortcuts('externally-controlled',{'ramp-up':'3s','hold-for':'1s'},m=>warnings.push(m)),[]);
  assert.match(warnings.pop(),/scenarios own the schedule/);
});

test('native k6 CLI records the effective schedule, warns about ignored load and retains failed HTTP counts',{
  skip:!process.env.MINIPERF_NATIVE_K6_BINARY && 'Requires native k6',timeout:30000
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'k6-load-report-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.url);res.writeHead(req.url==='/bad'?503:200);res.end('test');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  await writeFile(join(dir,'work.js'),`import http from 'k6/http';import {sleep} from 'k6';
    export default function(){http.get('${base}/ok');http.get('${base}/bad');sleep(0.2);}`);
  async function launch(load,name,cmdline='--env PRIVATE=private-flag-value'){
    const out=join(dir,name);
    await writeFile(join(dir,'run.json'),JSON.stringify({
      settings:{'artifacts-dir':out},modules:{k6:{path:process.env.MINIPERF_NATIVE_K6_BINARY,cmdline}},
      execution:[{executor:'k6',scenario:'example',...load}],scenarios:{example:{script:'work.js'}}
    }));
    await exec(process.execPath,[cli,'-n','run.json'],{cwd:dir,env:{...process.env,HOME:dir},signal:t.signal});
    return out;
  }
  await assert.rejects(launch({'ramp-up':'2s','hold-for':'1s'},'invalid'),error=>error.code===1&&/hold-for includes ramp-up/.test(error.stdout));
  await assert.rejects(launch({'load-source':'script'},'conflict','--vus=3'),error=>error.code===1&&/Remove native load flags/.test(error.stdout));
  await assert.rejects(launch({'load-source':'yaml',iterations:2},'yaml-conflict','--iterations=4'),
    error=>error.code===1&&/Remove native load flags.*load-source: yaml/.test(error.stdout));
  assert.deepEqual(hits,[]);
  const out=await launch({iterations:99,throughput:1.75,steps:2,'hold-for':'1.2s'},'hold');
  const log=await readFile(join(out,'miniperf.log'),'utf8');
  assert.match(log,/WARNING.*Ignoring iterations.*hold-for/);
  assert.match(log,/WARNING.*throughput and steps/);
  assert.match(log,/WARNING.*rounds down to 1s/);
  assert.match(log,/Native k6 schedule --duration 1s/);
  assert.doesNotMatch(log,/private-flag-value/);
  assert.ok(hits.length>0&&hits.length<198);
  const rows=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  for(const [path,outcome] of [['/ok','passed'],['/bad','failed_error_code']]){
    const count=hits.filter(hit=>hit===path).length;
    assert.ok(count>0);
    assert.equal(rows.filter(row=>row.label===base+path&&row.outcome===outcome).reduce((n,row)=>n+row.count,0),count);
  }
});

test('k6 validates fractional throughput before warning about unsupported pacing',()=>{
  assert.throws(()=>k6NativeShortcuts('',{throughput:'1.75'}),/throughput/);
  assert.throws(()=>k6NativeShortcuts('',{throughput:0.5}),/throughput/);
  const warnings=[];
  k6NativeShortcuts('',{throughput:1.75},message=>warnings.push(message));
  assert.match(warnings.join(' '),/ignores YAML throughput/);
});

test('portable v2 verifies YAML budgets without replacing the scenario, v1 keeps the original shortcuts',()=>{
  const yaml={'load-source':'yaml',concurrency:3,iterations:2};
  const source='// MiniPerf portable k6 v2\n';
  assert.deepEqual(k6NativeShortcuts(source,yaml),['--env','MINIPERF_K6_SCHEDULE=3:2']);
  assert.deepEqual(k6NativeShortcuts('// MiniPerf portable k6 v1\n',yaml),['--vus','3','--iterations','6']);
  for(const settings of [{'load-source':'script'},{'hold-for':'1m'}, {iterations:0},
    {moduleSettings:{cmdline:'--config settings.json'}},{moduleSettings:{cmdline:'--vus 1'}}])
    assert.throws(()=>k6NativeShortcuts(source,{...yaml,...settings}));
  assert.throws(()=>k6NativeShortcuts(source,yaml,undefined,{K6_ITERATIONS:'99'}),/K6_ITERATIONS/);
});
