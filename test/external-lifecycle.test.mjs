import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';

async function run(t,mode,local=false) {
  const dir=await mkdtemp(join(tmpdir(),'custom-provider-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'node_modules','@maxoperf'),{recursive:true});
  await symlink(resolve('packages/sdk'),join(dir,'node_modules','@maxoperf','miniperf-sdk'),'junction');
  await cp(resolve('test/fixtures/lifecycle-plugin'),join(dir,'node_modules','lifecycle-fixture'),{recursive:true});
  const config={settings:{'artifacts-dir':'out',plugins:['lifecycle-fixture'],aggregator:'fixture:agg','check-interval':'20ms'},
    provisioning:local?'local':'fixture:work',services:['fixture:svc'],reporting:['fixture:out'],
    execution:local?[{executor:'fixture:work',scenario:{requests:[]}}]:[]};
  await writeFile(join(dir,'run.json'),JSON.stringify(config));
  const child=spawn(process.execPath,[resolve('dist/cli.js'),'-n','run.json'],{cwd:dir,env:{...process.env,FIXTURE_MODE:mode},stdio:['ignore','pipe','pipe']});
  let output='';
  for (const stream of [child.stdout,child.stderr]) stream.on('data',data=>{output+=data;});
  const done=once(child,'close');t.after(()=>{if(child.exitCode===null && child.signalCode===null) child.kill('SIGKILL');});
  if (mode==='signal') {
    for (let n=0;;n++) {
      if (await readFile(join(dir,'ready'),'utf8').catch(()=>undefined)) break;
      assert.ok(n<300 && child.exitCode===null,'waiting for provider check: '+output);await delay(20);
    }
    child.kill('SIGTERM');
  }
  const [code,signal]=await done;
  const trace=(await readFile(join(dir,'trace'),'utf8')).trim().split('\n');
  return {code,signal,output,trace,phase:hook=>trace.filter(e=>e.endsWith(' '+hook)).map(e=>e.split(' ')[0])};
}

const prepare=['aggregator','service','provider','reporter'], startup=['service','aggregator','reporter','provider'];
const check=['provider','aggregator','service','reporter'], cleanup=['provider','aggregator','reporter','service'];
test('installed custom provider runs ordered phases and completes the full check pass', {timeout:30000}, async t=>{
  for (const mode of ['success','poll','reporter-stop','failure','legacy','sample-only']) {
    const r=await run(t,mode);
    assert.equal(r.code,mode==='failure'?1:0,r.output);
    const roles=list=>['legacy','sample-only'].includes(mode)?list.filter(role=>role!=='reporter'):list;
    assert.deepEqual(r.phase('prepare'),roles(prepare));
    assert.deepEqual(r.phase('startup'),roles(startup));
    assert.deepEqual(r.phase('check'),mode==='failure'?['provider']:mode==='poll'?[...check,...check]:roles(check));
    assert.deepEqual(r.phase('shutdown'),roles(cleanup));
    assert.deepEqual(r.phase('postProcess'),roles(cleanup));
    assert.deepEqual(r.phase('onSample'),['reporter','aggregator']);
    assert.deepEqual(r.phase('flush'),mode==='sample-only'?[]:['reporter']);
    if(mode!=='sample-only') assert.equal(r.trace.at(-1),'reporter flush');
    if (mode==='failure') {assert.match(r.output,/primary-check-fault/);assert.doesNotMatch(r.output,/secondary-shutdown-fault/);}
  }
});

test('custom provider cleanup follows entered phases and releases an in-flight check on termination',
  {timeout:30000}, async t=>{
    for (const mode of ['prepare','startup',...(process.platform==='win32'?[]:['signal'])]) {
      const r=await run(t,mode);
      assert.equal(r.code,mode==='signal'?null:1,r.output);
      assert.equal(r.signal,mode==='signal'?'SIGTERM':null,r.output);
      assert.deepEqual(r.phase('shutdown'),mode==='prepare'?[]:mode==='startup'?cleanup.slice(1):cleanup);
      assert.deepEqual(r.phase('postProcess'),cleanup);
      assert.deepEqual(r.phase('flush'),['reporter']);
    }
});
test('local executors support opt-in reporter lifecycle while plain reporters retain sample delivery and flush',
  {timeout:20000},async t=>{
    for(const mode of ['poll','legacy']) {
      const r=await run(t,mode,true);
      assert.equal(r.code,0,r.output);
      const events=r.trace.filter(e=>e.startsWith('reporter ')).map(e=>e.split(' ')[1]);
      if(mode==='legacy') assert.deepEqual(events,['onSample','flush']);
      else {
        for(const hook of ['prepare','startup','shutdown','postProcess','onSample','flush'])
          assert.equal(events.filter(x=>x===hook).length,1,hook);
        assert.ok(events.includes('check'));
        assert.equal(events.at(-1),'flush');
      }
    }
});
