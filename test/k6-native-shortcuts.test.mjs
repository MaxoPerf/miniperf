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
    assert.deepEqual(effective.concurrency,settings.concurrency===undefined?{}:{local:settings.concurrency});
    assert.deepEqual(effective.throughput,{});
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
  const config={provisioning:'custom',execution:[workload,workload,workload]};
  const result=k6Snapshot(config,plan);
  assert.deepEqual(result.execution,[{...workload,throughput:{custom:15}},workload,workload]);
  assert.equal(config.execution[0].throughput,15);
  assert.equal(k6Snapshot(config,{...plan,provisioning:'cloud'}),config);
});
