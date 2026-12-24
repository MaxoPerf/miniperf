// tier: unit
import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadExecutors} from '../dist/executors/load.js';

const group=(extra='')=>`<ThreadGroup testclass="ThreadGroup" guiclass="ThreadGroupGui" testname="Users">
  <elementProp name="ThreadGroup.main_controller" elementType="LoopController"><boolProp name="LoopController.continue_forever">false</boolProp><stringProp name="LoopController.loops">100</stringProp></elementProp>
  <stringProp name="ThreadGroup.num_threads">10</stringProp><stringProp name="ThreadGroup.ramp_time">30</stringProp>
  <boolProp name="ThreadGroup.scheduler">false</boolProp><stringProp name="ThreadGroup.duration">0</stringProp>${extra}
</ThreadGroup><hashTree>
  <ConstantTimer testname="Constant Timer" enabled="true"><stringProp name="ConstantTimer.delay">300</stringProp></ConstantTimer><hashTree/>
  <Sampler testname="https://cdn.example/a.bdic" note="keep"><stringProp name="path"/></Sampler><hashTree/>
  <Sampler testname="off" enabled="false"></Sampler><hashTree/>
</hashTree>`;
const plan=groups=>`<?xml version="1.0" encoding="UTF-8"?>
<jmeterTestPlan version="1.2"><hashTree><TestPlan testname="P"/><hashTree>${groups}</hashTree></hashTree></jmeterTestPlan>`;

async function prepare(t,xml,options={},scenario={},run) {
  const dir=await mkdtemp(join(tmpdir(),'jmeter-overrides-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'input.jmx'),xml);
  const diagnostics=[];
  const owner={signal:new AbortController().signal,emit:event=>diagnostics.push(event)};
  const executor=await loadExecutors.jmeter.create({scenarioId:'s',scenario:{script:'input.jmx',...scenario},projectDir:dir,artifactsDir:dir,...options},owner);
  try {
    await executor.prepare(owner);
    const copy=(await readdir(dir)).find(n=>n.startsWith('.miniperf-'));
    let properties='';
    for(const entry of await readdir(dir,{recursive:true}))if(/(native|system)\.properties$/.test(entry))properties+=await readFile(join(dir,entry),'utf8');
    return {xml:copy?await readFile(join(dir,copy),'utf8'):xml,diagnostics,properties};
  } finally {
    await executor.postProcess(owner);
    assert.equal(await readFile(join(dir,'input.jmx'),'utf8'),xml);
  }
}

test('modifications toggle elements by wildcard name and set properties',async t=>{
  const {xml,diagnostics}=await prepare(t,plan(group()),{},{modifications:{
    disable:['Constant Timer','https://cdn.example/*.bdi?','absent'],enable:'off',
    'set-prop':{'Constant Timer>ConstantTimer.delay':5,'Users>ThreadGroup.main_controller>LoopController.loops':'2',
      'https://cdn.example/a.bdic>path':'/x&y','Constant Timer>added':true},
  }});
  assert.match(xml,/<ConstantTimer enabled="false" testname="Constant Timer"><stringProp name="ConstantTimer.delay">5<\/stringProp><stringProp name="added">true<\/stringProp><\/ConstantTimer>/);
  assert.match(xml,/<Sampler enabled="false" testname="https:\/\/cdn\.example\/a\.bdic" note="keep"><stringProp name="path">\/x&amp;y<\/stringProp>/);
  assert.match(xml,/<Sampler enabled="true" testname="off">/);
  assert.match(xml,/LoopController\.loops">2</);
  assert.equal(diagnostics.filter(d=>d.severity==='warning').length,1);
});

test('variables, headers and properties reach the supplied plan',async t=>{
  const {xml,properties}=await prepare(t,plan(group()),{},{variables:{b:'2',a:'<1>'},headers:{'X-One':'v'},properties:{users:50,'log_level.jmeter':'DEBUG'}});
  assert.ok(xml.indexOf('Argument.name">a<') < xml.indexOf('Argument.name">b<'));
  assert.match(xml,/Argument\.value">&lt;1&gt;</);
  assert.match(xml,/<HeaderManager [^>]*testname="Scenario headers"[\s\S]*Header\.name">X-One<[\s\S]*<\/HeaderManager><hashTree><\/hashTree><\/hashTree><\/hashTree><\/jmeterTestPlan>/);
  assert.match(properties,/^users=50$/m);
  assert.match(properties,/^log_level\.jmeter=DEBUG$/m);
});

test('ramp-up and hold-for reschedule the main thread groups',async t=>{
  const value=(xml,name)=>[...xml.matchAll(new RegExp(`name="${name.replace('.','\\.')}">([^<]*)<`,'g'))].map(m=>m[1]);
  for(const [options,expected] of [
    [{'ramp-up':'1m','hold-for':'5m'},['60','true','360','-1']],
    [{'ramp-up':'10m'},['600','true','600','-1']],
    [{'hold-for':'2m'},['30','true','150','-1']],
    [{'ramp-up':'2s',iterations:3},['2','false','0','3']],
  ]) {
    const {xml}=await prepare(t,plan(group()),options);
    const [ramp,scheduler,duration,loops]=expected;
    assert.deepEqual(value(xml,'ThreadGroup.ramp_time'),[ramp]);
    assert.deepEqual(value(xml,'ThreadGroup.scheduler'),[scheduler]);
    assert.deepEqual(value(xml,'ThreadGroup.duration'),[duration]);
    assert.deepEqual(value(xml,'LoopController.loops'),[loops]);
  }
});

test('unsupported overrides of a supplied plan fail before traffic',async t=>{
  for(const [scenario,message] of [
    [{modifications:{remove:['x']}},/Unsupported JMeter modifications: remove/],
    [{modifications:{'set-prop':{Users:'1'}}},/at least 2 levels/],
    [{headers:{a:{}}},/headers values must be scalars/],
    [{properties:{'jmeter.save.saveservice.output_format':'xml'}},/Unsupported JMeter property/],
  ]) await assert.rejects(prepare(t,plan(group()),{},scenario),message);
  await assert.rejects(prepare(t,plan(group()),{throughput:5}),/load overrides are unsupported/);
  await assert.rejects(prepare(t,plan(group()),{'ramp-up':'1500ms'}),/whole seconds/);
  await assert.rejects(prepare(t,plan(group()).replaceAll('ThreadGroup testclass="ThreadGroup"','x.OtherThreadGroup testclass="x.OtherThreadGroup"').replace('</ThreadGroup>','</x.OtherThreadGroup>'),{'hold-for':'1s'}),/Unsupported thread group/);
});

test('generated scenarios keep their own properties, system properties and ignored cloud placement',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-generated-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const diagnostics=[];
  const owner={signal:new AbortController().signal,emit:event=>diagnostics.push(event)};
  const executor=await loadExecutors.jmeter.create({scenarioId:'s',projectDir:dir,artifactsDir:dir,concurrency:1,iterations:1,
    scenario:{requests:['http://127.0.0.1/${__P(csv_file)}'],properties:{csv_file:'one.csv'}},
    moduleSettings:{'system-properties':{'http.proxyHost':'127.0.0.1','http.proxyPort':3128}},locations:{'eu-west-1':2}},owner);
  try {
    await executor.prepare(owner);
    let written='';
    for(const entry of await readdir(dir,{recursive:true}))if(/(native|system)\.properties$/.test(entry))written+=await readFile(join(dir,entry),'utf8');
    assert.match(written,/^csv_file=one\.csv$/m);
    assert.match(written,/^http\.proxyHost=127\.0\.0\.1$/m);
    assert.match(written,/^http\.proxyPort=3128$/m);
    assert.match(diagnostics.find(d=>d.severity==='warning').message,/locations are ignored/);
  } finally { await executor.postProcess(owner); }
  await assert.rejects(prepare(t,plan(group()),{moduleSettings:{'system-properties':{'java.library.path':'/x'}}}),/Unsupported JMeter system property/);
});

test('a CSV path named by a scenario property resolves against the project',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-csv-property-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'one.csv'),'id\n7\n');
  const owner={signal:new AbortController().signal,emit:()=>{}};
  const executor=await loadExecutors.jmeter.create({scenarioId:'s',projectDir:dir,artifactsDir:join(dir,'art'),concurrency:1,iterations:1,
    scenario:{requests:['http://127.0.0.1/${id}'],'data-sources':['${__P(csv_file)}'],properties:{csv_file:'one.csv'}}},owner);
  try {
    await executor.prepare(owner);
    let plan='';
    for(const entry of await readdir(join(dir,'art'),{recursive:true}))if(entry.endsWith('generated.jmx'))plan=await readFile(join(dir,'art',entry),'utf8');
    assert.ok(plan.includes(join(dir,'one.csv')));
  } finally { await executor.postProcess(owner); }
});
