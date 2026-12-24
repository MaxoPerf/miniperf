// tier: e2e
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { rampGoals } from '../dist/services/jmx-rampup.js';
import { readRampChange } from '../dist/services/jmx-rampup-peer.js';
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const peer=fileURLToPath(new URL('./fixtures/jmx-rampup-peer.py',import.meta.url));
const jmx=fileURLToPath(new URL('./fixtures/jmx-rampup.jmx',import.meta.url));
const execute=promisify(execFile);

test('ramp stages use minute durations, half-up thread increments and the current group count',()=>{
  const plan=(from,to,minutes,steps)=>[...rampGoals(from,{concurrency:to,ramp_up_duration:minutes,ramp_up_steps:steps},100000)].map(x=>[x.target,x.at]);
  assert.deepEqual(plan(1,5,10,2),[[3,100000],[5,100300]]);
  assert.deepEqual(plan(1,5,10,0),[[2,100000],[3,100150],[4,100300],[5,100450]]);
  assert.deepEqual(plan(5,2,1,2),[[4,100000],[2,100030]]);
  assert.deepEqual(plan(2,3,1,4),[[3,100015]]);
  assert.deepEqual(plan(0,5,0,9),[[5,100000]]);
  assert.deepEqual(plan(4,4,0,0),[]);
  assert.deepEqual(plan(4,0,0,0),[]);
  assert.equal(readRampChange(Buffer.from([128,4,78,46])),null);
  assert.throws(()=>readRampChange(Buffer.from([128,4,0,46])),/Invalid/);
});

// feature: modules/jmx-rampup
test('disabled module and per-service enabled parameter leave non-JMeter executions alone',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-ramp-off-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'samples.jtl'),'timeStamp,elapsed,label,responseCode,success\n1700000000000,4,replay,200,true\n');
  const config={modules:{ramp:{class:'vendor.modules.services.JmeterRampup',rampup_port:-1}},services:[{module:'ramp',enabled:true}],execution:[{executor:'external-results-loader','data-file':'samples.jtl',scenario:{}}],settings:{'artifacts-dir':dir}};
  await writeFile(join(dir,'run.yml'),stringify(config));
  await execute(process.execPath,[cli,'-n','run.yml'],{cwd:dir,env:{...process.env,HOME:dir}});
  assert.equal((await readdir(dir)).some(name=>name.startsWith('rampup.')),false);
  await assert.rejects(execute(process.execPath,[cli,'-n','run.yml','-o','modules.ramp.enabled=true','-o','settings.artifacts-dir='+join(dir,'negative')],{cwd:dir,env:{...process.env,HOME:dir}}),e=>e.code===1);
  assert.match(await readFile(join(dir,'negative','miniperf.log'),'utf8'),/Invalid local JMeter ramp-up/);
});

const {MINIPERF_JMETER_PATH:jmeter,MINIPERF_NATIVE_JAVA:java,MINIPERF_JMETER_PLUGINS:plugins}=process.env;
for (const bound of [true,false]) test(bound ? 'authenticated peer grows a property-bound native JMX group from one to three' : 'authenticated property change leaves a fixed native JMX group at one', {skip:!(jmeter && java && plugins),timeout:90000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-service-ramp-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const child=spawn('python3',[peer,dir],{stdio:['ignore','pipe','pipe']});
  const done=once(child,'close');t.after(async()=>{child.kill();await done;});
  const output=createInterface({input:child.stdout});
  const [line]=await once(output,'line');output.close();
  const ports=JSON.parse(line);
  const plan=(await readFile(jmx,'utf8')).replace('PORT',String(ports.http));
  await writeFile(join(dir,'plan.jmx'),bound ? plan : plan.replace('name="TargetLevel">${__P(BM_CTG_TargetLevel,1)}','name="TargetLevel">1'));
  const wrapper=join(dir,'native-jmeter');
  await writeFile(wrapper,'#!/bin/sh\nexec "$RAMP_TEST_JMETER" "-Jsearch_paths=$RAMP_TEST_PLUGINS" "$@"\n',{mode:0o700});
  const out=join(dir,'artifacts');
  const config={modules:{jmeter:{path:wrapper,'java-path':java},'jmx-rampup':{enabled:true,rampup_addr:'127.0.0.1',rampup_port:ports.control,rampup_pass:'fixture'}},
    services:['jmx-rampup'],execution:[{executor:'jmeter',scenario:{script:'plan.jmx'}}],settings:{'artifacts-dir':out,captureErrorBodies:false}};
  await writeFile(join(dir,'run.yml'),stringify(config));
  await execute(process.execPath,[cli,'-n','run.yml'],{cwd:dir,timeout:70000,env:{...process.env,HOME:dir,RAMP_TEST_JMETER:jmeter,RAMP_TEST_PLUGINS:plugins}});
  const visits=await readFile(join(dir,'visits'),'utf8');
  assert.match(visits,/\/observed\/1\/0/);
  assert.match(visits,/\/observed\/3\/1/);
  const files=await readdir(out,{recursive:true});
  const rows=(await readFile(join(out,files.find(file=>file.endsWith('samples.jtl'))),'utf8')).trim().split('\n');
  const group=rows.shift().split(',').indexOf('grpThreads');assert.ok(group>=0);
  assert.equal(Math.max(...rows.map(row=>Number(row.split(',')[group]))),bound?3:1);
  assert.match(await readFile(join(out,'rampup.out'),'utf8'),/target 3 delivered to 1 local executor/);
});
